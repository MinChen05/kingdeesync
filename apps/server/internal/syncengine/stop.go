package syncengine

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/gormdb"
)

// SetStopping moves an active run to the stopping state immediately.
func (e *SyncEngine) SetStopping(runID string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.active || e.current == nil || e.current.RunID != runID {
		return false
	}
	e.current.Status = StatusStopping
	e.current.Message = "sync stop requested"
	return true
}

// RequestStop coordinates the in-memory and persisted stopping transition.
func (e *SyncEngine) RequestStop(runID string) bool {
	var cancel context.CancelFunc
	var done chan struct{}
	startWatcher := false
	e.mu.Lock()
	if !e.active || e.current == nil || e.current.RunID != runID || gormdb.DB == nil {
		e.mu.Unlock()
		return false
	}
	run, err := gormdb.GetSyncRun(runID)
	if err != nil {
		e.mu.Unlock()
		return false
	}
	switch contract.SyncStatus(run.Status) {
	case contract.StatusRunning:
		if err := gormdb.UpdateSyncRunStatus(runID, string(contract.StatusStopping), "stop requested"); err != nil {
			e.mu.Unlock()
			return false
		}
	case contract.StatusStopping:
	default:
		e.mu.Unlock()
		return false
	}
	e.current.Status = StatusStopping
	e.current.Message = "sync stop requested"
	e.stopRequested = true
	e.gracefulStop = false
	cancel = e.runCancel
	done = e.runDone
	if done != nil && !e.stopWatcherStarted {
		e.stopWatcherStarted = true
		startWatcher = true
	}
	e.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if startWatcher {
		go e.watchStopTimeout(runID, done)
	}
	return true
}

// RejectNewRuns closes the admission gate while allowing the current run to
// finish its already submitted database write.
func (e *SyncEngine) RejectNewRuns() {
	e.mu.Lock()
	e.shutdownRequested = true
	e.mu.Unlock()
}

func (e *SyncEngine) IsShuttingDown() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.shutdownRequested
}

// RequestGracefulStop enters stopping without canceling the active run. The
// fetch context is canceled so no new Kingdee page is requested; the writer
// keeps the run context until the shutdown deadline.
func (e *SyncEngine) RequestGracefulStop(runID string) bool {
	var fetchCancel context.CancelFunc
	var done chan struct{}
	startWatcher := false
	e.mu.Lock()
	if !e.active || e.current == nil || e.current.RunID != runID || gormdb.DB == nil {
		e.mu.Unlock()
		return false
	}
	run, err := gormdb.GetSyncRun(runID)
	if err != nil {
		e.mu.Unlock()
		return false
	}
	switch contract.SyncStatus(run.Status) {
	case contract.StatusRunning:
		if err := gormdb.UpdateSyncRunStatus(runID, string(contract.StatusStopping), "graceful shutdown requested"); err != nil {
			e.mu.Unlock()
			return false
		}
	case contract.StatusStopping:
	default:
		e.mu.Unlock()
		return false
	}
	e.current.Status = StatusStopping
	e.current.Message = "graceful shutdown requested"
	e.stopRequested = true
	e.gracefulStop = true
	fetchCancel = e.fetchCancel
	done = e.runDone
	if done != nil && !e.stopWatcherStarted {
		e.stopWatcherStarted = true
		startWatcher = true
	}
	e.mu.Unlock()
	if fetchCancel != nil {
		fetchCancel()
	}
	if startWatcher {
		go e.watchStopTimeout(runID, done)
	}
	return true
}

// GracefulStop waits for the active run, then force-cancels and marks it
// abnormal if the caller's deadline expires.
func (e *SyncEngine) GracefulStop(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	e.RejectNewRuns()
	runID := e.CurrentRunID()
	if runID == "" {
		return nil
	}
	if !e.RequestGracefulStop(runID) {
		return nil
	}
	e.mu.RLock()
	done := e.runDone
	e.mu.RUnlock()
	if done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		message := "abnormal exit: graceful shutdown timeout exceeded"
		if err := gormdb.MarkSyncRunAbnormalExitWithRetry(runID, message); err != nil {
			log.Printf("[SYNC] Failed to mark shutdown timeout for %s: %v", runID, err)
		}
		e.MarkAbnormalExit(runID, message)
		e.cancelActiveRun(runID)
		return ctx.Err()
	}
}

func (e *SyncEngine) cancelActiveRun(runID string) {
	e.mu.RLock()
	cancel := e.runCancel
	activeID := e.runID
	e.mu.RUnlock()
	if activeID == runID && cancel != nil {
		cancel()
	}
}

func (e *SyncEngine) watchStopTimeout(runID string, done <-chan struct{}) {
	timer := time.NewTimer(stopTimeout)
	defer timer.Stop()
	select {
	case <-done:
		return
	case <-timer.C:
		message := "abnormal exit: stop timeout exceeded"
		if err := gormdb.MarkSyncRunAbnormalExitWithRetry(runID, message); err != nil {
			log.Printf("[SYNC] Failed to mark timed out run %s abnormal: %v", runID, err)
		}
		e.MarkAbnormalExit(runID, message)
		e.cancelActiveRun(runID)
	}
}

func (e *SyncEngine) isFetchStopped() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.gracefulStop
}

func (e *SyncEngine) isCleanupDisabled() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.shutdownRequested || e.stopRequested || e.gracefulStop ||
		(e.current != nil && e.current.Status == StatusStopping)
}

func (e *SyncEngine) isRecoveryRun(runID string) (bool, error) {
	if gormdb.DB == nil {
		return false, fmt.Errorf("gorm database not initialized")
	}
	var run gormdb.SyncRun
	if err := gormdb.DB.Select("parent_run_id").Where("run_id = ?", runID).First(&run).Error; err != nil {
		return false, fmt.Errorf("load sync run identity %s: %w", runID, err)
	}
	if run.ParentRunID == "" {
		return false, nil
	}
	var parent gormdb.SyncRun
	if err := gormdb.DB.Select("status").Where("run_id = ?", run.ParentRunID).First(&parent).Error; err != nil {
		return false, fmt.Errorf("load recovery parent identity %s: %w", run.ParentRunID, err)
	}
	if parent.Status != string(contract.StatusFailedAbnormalExit) {
		return false, fmt.Errorf("recovery parent %s is not failed_abnormal_exit", run.ParentRunID)
	}
	return true, nil
}

func (e *SyncEngine) checkpointBelongsToRun(cp *gormdb.Checkpoint, runID string) (bool, error) {
	if cp == nil {
		return false, nil
	}
	isRecovery, err := e.isRecoveryRun(runID)
	if err != nil {
		return false, err
	}
	if cp.RunID == runID {
		return true, nil
	}
	if !isRecovery {
		// Keep legacy checkpoints usable for the first post-migration run. New
		// checkpoints always carry a run owner.
		return cp.RunID == "", nil
	}
	var run gormdb.SyncRun
	if gormdb.DB == nil || gormdb.DB.Select("parent_run_id").Where("run_id = ?", runID).First(&run).Error != nil {
		return false, fmt.Errorf("load recovery run parent %s", runID)
	}
	return cp.RunID == run.ParentRunID, nil
}

// MarkAbnormalExit updates the live result when persistence or execution
// timeout makes normal completion unsafe. Terminal success is never replaced.
func (e *SyncEngine) MarkAbnormalExit(runID, message string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.current == nil || e.current.RunID != runID || contract.IsTerminalStatus(contract.SyncStatus(e.current.Status)) {
		return false
	}
	now := time.Now()
	e.current.Status = StatusFailedAbnormalExit
	e.current.Message = message
	e.current.EndTime = now
	e.current.DurationSec = now.Sub(e.current.StartTime).Seconds()
	e.progress = 100
	return true
}

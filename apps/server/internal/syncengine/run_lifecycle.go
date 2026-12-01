package syncengine

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/google/uuid"
	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/gormdb"
)

// PrepareRun reserves the engine for a caller that already persisted runID.
// The API uses this to make the run ID durable before starting a goroutine.
func (e *SyncEngine) PrepareRun(runID string, dryRun bool) error {
	if runID == "" {
		return fmt.Errorf("run ID is required")
	}
	if gormdb.DB == nil {
		return ErrSyncRunNotPersistent
	}
	e.mu.RLock()
	reject := e.shutdownRequested
	e.mu.RUnlock()
	if reject {
		return ErrSyncShuttingDown
	}
	run, err := gormdb.GetSyncRun(runID)
	if err != nil {
		return fmt.Errorf("sync run %s is not persisted: %w", runID, err)
	}
	if contract.SyncStatus(run.Status) != contract.StatusRunning {
		return fmt.Errorf("sync run %s is not reservable from status %q", runID, run.Status)
	}
	_, err = e.beginRun(runID, dryRun)
	return err
}

func (e *SyncEngine) beginRun(runID string, dryRun bool) (*SyncResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active {
		return nil, ErrSyncAlreadyRunning
	}
	if e.shutdownRequested {
		return nil, ErrSyncShuttingDown
	}
	if runID == "" {
		runID = "RUN-" + uuid.NewString()
	}
	e.startTime = time.Now()
	e.runID = runID
	e.current = &SyncResult{
		RunID:     runID,
		Status:    StatusRunning,
		StartTime: e.startTime,
		DryRun:    dryRun,
	}
	e.progress = 0
	e.currentForm = ""
	e.active = true
	e.stopRequested = false
	e.gracefulStop = false
	e.stopWatcherStarted = false
	e.runCancel = nil
	e.runDone = nil
	return e.current, nil
}

// SyncData performs Kingdee query + DB upsert for the given forms.
func (e *SyncEngine) SyncData(ctx context.Context, forms []string, syncType string, dryRun bool) (*SyncResult, error) {
	e.mu.RLock()
	shuttingDown := e.shutdownRequested
	e.mu.RUnlock()
	if shuttingDown {
		return nil, ErrSyncShuttingDown
	}
	if gormdb.DB == nil {
		return nil, ErrSyncRunNotPersistent
	}
	runID := "RUN-" + uuid.NewString()
	if _, err := gormdb.CreateSyncRun(runID, "", syncType); err != nil {
		return nil, err
	}
	result, err := e.beginRun(runID, dryRun)
	if err != nil {
		if finishErr := gormdb.FinishSyncRunWithRetry(runID, string(StatusFailed), 0, 0, 0, 0, 0, 0, 0, err.Error()); finishErr != nil {
			log.Printf("[SYNC] Failed to record rejected run %s: %v", runID, finishErr)
		}
		return nil, err
	}
	return e.runSync(ctx, result.RunID, forms, syncType, dryRun)
}

// SyncDataWithRunID runs a previously prepared and persisted API run.
func (e *SyncEngine) SyncDataWithRunID(ctx context.Context, runID string, forms []string, syncType string, dryRun bool) (*SyncResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	e.mu.RLock()
	prepared := e.active && e.current != nil && e.current.RunID == runID
	e.mu.RUnlock()
	if !prepared {
		return nil, ErrSyncRunNotPrepared
	}
	if gormdb.DB == nil {
		return nil, ErrSyncRunNotPersistent
	}
	queryCtx := ctx
	if queryCtx.Err() != nil {
		queryCtx = context.Background()
	}
	run, err := gormdb.GetSyncRunContext(queryCtx, runID)
	if err != nil {
		return nil, fmt.Errorf("sync run %s is not persisted: %w", runID, err)
	}
	runStatus := contract.SyncStatus(run.Status)
	if contract.IsTerminalStatus(runStatus) {
		return nil, fmt.Errorf("sync run %s is already complete with status %q", runID, run.Status)
	}
	if runStatus != contract.StatusRunning && runStatus != contract.StatusStopping {
		return nil, fmt.Errorf("sync run %s is not active with status %q", runID, run.Status)
	}
	e.mu.RLock()
	shuttingDown := e.shutdownRequested
	currentStopping := e.current != nil && e.current.Status == StatusStopping
	e.mu.RUnlock()
	if runStatus == contract.StatusStopping || currentStopping || shuttingDown {
		if runStatus == contract.StatusRunning && shuttingDown && !currentStopping {
			if !e.RequestGracefulStop(runID) {
				return nil, ErrSyncShuttingDown
			}
		}
		return e.finishPreparedRunStopped(runID)
	}
	return e.runSync(ctx, runID, forms, syncType, dryRun)
}

// finishPreparedRunStopped closes a run that was stopped after PrepareRun but
// before its asynchronous runner entered runSync.
func (e *SyncEngine) finishPreparedRunStopped(runID string) (*SyncResult, error) {
	e.mu.RLock()
	if !e.active || e.current == nil || e.current.RunID != runID {
		e.mu.RUnlock()
		return nil, ErrSyncRunNotActive
	}
	if e.executing {
		e.mu.RUnlock()
		return nil, ErrSyncAlreadyRunning
	}
	result := e.current
	startTime := result.StartTime
	e.mu.RUnlock()

	duration := time.Since(startTime).Seconds()
	if err := gormdb.FinishSyncRunWithRetry(runID, string(StatusStopped), duration, 0, 0, 0, 0, 0, 0, "sync stopped before runner started"); err != nil {
		return nil, err
	}
	persisted, err := gormdb.GetSyncRun(runID)
	if err != nil {
		return nil, err
	}

	e.mu.Lock()
	result.Status = SyncStatus(persisted.Status)
	result.Message = "sync stopped"
	result.EndTime = time.Now()
	result.DurationSec = duration
	e.progress = 100
	e.active = false
	e.mu.Unlock()
	return result, nil
}

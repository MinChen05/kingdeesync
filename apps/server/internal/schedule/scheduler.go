package schedule

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/config"
	"github.com/kingdee-sync/go/internal/gormdb"
	"github.com/kingdee-sync/go/internal/syncengine"
	"github.com/robfig/cron/v3"
	"gorm.io/gorm"
)

var (
	cronInstance        *cron.Cron
	engine              *syncengine.SyncEngine
	once                sync.Once
	mu                  sync.Mutex
	paused              bool
	schedulerRunTimeout = 2 * time.Hour
	scheduledSyncRunner = func(ctx context.Context, engine *syncengine.SyncEngine, runID string, forms []string, syncType string) (*syncengine.SyncResult, error) {
		return engine.SyncDataWithRunID(ctx, runID, forms, syncType, false)
	}
	scheduleRunCompletionHook func(runID string)
)

// Init initializes the scheduler with default jobs.
func Init(engine *syncengine.SyncEngine) error {
	var initErr error
	once.Do(func() {
		cronInstance = cron.New(cron.WithSeconds(), cron.WithChain(cron.Recover(cron.DefaultLogger)))

		// Create default jobs if not exist
		initErr = ensureDefaultJobs(engine)
		if initErr != nil {
			log.Printf("[Schedule] Failed to ensure default jobs: %v", initErr)
			return
		}

		// Load and register jobs
		initErr = loadJobs(engine)
		if initErr != nil {
			log.Printf("[Schedule] Failed to load jobs: %v", initErr)
			return
		}

		cronInstance.Start()
		log.Println("[Schedule] Scheduler started")
	})
	return initErr
}

// ensureDefaultJobs creates the default incremental and weekly full jobs.
func ensureDefaultJobs(engine *syncengine.SyncEngine) error {
	db := gormdb.DB
	if db == nil {
		return fmt.Errorf("gorm db not initialized")
	}

	cfg := config.Get()
	if cfg == nil {
		return fmt.Errorf("config not loaded")
	}

	// Use all configured form names from form-queries.json as default sync forms
	allForms := make([]string, 0, len(cfg.FormQueries))
	for name := range cfg.FormQueries {
		allForms = append(allForms, name)
	}

	// Default incremental job: every 2 hours
	var incJob gormdb.ScheduleJob
	result := db.Where("name = ?", "default_incremental").First(&incJob)
	if result.Error != nil {
		// Create default incremental job
		formsJSON, _ := json.Marshal(allForms)

		incJob = gormdb.ScheduleJob{
			Name:     "default_incremental",
			CronExpr: "0 0 */2 * * 1-6",
			SyncType: "incremental",
			Forms:    string(formsJSON),
			Enabled:  false, // Disabled by default, user enables via UI
		}
		if err := db.Create(&incJob).Error; err != nil {
			return fmt.Errorf("create incremental job: %w", err)
		}
		log.Printf("[Schedule] Created default incremental job: %s with %d forms", incJob.CronExpr, len(allForms))
	} else if incJob.Forms == "" || incJob.Forms == "[]" {
		// Update existing job with empty forms
		formsJSON, _ := json.Marshal(allForms)
		incJob.Forms = string(formsJSON)
		db.Save(&incJob)
		log.Printf("[Schedule] Updated default incremental job with %d forms", len(allForms))
	}

	// Weekly full sync job: Sunday 2:00 AM
	var fullJob gormdb.ScheduleJob
	result = db.Where("name = ?", "weekly_full").First(&fullJob)
	if result.Error != nil {
		formsJSON, _ := json.Marshal(allForms)
		fullJob = gormdb.ScheduleJob{
			Name:     "weekly_full",
			CronExpr: "0 0 2 * * 0",
			SyncType: "full",
			Forms:    string(formsJSON),
			Enabled:  false,
		}
		if err := db.Create(&fullJob).Error; err != nil {
			return fmt.Errorf("create weekly full job: %w", err)
		}
		log.Printf("[Schedule] Created weekly full job: %s with %d forms", fullJob.CronExpr, len(allForms))
	} else if fullJob.Forms == "" || fullJob.Forms == "[]" {
		formsJSON, _ := json.Marshal(allForms)
		fullJob.Forms = string(formsJSON)
		db.Save(&fullJob)
		log.Printf("[Schedule] Updated weekly full job with %d forms", len(allForms))
	}

	return nil
}

// loadJobs loads all enabled jobs from database and registers them.
func loadJobs(engine *syncengine.SyncEngine) error {
	db := gormdb.DB
	if db == nil {
		return fmt.Errorf("gorm db not initialized")
	}

	var jobs []gormdb.ScheduleJob
	if err := db.Where("enabled = ?", true).Find(&jobs).Error; err != nil {
		return fmt.Errorf("query jobs: %w", err)
	}

	for _, job := range jobs {
		if err := registerJob(&job, engine); err != nil {
			log.Printf("[Schedule] Failed to register job %s: %v", job.Name, err)
			continue
		}
		log.Printf("[Schedule] Registered job: %s (%s)", job.Name, job.CronExpr)
	}

	return nil
}

// registerJob registers a single job to the cron scheduler.
func registerJob(job *gormdb.ScheduleJob, engine *syncengine.SyncEngine) error {
	if cronInstance == nil {
		return fmt.Errorf("cron not initialized")
	}

	entryID, err := cronInstance.AddFunc(job.CronExpr, func() {
		runJob(job, engine)
	})
	if err != nil {
		return fmt.Errorf("add cron job: %w", err)
	}

	// Update next run time
	next := cronInstance.Entry(entryID).Next
	mu.Lock()
	job.NextRunAt = &next
	gormdb.DB.Save(job)
	mu.Unlock()

	return nil
}

// resolveRunTimeout 按同步类型解析看门狗超时：优先配置，配置未加载时回退包级默认值。
// （原因：全量耗时已逼近原 2 小时硬编码上限，需可配置放宽；保留包变量以兼容测试注入）
func resolveRunTimeout(syncType string) time.Duration {
	if d := config.GetSyncRunTimeout(syncType); d > 0 {
		return d
	}
	return schedulerRunTimeout
}

// newScheduleLogCallback 构造调度轮实时日志回调，写入与 API 手动轮相同的
// go_sync_errors 持久化通道（原因：runs/:id/logs 从该表读取，不注册则调度轮
// 前端日志为空且引擎侧只能丢弃进度信息）。
func newScheduleLogCallback(db *gorm.DB) syncengine.LogCallback {
	return func(runID, formName, level, message string) {
		if db == nil {
			return
		}
		_ = db.Create(&gormdb.SyncError{RunID: runID, FormName: formName, Level: level, Message: message}).Error
	}
}

// runJob executes a scheduled sync job.
func runJob(job *gormdb.ScheduleJob, engine *syncengine.SyncEngine) {
	mu.Lock()
	isPaused := paused
	mu.Unlock()
	if isPaused {
		log.Printf("[Schedule] Skipping job %s because scheduler is paused", job.Name)
		return
	}

	// Check sync time window (原因：限制自动同步只在业务低峰期执行)
	if !isWithinTimeWindow() {
		log.Printf("[Schedule] Skipping job %s: current time outside sync window", job.Name)
		return
	}

	// 目标库排队守卫：被外部作业拖住内存授予时，本轮注定超时，直接跳过并通知
	// （原因：2026-11-02 事故中每轮空耗 1800 秒、清空快照表并堆积暂存表，见 ADR-0007）
	if skip, reason := shouldSkipForGrantQueue(); skip {
		log.Printf("[Schedule] Skipping job %s: %s", job.Name, reason)
		notifyGrantQueueSkip(job.Name, reason)
		return
	}

	log.Printf("[Schedule] Running job: %s (type=%s)", job.Name, job.SyncType)

	db := gormdb.DB
	if db == nil {
		log.Printf("[Schedule] Error: gorm db not initialized for job %s", job.Name)
		return
	}

	runID := uuid.New().String()

	// Create schedule run record
	scheduleRun := gormdb.ScheduleRun{
		JobID:     job.ID,
		RunID:     runID,
		Status:    string(contract.StatusRunning),
		StartTime: time.Now(),
	}
	if err := db.Create(&scheduleRun).Error; err != nil {
		log.Printf("[Schedule] Failed to create schedule run for job %s: %v", job.Name, err)
		return
	}

	// Parse forms - if empty, use all configured forms
	var forms []string
	if job.Forms != "" && job.Forms != "[]" {
		json.Unmarshal([]byte(job.Forms), &forms)
	}
	if len(forms) == 0 {
		forms = config.GetConfiguredFormNames()
	}

	// Create sync run record
	now := time.Now()
	syncRun := &gormdb.SyncRun{
		RunID:     runID,
		TaskName:  job.Name,
		SyncType:  job.SyncType,
		Status:    string(contract.StatusRunning),
		StartTime: now,
		FormCount: len(forms),
	}
	if err := db.Create(syncRun).Error; err != nil {
		log.Printf("[Schedule] Failed to create sync run: %v", err)
		failScheduleRun(&scheduleRun, fmt.Sprintf("failed to create sync run: %v", err))
		return
	}
	if err := engine.PrepareRun(runID, false); err != nil {
		log.Printf("[Schedule] Failed to reserve sync run %s: %v", runID, err)
		failSyncRun(syncRun, err.Error())
		failScheduleRun(&scheduleRun, err.Error())
		return
	}
	// 调度轮注册实时日志回调（原因：此前只有 API 手动触发路径注册，调度轮所有
	// logMsg 进度/告警被丢弃，前端 runs/:id/logs 对调度轮始终为空，见 2026-11-16 日志审计）
	engine.SetLogCallback(newScheduleLogCallback(db), runID)

	// Update job last run
	mu.Lock()
	job.LastRunAt = &now
	job.LastRunID = runID
	db.Save(job)
	mu.Unlock()

	// Trigger sync (non-blocking)
	runTimeout := resolveRunTimeout(job.SyncType)
	go func() {
		defer notifyScheduleRunComplete(runID)
		ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
		defer cancel()
		done := make(chan struct{})
		var timeoutOnce sync.Once
		markTimeout := func() {
			timeoutOnce.Do(func() {
				message := "abnormal exit: scheduled sync timeout exceeded"
				if err := gormdb.MarkSyncRunAbnormalExitWithRetry(runID, message); err != nil {
					log.Printf("[Schedule] Failed to mark sync run %s abnormal after timeout: %v", runID, err)
				}
				if err := gormdb.MarkScheduleRunAbnormalExitWithRetry(runID, message); err != nil {
					log.Printf("[Schedule] Failed to finish schedule run %s after timeout: %v", runID, err)
				}
			})
		}
		go func() {
			timer := time.NewTimer(runTimeout)
			defer timer.Stop()
			select {
			case <-done:
				return
			case <-timer.C:
				markTimeout()
			}
		}()
		defer close(done)
		defer func() {
			if r := recover(); r != nil {
				const size = 64 << 10
				buf := make([]byte, size)
				n := runtime.Stack(buf, true)
				log.Printf("[Schedule] Panic in job %s: %v\n%s", job.Name, r, buf[:n])
				failSyncRun(syncRun, fmt.Sprintf("panic: %v", r))
				failScheduleRun(&scheduleRun, fmt.Sprintf("panic: %v", r))
			}
		}()

		// Execute sync via the pre-created run with a cancellable context. The
		// engine also keeps the child cancel function so API stop can cancel it.
		result, err := scheduledSyncRunner(ctx, engine, runID, forms, job.SyncType)
		if err != nil {
			log.Printf("[Schedule] Sync error for job %s: %v", job.Name, err)
			if ctx.Err() == context.DeadlineExceeded {
				markTimeout()
				return
			}
			if ctx.Err() == context.Canceled {
				failSyncRun(syncRun, err.Error())
				if finishErr := gormdb.FinishScheduleRunWithRetry(runID, string(contract.StatusStopped), "scheduled sync stopped"); finishErr != nil {
					log.Printf("[Schedule] Failed to finish stopped schedule run %s: %v", runID, finishErr)
				}
				return
			}
			failSyncRun(syncRun, err.Error())
			failScheduleRun(&scheduleRun, err.Error())
			return
		}

		endTime := time.Now()
		duration := result.DurationSec

		// Aggregate stats from form results and write form-level records
		for _, fs := range result.FormStats {
			// Write form-level record
			if err := db.Create(&gormdb.SyncRunForm{
				RunID:           runID,
				FormName:        fs.FormName,
				Status:          string(fs.Status),
				TotalRecords:    int64(fs.FetchedCount),
				Inserted:        int64(fs.InsertedCount),
				Updated:         int64(fs.UpdatedCount),
				Failed:          int64(fs.ErrorCount),
				DurationSeconds: fs.DurationSec,
				ErrorMessage:    fs.Error,
			}).Error; err != nil {
				log.Printf("[Schedule] Failed to persist form result for run %s form %s: %v", runID, fs.FormName, err)
			}

			// Write errors if any
			if fs.ErrorCount > 0 && fs.Error != "" {
				if err := db.Create(&gormdb.SyncError{
					RunID:    runID,
					FormName: fs.FormName,
					Level:    "ERROR",
					Message:  fs.Error,
				}).Error; err != nil {
					log.Printf("[Schedule] Failed to persist form error for run %s form %s: %v", runID, fs.FormName, err)
				}
			}
		}

		// Update schedule run
		scheduleRun.EndTime = &endTime
		scheduleRun.Status = string(result.Status)
		if scheduleRun.Status == "" {
			scheduleRun.Status = string(syncengine.StatusFailed)
		}
		if result.Message != "" && result.Status != syncengine.StatusSuccess {
			scheduleRun.ErrorMessage = result.Message
		}
		if err := gormdb.FinishScheduleRunWithRetry(runID, scheduleRun.Status, scheduleRun.ErrorMessage); err != nil {
			log.Printf("[Schedule] Failed to finish schedule run %s: %v", runID, err)
		}

		finalStatus, summaryUpdated := updateJobSummaryFromScheduleRun(job, runID)
		if !summaryUpdated {
			finalStatus = scheduleRun.Status
		}

		log.Printf("[Schedule] Job %s completed: status=%s, duration=%.1fs", job.Name, finalStatus, duration)
	}()
}

// updateJobSummaryFromScheduleRun uses the durable ScheduleRun as the source
// of truth and only updates a job that still points at this run.
func updateJobSummaryFromScheduleRun(job *gormdb.ScheduleJob, runID string) (string, bool) {
	if job == nil {
		return "", false
	}
	persisted, err := gormdb.GetScheduleRun(runID)
	if err != nil {
		log.Printf("[Schedule] Failed to reload schedule run %s: %v", runID, err)
		return "", false
	}
	if persisted.JobID != job.ID || gormdb.DB == nil {
		return persisted.Status, false
	}
	result := gormdb.DB.Model(&gormdb.ScheduleJob{}).
		Where("id = ? AND last_run_id = ?", job.ID, runID).
		Update("last_status", persisted.Status)
	if result.Error != nil {
		log.Printf("[Schedule] Failed to update job summary for run %s: %v", runID, result.Error)
		return persisted.Status, false
	}
	if result.RowsAffected != 1 {
		return persisted.Status, false
	}
	mu.Lock()
	if job.LastRunID == runID {
		job.LastStatus = persisted.Status
	}
	mu.Unlock()
	return persisted.Status, true
}

func notifyScheduleRunComplete(runID string) {
	mu.Lock()
	hook := scheduleRunCompletionHook
	mu.Unlock()
	if hook != nil {
		hook(runID)
	}
}

// SetRunCompletionHook registers a callback invoked when a scheduled sync run completes.
func SetRunCompletionHook(h func(runID string)) {
	mu.Lock()
	defer mu.Unlock()
	scheduleRunCompletionHook = h
}

func failSyncRun(run *gormdb.SyncRun, errMsg string) {
	if run == nil {
		return
	}
	if err := gormdb.FinishSyncRunWithRetry(run.RunID, string(syncengine.StatusFailed), 0, 0, 0, 0, 0, 0, 0, errMsg); err != nil {
		log.Printf("[Schedule] Failed to finish sync run %s: %v", run.RunID, err)
	}
}

func failScheduleRun(run *gormdb.ScheduleRun, errMsg string) {
	if run == nil {
		return
	}
	if err := gormdb.FinishScheduleRunWithRetry(run.RunID, string(contract.StatusFailed), errMsg); err != nil {
		log.Printf("[Schedule] Failed to finish schedule run %s: %v", run.RunID, err)
	}
}

// GetCron returns the cron instance for management.
func GetCron() *cron.Cron {
	return cronInstance
}

// Pause stops future cron dispatches. An already running job is coordinated by
// the shared SyncEngine shutdown controller.
func Pause() {
	mu.Lock()
	paused = true
	c := cronInstance
	mu.Unlock()
	if c != nil {
		c.Stop()
	}
}

func IsPaused() bool {
	mu.Lock()
	defer mu.Unlock()
	return paused
}

// Resume 恢复 Pause 停止的调度：清除 paused 标志、重启 cron 并重新注册任务。
// （原因：robfig/cron v3 在 Stop 后条目不再触发，而旧 startScheduler 只调 ReloadJobs
// 不 Start、不清 paused——stop 后"启动"返回 200 但任务永不执行）
func Resume() error {
	mu.Lock()
	paused = false
	c := cronInstance
	mu.Unlock()
	if c == nil {
		return fmt.Errorf("cron not initialized")
	}
	c.Start()
	return ReloadJobs()
}

// SetEngine stores the sync engine reference for use by ReloadJobs.
func SetEngine(e *syncengine.SyncEngine) {
	engine = e
}

// ReloadJobs reloads all enabled jobs from database and updates cron.
func ReloadJobs() error {
	if cronInstance == nil || engine == nil {
		return fmt.Errorf("cron or engine not initialized")
	}

	db := gormdb.DB
	if db == nil {
		return fmt.Errorf("gorm db not initialized")
	}

	// Remove all existing entries
	entries := cronInstance.Entries()
	for i := len(entries) - 1; i >= 0; i-- {
		cronInstance.Remove(entries[i].ID)
	}

	// Load and register enabled jobs
	var jobs []gormdb.ScheduleJob
	if err := db.Where("enabled = ?", true).Find(&jobs).Error; err != nil {
		return fmt.Errorf("query jobs: %w", err)
	}

	for _, job := range jobs {
		if err := registerJob(&job, engine); err != nil {
			log.Printf("[Schedule] Failed to register job %s: %v", job.Name, err)
		} else {
			log.Printf("[Schedule] Registered job: %s (%s)", job.Name, job.CronExpr)
		}
	}

	return nil
}

// isWithinTimeWindow checks if the current time falls within the configured sync time window.
// Returns true if no window is configured or if the current time is within the window.
// （原因：限制自动同步只在业务低峰期执行，避免高峰时段资源竞争）
func isWithinTimeWindow() bool {
	cfg := config.Get()
	if cfg == nil {
		return true
	}
	startStr := cfg.Sync.TimeWindowStart
	endStr := cfg.Sync.TimeWindowEnd

	// No window configured = always allowed
	if startStr == "" || endStr == "" {
		return true
	}

	now := time.Now()
	nowMinutes := now.Hour()*60 + now.Minute()

	startH, startM, ok1 := parseTimeStr(startStr)
	endH, endM, ok2 := parseTimeStr(endStr)
	if !ok1 || !ok2 {
		return true // Invalid config = allow
	}

	startMinutes := startH*60 + startM
	endMinutes := endH*60 + endM

	if startMinutes <= endMinutes {
		// Normal window: e.g., 02:00-06:00
		return nowMinutes >= startMinutes && nowMinutes <= endMinutes
	}
	// Overnight window: e.g., 22:00-06:00
	return nowMinutes >= startMinutes || nowMinutes <= endMinutes
}

func parseTimeStr(s string) (int, int, bool) {
	parts := strings.Split(s, ":")
	if len(parts) != 2 {
		return 0, 0, false
	}
	h, err1 := strconv.Atoi(parts[0])
	m, err2 := strconv.Atoi(parts[1])
	if err1 != nil || err2 != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, 0, false
	}
	return h, m, true
}

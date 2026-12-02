package syncengine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/circuit"
	"github.com/kingdee-sync/go/internal/config"
	"github.com/kingdee-sync/go/internal/db"
	"github.com/kingdee-sync/go/internal/gormdb"
	"github.com/kingdee-sync/go/internal/kind"
	"github.com/kingdee-sync/go/internal/metrics"
)

// LogCallback is called during sync to record real-time logs.
type LogCallback func(runID, formName, level, message string)

type SyncEngine struct {
	mu                 sync.RWMutex
	current            *SyncResult
	progress           int
	currentForm        string
	startTime          time.Time
	logCallback        LogCallback
	logSkipWarned      bool      // 当前回调断线 episode 是否已告警（原因：cb 为 nil 时每行进度日志刷一条 Skipping，噪声淹没真实告警）
	runID              string    // current run ID
	writer             RowWriter // database write abstraction
	active             bool
	executing          bool
	runCancel          context.CancelFunc
	runDone            chan struct{}
	stopRequested      bool
	gracefulStop       bool
	shutdownRequested  bool
	fetchCancel        context.CancelFunc
	stopWatcherStarted bool
	fetchRows          func(context.Context, string, int) (*kind.QueryResult, error)
	writeRowsFunc      func(context.Context, string, []map[string]interface{}, []string, map[string]string) (UpsertResult, error)
	formQuery          func(string) (config.FormQuery, bool)
	// formRunBudget 单表单预算覆盖值，0 表示按配置与默认值解析（原因：使超时行为可被测试确定性地验证）
	formRunBudget time.Duration
}

func NewSyncEngine() *SyncEngine {
	cfg := config.Get()
	dbType := "sqlserver"
	if cfg != nil {
		effDB := cfg.GetEffectiveDatabase()
		if effDB.Type != "" {
			dbType = effDB.Type
		}
	}

	var writer RowWriter
	switch dbType {
	case "sqlserver":
		writer = NewSQLServerWriter()
		log.Printf("[SYNC-ENGINE] Using SQLServerWriter")
	default:
		// Fallback to SQLServerWriter.
		writer = NewSQLServerWriter()
		log.Printf("[SYNC-ENGINE] Warning: unknown database type=%s, falling back to SQLServerWriter", dbType)
	}

	return &SyncEngine{
		writer: writer,
	}
}

func (e *SyncEngine) runSync(ctx context.Context, runID string, forms []string, syncType string, dryRun bool) (result *SyncResult, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	e.mu.Lock()
	if !e.active || e.current == nil || e.current.RunID != runID {
		e.mu.Unlock()
		return nil, ErrSyncRunNotActive
	}
	if e.executing {
		e.mu.Unlock()
		return nil, ErrSyncAlreadyRunning
	}
	e.executing = true
	result = e.current
	runCtx, cancel := context.WithCancel(ctx)
	fetchCtx, fetchCancel := context.WithCancel(runCtx)
	done := make(chan struct{})
	e.runCancel = cancel
	e.runDone = done
	e.fetchCancel = fetchCancel
	stopRequested := e.stopRequested
	gracefulStop := e.gracefulStop
	watchStop := stopRequested && !e.stopWatcherStarted
	if watchStop {
		e.stopWatcherStarted = true
	}
	e.mu.Unlock()
	ctx = runCtx
	if stopRequested && !gracefulStop {
		cancel()
	}
	if watchStop {
		go e.watchStopTimeout(runID, done)
	}
	defer func() {
		close(done)
		cancel()
		e.mu.Lock()
		e.executing = false
		e.active = false
		e.runCancel = nil
		e.runDone = nil
		e.fetchCancel = nil
		e.mu.Unlock()
	}()

	mode := "live"
	if dryRun {
		mode = "DRY-RUN"
	}
	log.Printf("[%s] Starting sync: forms=%v, type=%s", mode, forms, syncType)
	e.logMsg("", "INFO", fmt.Sprintf("开始同步: %d 个表单, 模式=%s", len(forms), syncTypeLabel(syncType)))

	if len(forms) == 0 {
		forms = config.GetConfiguredFormNames()
		if len(forms) == 0 {
			return nil, fmt.Errorf("no configured forms available for sync")
		}
	}

	// Both API and legacy callers persist the run before entering runSync.
	if gormdb.DB == nil {
		return nil, ErrSyncRunNotPersistent
	}
	var syncRun gormdb.SyncRun
	dbCtx := ctx
	if dbCtx.Err() != nil {
		dbCtx = context.Background()
	}
	if findErr := gormdb.DB.WithContext(dbCtx).Where("run_id = ?", runID).First(&syncRun).Error; findErr != nil {
		return nil, fmt.Errorf("sync run %s is not persisted: %w", runID, findErr)
	}
	heartbeatDone := make(chan struct{})
	var heartbeatWG sync.WaitGroup
	heartbeatWG.Add(1)
	go func() {
		defer heartbeatWG.Done()
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if err := gormdb.UpdateSyncRunHeartbeat(runID); err != nil {
					log.Printf("[HEARTBEAT] Failed to update heartbeat for %s: %v", runID, err)
				}
			case <-heartbeatDone:
				return
			}
		}
	}()
	defer func() {
		close(heartbeatDone)
		heartbeatWG.Wait()
	}()

	// Group forms by priority
	grouped := make(map[int][]string)
	for _, f := range forms {
		p := GetFormPriority(f)
		grouped[p] = append(grouped[p], f)
	}

	// Get sorted priority list
	var priorities []int
	for p := range grouped {
		priorities = append(priorities, p)
	}
	sort.Ints(priorities)

	log.Printf("[SYNC] Priority groups: %v", priorities)
	for _, p := range priorities {
		log.Printf("[SYNC] Group %d: %v", p, grouped[p])
	}

	// Get table concurrency from config
	cfg := config.Get()
	tableConcurrency := 8 // default
	if cfg != nil && cfg.Sync.TableConcurrency > 0 {
		tableConcurrency = cfg.Sync.TableConcurrency
	}

	var mu sync.Mutex
	var results []FormStat

	// Process each priority group sequentially
	for _, priority := range priorities {
		groupForms := grouped[priority]

		// Group 2 (large tables) runs serially; others use semaphore
		concurrency := tableConcurrency
		if priority == 2 {
			concurrency = 1
		}

		log.Printf("[SYNC] Processing group %d with concurrency=%d: %v", priority, concurrency, groupForms)

		// Semaphore for this group
		sem := make(chan struct{}, concurrency)
		var wg sync.WaitGroup

		for _, form := range groupForms {
			wg.Add(1)
			go func(formName string) {
				defer wg.Done()
				select {
				case sem <- struct{}{}: // acquire
				case <-ctx.Done():
					return
				}
				defer func() {
					<-sem // release
				}()

				// 单表单预算：一张表卡住不得吃光整轮看门狗时间。
				// （原因：2026-11-02 即时库存独占 1800 秒，同轮其余 15 张表被连带标记 sync stopped）
				// 遮蔽 ctx 与 fetchCtx，使本表单的拉取与写入自动受同一上限约束；
				// roundCtx 保留轮级上下文，用于区分"本表单超预算"与"整轮被停止"。
				roundCtx := ctx
				formBudget := e.resolveFormBudget(formName)
				ctx, cancelFormBudget := context.WithTimeout(roundCtx, formBudget)
				defer cancelFormBudget()
				fetchCtx, cancelFormFetch := context.WithTimeout(fetchCtx, formBudget)
				defer cancelFormFetch()

				start := time.Now()
				stat := FormStat{
					FormName:  formName,
					TableName: config.FormToTableName(formName),
				}
				// 表名必须通过 SQL 标识符校验才允许进入任何拼接（TRUNCATE/查询/写入），
				// FormToTableName 兜底可透传任意字符（原因：防注入，失败仅置该表单 error）
				if err := config.ValidateSQLIdentifier(stat.TableName); err != nil {
					stat.Status = StatusFailed
					stat.ErrorCount = 1
					stat.Error = fmt.Sprintf("表单 %q 映射的表名不合法，已拒绝执行: %v", formName, err)
					stat.DurationSec = time.Since(start).Seconds()
					mu.Lock()
					results = append(results, stat)
					mu.Unlock()
					e.logMsg(formName, "ERROR", stat.Error)
					return
				}
				if ctx.Err() != nil || e.isFetchStopped() {
					stat.Status = StatusStopped
					stat.Error = "sync stopped"
					mu.Lock()
					results = append(results, stat)
					mu.Unlock()
					return
				}
				_, identityErr := e.isRecoveryRun(runID)
				if identityErr != nil {
					stat.Status = StatusFailed
					stat.ErrorCount = 1
					stat.Error = fmt.Sprintf("sync run identity validation failed: %v", identityErr)
					stat.DurationSec = time.Since(start).Seconds()
					mu.Lock()
					results = append(results, stat)
					mu.Unlock()
					return
				}

				e.mu.Lock()
				e.currentForm = formName
				e.mu.Unlock()

				e.logMsg(formName, "INFO", "开始同步")

				// 1. Load form query config
				getFormQuery := config.GetFormQuery
				if e.formQuery != nil {
					getFormQuery = e.formQuery
				}
				formQuery, ok := getFormQuery(formName)
				if !ok {
					log.Printf("No form query config for %s, skipping", formName)
					e.logMsg(formName, "ERROR", "无表单查询配置，跳过")
					stat.Status = StatusFailed
					stat.Error = "no form query config"
					stat.DurationSec = time.Since(start).Seconds()
					mu.Lock()
					results = append(results, stat)
					mu.Unlock()
					return
				}

				// 2. Parse field keys for row mapping
				var fieldKeyList []string
				if formQuery.FieldKeys != "" {
					for _, k := range strings.Split(formQuery.FieldKeys, ",") {
						if k := strings.TrimSpace(k); k != "" {
							fieldKeyList = append(fieldKeyList, k)
						}
					}
				}

				// 3. Build filter (add incremental time filter if needed)
				baseFilter := formQuery.GetFilter()
				effectiveFilter := baseFilter

				// 快照报表表单（即时库存/科目余额表）每轮 TRUNCATE 全量重写当前时点数据，
				// 严禁叠加增量时间过滤（原因：金蝶即时库存接口对 FModifyDate 过滤返回错误响应；
				// 即便接口接受该过滤，TRUNCATE 后仅写入窗口内数据会造成存量快照全部丢失）
				if syncType == "incremental" && !isSnapshotForm(formName) {
					// Get increment field for this table/form
					incField := config.GetIncrementField(stat.TableName, formName)

					// Get last sync time from DB
					lastTime, err := db.GetLastSyncTime(stat.TableName)
					if err != nil {
						log.Printf("Warning: failed to get last sync time for %s: %v, falling back to full sync", stat.TableName, err)
					} else if lastTime != "" {
						timeFilter := fmt.Sprintf("%s > '%s'", incField, lastTime)
						if baseFilter != "" {
							effectiveFilter = baseFilter + " AND " + timeFilter
						} else {
							effectiveFilter = timeFilter
						}
						log.Printf("[INCREMENTAL] %s: using filter '%s' (last sync: %s)", formName, effectiveFilter, lastTime)
					} else {
						log.Printf("[INCREMENTAL] %s: no last sync time found, doing full sync", formName)
					}
				}

				if e.fetchRows == nil && !isSnapshotForm(formName) && len(cursorKeysForForm(formName)) > 0 {
					e.syncCursorForm(ctx, fetchCtx, runID, formName, stat.TableName, formQuery, fieldKeyList, effectiveFilter, syncType, dryRun, &stat)
					if stat.Status == StatusSuccess && GetFormPriority(formName) == 2 && !dryRun {
						if err := gormdb.ClearCheckpoint(formName); err != nil {
							log.Printf("[CHECKPOINT] Warning: failed to clear cursor checkpoint for %s: %v", formName, err)
						}
					}
					stat.DurationSec = time.Since(start).Seconds()
					if stat.Status == "" {
						stat.Status = StatusSuccess
					}
					mu.Lock()
					results = append(results, stat)
					e.mu.Lock()
					e.progress = len(results) * 100 / len(forms)
					e.mu.Unlock()
					mu.Unlock()
					// 不在此输出单个表单完成日志，等所有表单完成后统一汇总（原因：避免中途刷屏）
					return
				}

				// 4. Check checkpoint for large tables (Group 2) - 断点续传
				startRow := 0
				priority := GetFormPriority(formName)
				if priority == 2 {
					cp, checkpointErr := gormdb.GetCheckpoint(formName)
					if checkpointErr != nil {
						stat.Status = StatusFailed
						stat.ErrorCount = 1
						stat.Error = fmt.Sprintf("checkpoint load failed: %v", checkpointErr)
						stat.DurationSec = time.Since(start).Seconds()
						mu.Lock()
						results = append(results, stat)
						mu.Unlock()
						return
					}
					if cp != nil && cp.LastPosition > 0 {
						belongs, belongsErr := e.checkpointBelongsToRun(cp, runID)
						if belongsErr != nil {
							stat.Status = StatusFailed
							stat.ErrorCount = 1
							stat.Error = fmt.Sprintf("checkpoint identity validation failed: %v", belongsErr)
							stat.DurationSec = time.Since(start).Seconds()
							mu.Lock()
							results = append(results, stat)
							mu.Unlock()
							return
						}
						if belongs {
							startRow = int(cp.LastPosition)
							log.Printf("[CHECKPOINT] Resuming %s from position %d", formName, startRow)
							e.logMsg(formName, "INFO", fmt.Sprintf("从断点继续: position=%d", startRow))
						}
					}
				}

				// 5. Query from Kingdee
				// 科目余额表走专用 GetSysReportData API（按月同步）
				var result *kind.QueryResult
				var err error

				if e.fetchRows != nil {
					result, err = e.fetchRows(fetchCtx, formName, startRow)
				} else if formName == "科目余额表" {
					e.logMsg(formName, "INFO", "使用 GetSysReportData API 按月同步...")
					client := kind.SharedClient()
					endYear, endPeriod := accountBalanceEndPeriod(time.Now())
					startYear, startPeriod := 2025, 1
					if syncType == "incremental" {
						// 增量同步只拉最近 6 个月（结束月往前推），避免每次全量拉 19 个月。
						// （原因：科目余额每月才变一次，此前增量也全量拉 98 万条耗时 14 分钟，
						// 占增量同步总耗时 96%；6 个月窗口覆盖当月及近 5 个月的调账修正）
						startYear, startPeriod = accountBalanceStartPeriod(time.Now(), 6)
						e.logMsg(formName, "INFO", fmt.Sprintf("增量窗口: %d-%02d 至 %d-%02d", startYear, startPeriod, endYear, endPeriod))
					}
					abParams := kind.AccountBalanceParams{
						AcctBookID:    "002",
						Currency:      "1",
						StartYear:     startYear,
						StartPeriod:   startPeriod,
						EndYear:       endYear,
						EndPeriod:     endPeriod,
						BalanceLevel:  4,
						ShowDetail:    true,
						ShowForbidden: true,
						ShowZero:      true,
						OnMonthFetched: func(year, period, rowsInMonth, totalRows int) {
							msg := fmt.Sprintf("月 %d-%02d: %d 条 (累计 %d 条)", year, period, rowsInMonth, totalRows)
							e.logMsg(formName, "INFO", msg)
						},
					}
					result, err = client.QueryAccountBalanceContext(fetchCtx, abParams)
				} else {
					queryParams := kind.QueryParams{
						FormID:       formQuery.FormID,
						FieldKeys:    formQuery.FieldKeys,
						Filter:       effectiveFilter,
						Limit:        0,
						StartRow:     startRow,
						FieldKeyList: fieldKeyList,
					}

					e.logMsg(formName, "INFO", "正在查询金蝶 API...")

					queryParams.ProgressCallback = func(total int, page int) {
						msg := fmt.Sprintf("拉取进度: %d 条 (第 %d 页)", total, page)
						e.logMsg(formName, "INFO", msg)
					}

					client := kind.SharedClient()
					result, err = client.QueryDataContext(fetchCtx, queryParams)
				}
				if err != nil {
					log.Printf("Failed to query %s: %v", formName, err)
					if cause, exceeded := formBudgetExceededCause(roundCtx, ctx, fetchCtx, formBudget); exceeded {
						stat.Status = StatusFailed
						stat.ErrorCount = 1
						stat.Error = cause
						e.logMsg(formName, "ERROR", cause)
					} else if ctx.Err() != nil || fetchCtx.Err() != nil || e.isFetchStopped() {
						stat.Status = StatusStopped
						stat.Error = "sync stopped"
					} else {
						e.logMsg(formName, "ERROR", "查询失败: "+err.Error())
						stat.Status = StatusFailed
						stat.ErrorCount = 1
						stat.Error = err.Error()
					}
					stat.DurationSec = time.Since(start).Seconds()
					mu.Lock()
					results = append(results, stat)
					mu.Unlock()
					return
				}
				if ctx.Err() != nil {
					if cause, exceeded := formBudgetExceededCause(roundCtx, ctx, fetchCtx, formBudget); exceeded {
						stat.Status = StatusFailed
						stat.ErrorCount = 1
						stat.Error = cause
					} else {
						stat.Status = StatusStopped
						stat.Error = "sync stopped"
					}
					stat.DurationSec = time.Since(start).Seconds()
					mu.Lock()
					results = append(results, stat)
					mu.Unlock()
					return
				}

				if len(result.Rows) == 0 {
					log.Printf("No data returned for %s", formName)
					e.logMsg(formName, "WARN", "源端返回空结果")
					// Full sync with empty source: mark as failed to prevent
					// accidental target table clearing. Only explicit reset mode
					// or manually confirmed empty source should clear targets.
					if syncType == "full" {
						stat.Status = StatusFailed
						stat.Error = "full sync returned empty source; skipped to prevent accidental data loss"
						stat.ErrorCount = 1
						e.logMsg(formName, "WARN", "全量同步源端为空，已跳过以防止数据丢失")
						// Do NOT clear checkpoint on failure — preserve recovery state.
					} else {
						stat.Status = StatusSuccess
						if priority == 2 && !dryRun {
							if err := gormdb.ClearCheckpoint(formName); err != nil {
								log.Printf("[CHECKPOINT] Warning: failed to clear checkpoint for %s: %v", formName, err)
							}
						}
					}
					stat.DurationSec = time.Since(start).Seconds()
					mu.Lock()
					results = append(results, stat)
					e.mu.Lock()
					e.progress = len(results) * 100 / len(forms)
					e.mu.Unlock()
					mu.Unlock()
					return
				}

				stat.FetchedCount = len(result.Rows)
				fieldKeyList = appendDerivedWriteFields(formName, fieldKeyList)
				e.logMsg(formName, "INFO", fmt.Sprintf("查询到 %d 条数据", len(result.Rows)))

				log.Printf("[SYNC] %s: fetched %d rows", formName, len(result.Rows))

				// 4. Upsert to DB (or dry-run)
				if dryRun {
					// Dry-run logs only aggregate counts; row values may contain business data.
					log.Printf("[DRY-RUN] Simulated write for %s: rows=%d", formName, stat.FetchedCount)
					e.logMsg(formName, "INFO", fmt.Sprintf("模拟写入 %d 条数据", stat.FetchedCount))
					stat.InsertedCount = stat.FetchedCount
				} else {
					// Reset mode and snapshot forms (科目余额表/即时库存): truncate before write.
					// （原因：快照表每次都需要全量覆盖，无论同步模式）
					spec, isSnapshot := snapshotSpecFor(formName)
					// 写入器具备单事务替换能力时不再事务外 TRUNCATE：
					// 换入失败即整体回滚，目标表保持上一轮快照（原因：见 ADR-0007 的清空事故）
					snapshotReplace := isSnapshot && e.supportsSnapshotReplace()
					// 快照表单在写入器不具备替换能力时直接失败，绝不回退到事务外 TRUNCATE
					// （原因：该回退正是 2026-11-02 事故中"清空成功、写入失败 → 生产表 0 行"
					// 的路径本身；ADR-0007 只是旁路它，这里将其封死——缺失能力属配置错误，
					// 失败一张表比清空一张表好；MERGE 路径不删旧行，同样无法满足快照全量语义）
					if blocked, reason := unsafeTruncateBlocked(isSnapshot, snapshotReplace); blocked && len(result.Rows) > 0 {
						log.Printf("[TRUNCATE] BLOCKED %s: %s; aborting form", stat.TableName, reason)
						e.logMsg(formName, "ERROR", "拒绝不安全清表操作: "+reason)
						stat.Status = StatusFailed
						stat.ErrorCount = 1
						stat.Error = reason
					} else if !snapshotReplace && syncType == "reset" && len(result.Rows) > 0 {
						TableName := stat.TableName
						log.Printf("[TRUNCATE] reset mode: truncating %s after fetch, before write", TableName)
						e.logMsg(formName, "INFO", fmt.Sprintf("重置模式：清空表 %s", TableName))
						if db.DB == nil {
							log.Printf("[TRUNCATE] Error: db.DB is nil, cannot truncate %s; aborting form", TableName)
							e.logMsg(formName, "ERROR", "数据库未连接，无法清空表，跳过此表单")
							stat.Status = StatusFailed
							stat.ErrorCount = 1
							stat.Error = "db.DB is nil, cannot truncate"
						} else if _, err := db.DB.Exec("TRUNCATE TABLE dbo." + TableName + ""); err != nil {
							log.Printf("[TRUNCATE] Error: failed to truncate %s: %v; aborting form", TableName, err)
							e.logMsg(formName, "ERROR", "清空表失败: "+err.Error())
							stat.Status = StatusFailed
							stat.ErrorCount = 1
							stat.Error = "truncate failed: " + err.Error()
						} else {
							e.logMsg(formName, "INFO", "表已清空")
						}
					}
					// Skip write if truncate failed
					if stat.Status == StatusFailed {
						// already marked above
					} else {
						e.logMsg(formName, "INFO", "正在写入数据库...")
						// Aggregate snapshot forms by PK before write to deduplicate rows.
						// （原因：金蝶即时库存 API 可能返回同一物料+仓库的多行碎片化数据，需聚合）
						writeRows := result.Rows
						// （原因：聚合逻辑仅适用于即时库存，科目余额表是报表数据，每行已是完整记录，不应聚合）
						if spec.aggregate {
							writeRows = aggregateRowsByKey(result.Rows, fieldKeyList, formQuery.FieldMap)
							if len(writeRows) < len(result.Rows) {
								log.Printf("[AGGREGATE] %s: %d rows aggregated to %d rows", formName, len(result.Rows), len(writeRows))
							}
						}
						upsertRes, err := e.writeRowsWithMode(ctx, stat.TableName, writeRows, fieldKeyList, formQuery.FieldMap, snapshotReplace, spec.scopeCols)
						cause, budgetExceeded := formBudgetExceededCause(roundCtx, ctx, fetchCtx, formBudget)
						if err != nil {
							msg := err.Error()
							if budgetExceeded {
								msg = cause + ": " + msg
							}
							log.Printf("Failed to upsert %s: %v", formName, err)
							e.logMsg(formName, "ERROR", "写入失败: "+msg)
							stat.Status = StatusFailed
							stat.ErrorCount = 1
							stat.Error = msg
						} else if ctx.Err() != nil {
							// A shutdown deadline may cancel the run context while a
							// writer returns successfully after its request was submitted.
							// Do not advance or clear the checkpoint in that case.
							if budgetExceeded {
								stat.Status = StatusFailed
								stat.ErrorCount = 1
								stat.Error = cause
								e.logMsg(formName, "ERROR", cause)
							} else {
								stat.Status = StatusStopped
								stat.Error = "sync stopped"
							}
						} else {
							stat.InsertedCount = upsertRes.Inserted
							stat.UpdatedCount = upsertRes.Updated
							e.logMsg(formName, "INFO", fmt.Sprintf("写入完成: %d 条 (新增 %d, 更新 %d)", upsertRes.Total, upsertRes.Inserted, upsertRes.Updated))

							// Save checkpoint for large tables after successful write
							if priority == 2 && !dryRun {
								newPosition := int64(startRow + len(result.Rows))
								if err := gormdb.SaveCheckpointForRun(formName, runID, newPosition, ""); err != nil {
									log.Printf("[CHECKPOINT] Warning: failed to save checkpoint for %s: %v", formName, err)
								} else {
									log.Printf("[CHECKPOINT] Saved checkpoint for %s: position=%d", formName, newPosition)
								}
							}

							// Snapshot forms (即时库存/科目余额表) are TRUNCATE + full rewrite
							// above, so the target table always equals the source — there
							// are no orphans to delete. Skipping avoids a giant NOT IN
							// DELETE (56599+ values) that stalls the connection.
							// （原因：快照表全量先清空再重写，表内容由源决定，无孤儿；
							// 超大 NOT IN 删除会卡住应用，见 DeleteOrphaned 实测）
						}
					}
				}

				if stat.Status == "" {
					stat.Status = StatusSuccess
				}

				// Clear checkpoint on successful completion
				if priority == 2 && stat.Status == StatusSuccess && !dryRun {
					if err := gormdb.ClearCheckpoint(formName); err != nil {
						log.Printf("[CHECKPOINT] Warning: failed to clear checkpoint for %s: %v", formName, err)
					} else {
						log.Printf("[CHECKPOINT] Cleared checkpoint for completed form %s", formName)
					}
				}

				stat.DurationSec = time.Since(start).Seconds()

				mu.Lock()
				results = append(results, stat)
				e.mu.Lock()
				e.progress = len(results) * 100 / len(forms)
				e.mu.Unlock()
				mu.Unlock()

				log.Printf("[%s] Synced %s: fetched=%d, inserted=%d, errors=%d, duration=%.2fs",
					mode, formName, stat.FetchedCount, stat.InsertedCount, stat.ErrorCount, stat.DurationSec)
				// 不在此输出单个表单完成日志，等所有表单完成后统一汇总（原因：避免中途刷屏，用户更关心最终汇总）
			}(form)
		}

		wg.Wait()
	}

	var totalRecords, totalInserted, totalErrors int
	status := StatusSuccess
	failedForms := 0
	successForms := 0
	for _, r := range results {
		totalRecords += r.FetchedCount
		totalInserted += r.InsertedCount
		totalErrors += r.ErrorCount
		if r.Status == StatusSuccess {
			successForms++
		} else {
			failedForms++
		}
	}
	// 统一输出汇总日志（原因：避免中途刷屏，用户更关心最终汇总）
	e.logMsg("", "INFO", fmt.Sprintf("=== 同步完成 ==="))
	for _, r := range results {
		icon := "✅"
		if r.Status != StatusSuccess {
			icon = "❌"
		}
		e.logMsg(r.FormName, "INFO", fmt.Sprintf("%s 拉取 %d, 写入 %d, 错误 %d, 耗时 %.1fs",
			icon, r.FetchedCount, r.InsertedCount, r.ErrorCount, r.DurationSec))
	}
	e.logMsg("", "INFO", fmt.Sprintf("总计: %d 个表单, 拉取 %d, 写入 %d, 错误 %d",
		len(results), totalRecords, totalInserted, totalErrors))

	// Run data verification for successfully synced forms
	// （原因：同步完成后抽样校验数据一致性，发现"数据对不上"问题）
	if !dryRun && e.formQuery != nil {
		for _, r := range results {
			if r.Status != StatusSuccess || r.FetchedCount == 0 {
				continue
			}
			formQuery, _ := e.formQuery(r.FormName)
			if formQuery.FormID == "" {
				continue
			}
			verResult := e.VerifySamples(ctx, r.TableName, r.FormName, strings.Split(formQuery.FieldKeys, ","), formQuery.FieldMap, 10)
			if verResult.Mismatched > 0 {
				e.logMsg(r.FormName, "WARNING", fmt.Sprintf("数据校验发现 %d 条不一致 (抽样 %d)", verResult.Mismatched, verResult.Sampled))
			}
		}
	}

	if failedForms > 0 && successForms == 0 {
		status = StatusFailed
	} else if failedForms > 0 {
		status = StatusPartial
	}

	e.mu.Lock()
	var currentRun gormdb.SyncRun
	var abnormalPersistErr error
	if err := gormdb.DB.Where("run_id = ?", runID).First(&currentRun).Error; err == nil {
		currentStatus := contract.SyncStatus(currentRun.Status)
		ctxErr := ctx.Err()
		if ctxErr != nil && !e.stopRequested {
			message := fmt.Sprintf("abnormal exit: sync context ended: %v", ctxErr)
			if err := gormdb.MarkSyncRunAbnormalExitWithRetry(runID, message); err != nil {
				abnormalPersistErr = err
				log.Printf("[SYNC] Failed to mark context-ended run %s abnormal: %v", runID, err)
			}
			currentStatus = contract.StatusFailedAbnormalExit
		} else if ctxErr != nil && e.stopRequested && currentStatus == contract.StatusRunning {
			if err := gormdb.UpdateSyncRunStatus(runID, string(contract.StatusStopping), "sync context canceled by user"); err != nil {
				log.Printf("[SYNC] Failed to enter stopping for %s: %v", runID, err)
			} else {
				currentStatus = contract.StatusStopping
			}
		}
		if currentStatus == contract.StatusStopping {
			if e.stopRequested || ctxErr == nil {
				status = StatusStopped
			} else {
				status = StatusFailedAbnormalExit
			}
		} else if contract.IsTerminalStatus(currentStatus) {
			status = SyncStatus(currentStatus)
		}
	}

	result.Status = status
	result.EndTime = time.Now()
	result.DurationSec = time.Since(result.StartTime).Seconds()
	result.TotalRecords = totalInserted
	result.FormStats = results
	if status == StatusStopped {
		result.Message = "同步已停止"
	} else if status == StatusFailedAbnormalExit {
		result.Message = fmt.Sprintf("异常退出: 同步上下文结束: %v", ctx.Err())
	} else {
		result.Message = fmt.Sprintf("[%s] 同步完成: %d 个表单共 %d 条记录 (拉取 %d 条, 错误 %d 条)",
			syncTypeLabel(syncType), len(forms), totalInserted, totalRecords, totalErrors)
	}
	e.progress = 100

	// RequestStop and this block share e.mu, so the first finalization decision wins.
	dbStatus := string(status)
	var finishErr error
	if status != StatusFailedAbnormalExit {
		finishErr = gormdb.FinishSyncRunWithRetry(runID, dbStatus, result.DurationSec,
			int64(totalRecords), int64(totalInserted), int64(totalErrors),
			len(forms), successForms, failedForms, "")
	} else {
		finishErr = abnormalPersistErr
	}
	if finishErr != nil {
		log.Printf("[SYNC] Failed to finish sync_run %s after retries: %v", runID, finishErr)
		result.Status = StatusFailedAbnormalExit
		result.Message = fmt.Sprintf("abnormal exit: failed to persist final state: %v", finishErr)
		e.current.Status = StatusFailedAbnormalExit
		e.current.Message = result.Message
	} else {
		log.Printf("[SYNC] Finished sync_run %s: status=%s", runID, dbStatus)
		if persisted, err := gormdb.GetSyncRun(runID); err == nil {
			result.Status = SyncStatus(persisted.Status)
		} else {
			log.Printf("[SYNC] Failed to reload finished sync_run %s: %v", runID, err)
		}
	}
	e.mu.Unlock()

	// 运行终态暴露至指标面（原因：架构审阅 F5——预算机制已存在但无指标可观测；
	// 手动与调度轮全部收口于此，单点覆盖所有路径；放在 e.mu 之外避免锁内做指标写入）
	formObs := make([]metrics.FormObservation, 0, len(results))
	for _, s := range results {
		formObs = append(formObs, metrics.FormObservation{
			FormName:    s.FormName,
			Status:      string(s.Status),
			DurationSec: s.DurationSec,
		})
	}
	metrics.ObserveFormRuns(syncType, formObs)
	metrics.ObserveRunTerminal(string(result.Status), syncType)

	log.Printf("[%s] Sync completed: status=%s, fetched=%d, inserted=%d, errors=%d, duration=%.2fs",
		mode, status, totalRecords, totalInserted, totalErrors, result.DurationSec)
	return result, nil
}

func (e *SyncEngine) syncCursorForm(ctx, fetchCtx context.Context, runID, formName, tableName string, formQuery config.FormQuery, fieldKeys []string, baseFilter, syncType string, dryRun bool, stat *FormStat) {
	cursorKeys := cursorKeysForForm(formName)
	if err := ValidateCursorKeyFields(fieldKeys, cursorKeys); err != nil {
		stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, err.Error()
		return
	}
	// 纵深防御：本函数内部有 TRUNCATE/暂存表名拼接，入口再校验一次表名
	// （原因：即使调用方已过滤，任何未来新调用路径都不能绕过）
	if err := config.ValidateSQLIdentifier(tableName); err != nil {
		stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, err.Error()
		return
	}
	// Kingdee caps single-page responses at 10000 rows server-side
	// (verified: Limit=50000 still returns 10000). Keep the cap aligned.
	// （原因：实测金蝶服务端强制单页 10000 条，请求 50000 无效且会因
	// len < pageSize 提前结束导致漏数据）
	pageSize := config.Get().Kingdee.PageSize
	if pageSize <= 0 || pageSize > 10000 {
		pageSize = 10000
	}
	client := kind.SharedClient()
	var previous []interface{}
	truncated := false
	resumed := false

	// 游标断点续传：本 run 的 checkpoint 带持久化游标时恢复 previous 续拉。
	// 同时视同已 TRUNCATE（断点前的页已写入目标表，再清表会丢已写数据）。
	// （原因：千万级大表现状中断即整表重跑，是周日全量超时的放大器）
	if !dryRun {
		cp, cpErr := gormdb.GetCheckpoint(formName)
		if cpErr != nil {
			stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("checkpoint load failed: %v", cpErr)
			return
		}
		if cp != nil && cp.CursorValue != "" {
			belongs, belongsErr := e.checkpointBelongsToRun(cp, runID)
			if belongsErr != nil {
				stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("checkpoint identity validation failed: %v", belongsErr)
				return
			}
			if belongs {
				var restored []interface{}
				if err := json.Unmarshal([]byte(cp.CursorValue), &restored); err != nil || len(restored) != len(cursorKeys) {
					e.logMsg(formName, "WARN", fmt.Sprintf("游标断点格式不兼容，改为全量拉取: %v", err))
				} else {
					previous = restored
					truncated = true
					resumed = true
					e.logMsg(formName, "INFO", "从游标断点续传: "+cp.CursorValue)
				}
			}
		}
	}

	// Full sync: collect all fetched PKs into a staging table so we can later
	// delete target rows that Kingdee no longer has (orphan cleanup).
	// （原因：游标表单之前从不清理金蝶已删除的记录；PK 走 staging 表避免内存爆炸）
	// 续传 run 禁用孤儿清理：staging 表只含本次续拉的页，断点前的已写行会被误判为孤儿
	// （原因：宁可漏删一轮，不可误删已写数据）
	var pkCollector *sourceKeyCollector
	if syncType == "full" && !dryRun && !resumed {
		pkStr := db.GetPrimaryKey(tableName)
		if pkStr != "" {
			pkCols, invalidPK := parsePKColumns(pkStr)
			if len(invalidPK) > 0 {
				// 残缺 PK 下 staging/反连接会误删，跳过本轮孤儿清理（原因：宁可漏删一轮）
				log.Printf("[SYNC-ENGINE] %s: PK columns %q failed identifier check, orphan cleanup disabled for this run", tableName, strings.Join(invalidPK, ","))
				pkCols = nil
			}
			if len(pkCols) > 0 {
				sqlWriter, isSQL := e.writer.(*SQLServerWriter)
				if isSQL {
					collector, cErr := newSourceKeyCollector(ctx, sqlWriter, tableName, pkCols, formQuery.FieldMap)
					if cErr != nil {
						e.logMsg(formName, "WARN", "孤儿删除准备失败(将跳过): "+cErr.Error())
					} else {
						pkCollector = collector
						defer pkCollector.Drop(context.Background())
					}
				}
			}
		}
	}

	for page := 1; ; page++ {
		filter := baseFilter
		if len(previous) > 0 {
			var err error
			filter, err = BuildCursorFilter(baseFilter, cursorKeys, previous)
			if err != nil {
				stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("cursor page %d filter: %v", page, err)
				return
			}
		}
		result, err := client.QueryDataContext(fetchCtx, kind.QueryParams{FormID: formQuery.FormID, FieldKeys: formQuery.FieldKeys, FieldKeyList: fieldKeys, Filter: filter, Limit: pageSize, SinglePage: true, OrderString: CursorOrderString(cursorKeys)})
		if err != nil {
			// 熔断器处于 Open 状态时不进入重试循环：此时请求未发出即被秒拒，
			// 1s/2s/3s 短重试在 60s 冷却窗口内必然同样失败，直接标记该表单失败，
			// 由下一轮定时任务凭 checkpoint 续传补齐
			// （原因：2026-12-02 04:00 partial 事故，熔断误触发 + 无效重试成批打死后续表单）
			if circuit.IsOpen(err) {
				stat.Status = StatusFailed
				stat.ErrorCount = 1
				stat.Error = fmt.Sprintf("cursor page %d: %v", page, err)
				return
			}
			// Retry up to 3 times for network errors (connection reset, timeout, etc.)
			retried := false
			for attempt := 0; attempt < 3 && !retried; attempt++ {
				backoff := time.Duration(attempt+1) * time.Second
				e.logMsg(formName, "WARNING", fmt.Sprintf("cursor page %d error: %v, retrying in %v (attempt %d/3)", page, err, backoff, attempt+1))
				time.Sleep(backoff)
				result, err = client.QueryDataContext(fetchCtx, kind.QueryParams{FormID: formQuery.FormID, FieldKeys: formQuery.FieldKeys, FieldKeyList: fieldKeys, Filter: filter, Limit: pageSize, SinglePage: true, OrderString: CursorOrderString(cursorKeys)})
				if err == nil {
					retried = true
					e.logMsg(formName, "INFO", fmt.Sprintf("cursor page %d retry successful after %d attempts", page, attempt+1))
					break
				}
			}
			if err != nil {
				stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("cursor page %d: %v", page, err)
				return
			}
		}
		if len(result.Rows) == 0 {
			break
		}
		current, err := ValidateCursorPage(result.Rows, cursorKeys, previous)
		if err != nil {
			// 末页整页都是无游标键的头行（金蝶割接数据）时，继续翻页只会重复同一过滤条件；
			// 按数据末尾处理，避免整表单被误判失败。（原因：weekly_full 曾因 1 条头行中断）
			if errors.Is(err, errCursorPageWithoutKeys) && isTerminalEmptyCursorPage(len(result.Rows), pageSize) {
				e.logMsg(formName, "WARN", fmt.Sprintf("第 %d 页 %d 行均缺少游标键，按末页跳过: %v", page, len(result.Rows), err))
				break
			}
			stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("cursor page %d: %v", page, err)
			return
		}
		if !truncated && syncType == "reset" && !dryRun {
			if db.DB == nil {
				stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, "database not initialized"
				return
			}
			if _, err := db.DB.Exec("TRUNCATE TABLE dbo." + tableName + ""); err != nil {
				stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, "truncate failed: "+err.Error()
				return
			}
			truncated = true
		}
		stat.FetchedCount += len(result.Rows)
		if dryRun {
			stat.InsertedCount += len(result.Rows)
		} else {
			upsertRes, err := e.writeRowsWithContext(ctx, tableName, result.Rows, appendDerivedWriteFields(formName, fieldKeys), formQuery.FieldMap)
			if err != nil {
				stat.Status, stat.ErrorCount = StatusFailed, 1
				stat.Error = fmt.Sprintf("cursor page %d write: total=%d err=%v", page, upsertRes.Total, err)
				return
			}
			stat.InsertedCount += upsertRes.Inserted
			stat.UpdatedCount += upsertRes.Updated
		}
		// Accumulate PKs for full-sync orphan cleanup
		if pkCollector != nil {
			if err := pkCollector.AddPage(ctx, result.Rows); err != nil {
				log.Printf("[ORPHAN] Warning: failed to stage PKs for %s: %v", formName, err)
			}
		}
		previous = current
		// 每页写库成功后持久化游标；写失败仅告警不中断（原因：与 StartRow 路径 :1349 语义一致，
		// 断点丢失最多退化为整表重跑，不应让正常同步因元数据写入失败而中断）
		if !dryRun {
			if cpJSON, jErr := json.Marshal(previous); jErr == nil {
				if sErr := gormdb.SaveCursorCheckpoint(formName, runID, int64(stat.FetchedCount), string(cpJSON)); sErr != nil {
					log.Printf("[CHECKPOINT] Warning: failed to persist cursor for %s: %v", formName, sErr)
				}
			}
		}
		e.logMsg(formName, "INFO", fmt.Sprintf("同步进度: %d 条 (第 %d 页)", stat.FetchedCount, page))
		if len(result.Rows) < pageSize {
			break
		}
	}
	if stat.FetchedCount == 0 && syncType == "full" {
		stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, "full sync returned empty source"
		return
	}
	// Completeness gate: total written (inserted + updated) must reach fetched.
	// A MERGE counts pre-existing rows as "updated", so InsertedCount alone is
	// not the written count — use the sum, otherwise a full sync that wrote
	// everything (all as updates) is misread as a partial write and the
	// orphan-cleanup below is skipped.
	// （原因：MERGE 把已存在行计入 updated，只用 inserted 会把"全部写入成功"误判为部分写入而跳过孤儿删除）
	if !isWriteComplete(stat.FetchedCount, stat.InsertedCount, stat.UpdatedCount) {
		log.Printf("[SYNC] Warning: fetched/written mismatch for %s: fetched=%d written=%d (minor database filtering)", formName, stat.FetchedCount, stat.InsertedCount+stat.UpdatedCount)
		return
	}
	// 续传 run 跳过目标行数核对：targetCount 含断点前已写行，与本 run 拉取数必然不等（原因：核对仅对完整单 run 有意义）
	if !dryRun && syncType == "reset" && stat.FetchedCount > 0 && !resumed {
		if db.DB == nil {
			stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, "database not initialized"
			return
		}
		var targetCount int
		if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM dbo."+tableName+"").Scan(&targetCount); err != nil {
			stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, "target count failed: "+err.Error()
			return
		}
		if targetCount != stat.FetchedCount {
			stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("cursor target count mismatch: fetched=%d target=%d", stat.FetchedCount, targetCount)
			return
		}
	}

	// Full sync: delete target rows absent from the fetched source (orphans).
	// The collector staged every page's PKs; completeness gates inside
	// ReconcileAndDelete block deletion on partial writes.
	// （原因：游标表单全量同步补齐孤儿删除；recovery 运行跳过，与快照表路径一致）
	if pkCollector != nil && syncType == "full" && stat.Status != StatusFailed {
		currentRecovery, recoveryErr := e.isRecoveryRun(runID)
		if recoveryErr != nil {
			stat.Status, stat.ErrorCount, stat.Error = StatusFailed, 1, fmt.Sprintf("sync run identity validation failed before cleanup: %v", recoveryErr)
		} else if !currentRecovery && !e.isCleanupDisabled() {
			deleted, delErr := pkCollector.ReconcileAndDelete(ctx, tableName, stat.FetchedCount, stat.InsertedCount+stat.UpdatedCount)
			if delErr != nil {
				log.Printf("[ORPHAN] Warning: orphan deletion failed for %s: %v", formName, delErr)
				e.logMsg(formName, "WARN", "孤儿删除失败: "+delErr.Error())
			} else if deleted > 0 {
				log.Printf("[FULL-SYNC] Deleted %d orphaned rows from %s (removed in Kingdee)", deleted, tableName)
				e.logMsg(formName, "INFO", fmt.Sprintf("删除 %d 条孤儿记录", deleted))
			}
		}
	}

	// 游标表单大多不在 priority==2 组（调用方清理覆盖不到），成功终点自行清理断点，
	// 防止残留游标（原因：残留虽不会被新 run 误恢复——runID 校验拦截——但属脏状态）
	if !dryRun {
		if err := gormdb.ClearCheckpoint(formName); err != nil {
			log.Printf("[CHECKPOINT] Warning: failed to clear cursor checkpoint for %s: %v", formName, err)
		}
	}

	stat.Status = StatusSuccess
}

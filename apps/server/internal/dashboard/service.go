package dashboard

import (
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/db"
	"github.com/kingdee-sync/go/internal/gormdb"
	"github.com/kingdee-sync/go/internal/kind"
	"github.com/kingdee-sync/go/internal/monitor"
)

// Health cache to avoid frequent slow checks
var (
	healthCache     HealthStatus
	healthCacheTime time.Time
	healthMu        sync.RWMutex
	healthTTL       = 5 * time.Second // cache for 5 seconds
)

// TodayStats holds today's dashboard statistics.
type TodayStats struct {
	SyncCount    int     `json:"sync_count"`
	SuccessRate  float64 `json:"success_rate"`
	FailCount    int     `json:"fail_count"`
	PendingCount int     `json:"pending_count"`
	AvgDuration  float64 `json:"avg_duration"`
	LastSyncTime string  `json:"last_sync_time"`
	// Yesterday comparison
	YesterdaySyncCount int     `json:"yesterday_sync_count"`
	YesterdayRate      float64 `json:"yesterday_success_rate"`
}

// TrendDay holds a single day's trend data.
type TrendDay struct {
	Date        string  `json:"date"`
	SyncCount   int     `json:"sync_count"`
	Records     int     `json:"records"`
	SuccessRate float64 `json:"success_rate"`
}

// DailyStat holds one calendar day's run aggregation for the multi-day
// heatmap (SYNC DECK V3 30 天热图数据源).
type DailyStat struct {
	Date      string `json:"date"`
	SyncCount int    `json:"sync_count"`
	// 与 TodayStats.FailCount 同口径：failed + failed_abnormal_exit 都算失败
	//（原因：热图红描边与今日失败数不能两套语义）
	FailedCount int `json:"failed_count"`
	Records     int `json:"records"`
}

// GetDailyStats aggregates runs per calendar day over the trailing `days`
// calendar days (inclusive today), zero-filling days without runs so the
// frontend heatmap grid is always rectangular. days is clamped to [7, 90].
//
// 聚合在内存完成而非 SQL GROUP BY DATE(...)：SQLite 与 MySQL 的日期函数与
// 返回类型不一致，窗口内逐行拉三列后按本地日期归档，跨双库语义一致且单次
// 查询（原因：避免 30 天 × 每日多条 count 的 N+1，也避免方言分叉）。
func GetDailyStats(days int) []DailyStat {
	if days < 7 {
		days = 7
	}
	if days > 90 {
		days = 90
	}
	gdb := gormdb.DB
	if gdb == nil {
		return []DailyStat{}
	}

	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	windowStart := todayStart.AddDate(0, 0, -(days - 1))

	type runRow struct {
		StartTime    time.Time `gorm:"column:start_time"`
		Status       string    `gorm:"column:status"`
		TotalRecords int64     `gorm:"column:total_records"`
	}
	var rows []runRow
	// Model() 带上 SyncRun 软删 scope：回收前的软删行不计入热图（原因：与
	// 全站列表口径一致，原生 Table() 会绕过 scope）
	if err := gdb.Model(&gormdb.SyncRun{}).
		Select("start_time", "status", "total_records").
		Where("start_time >= ? AND start_time < ?", windowStart, todayStart.AddDate(0, 0, 1)).
		Scan(&rows).Error; err != nil {
		return []DailyStat{}
	}

	byDay := make(map[string]*DailyStat, days)
	for _, r := range rows {
		key := r.StartTime.Local().Format("2006-01-02")
		stat, ok := byDay[key]
		if !ok {
			stat = &DailyStat{Date: key}
			byDay[key] = stat
		}
		stat.SyncCount++
		stat.Records += int(r.TotalRecords)
		if r.Status == "failed" || r.Status == "failed_abnormal_exit" {
			stat.FailedCount++
		}
	}

	out := make([]DailyStat, 0, days)
	for i := days - 1; i >= 0; i-- {
		key := todayStart.AddDate(0, 0, -i).Format("2006-01-02")
		if stat, ok := byDay[key]; ok {
			out = append(out, *stat)
		} else {
			out = append(out, DailyStat{Date: key})
		}
	}
	return out
}

// TopForm holds a form's failure statistics.
type TopForm struct {
	FormName     string `json:"form_name"`
	FailureCount int    `json:"failure_count"`
	LastError    string `json:"last_error"`
}

// HealthStatus holds system health information.
type HealthStatus struct {
	KingdeeAPI struct {
		Status     string `json:"status"`
		ResponseMs int    `json:"response_ms"`
		TodayCalls int    `json:"today_calls"`
	} `json:"kingdee_api"`
	Database struct {
		Status            string `json:"status"`
		ResponseMs        int    `json:"response_ms"`
		ConnCount         int    `json:"conn_count"`
		OpenConnections   int    `json:"open_connections"`
		InUse             int    `json:"in_use"`
		Idle              int    `json:"idle"`
		MaxOpenConns      int    `json:"max_open_conns"`
		WaitCount         int64  `json:"wait_count"`
		WaitDurationMs    int64  `json:"wait_duration_ms"`
		MaxIdleClosed     int64  `json:"max_idle_closed"`
		MaxIdleTimeClosed int64  `json:"max_idle_time_closed"`
		// 最近一次定期探活结果（原因：探活状态无需等告警即可在 overview 观察）
		ProbeHealthy *bool  `json:"probe_healthy,omitempty"`
		ProbeAt      string `json:"probe_at,omitempty"`
	} `json:"database"`
	Scheduler struct {
		Status   string `json:"status"`
		Uptime   string `json:"uptime"`
		NextExec string `json:"next_exec"`
	} `json:"scheduler"`
	LogService struct {
		Status     string `json:"status"`
		WriteSpeed string `json:"write_speed"`
		LogSize    string `json:"log_size"`
	} `json:"log_service"`
}

// RecentRun holds a recent sync run summary.
type RecentRun struct {
	RunID       string  `json:"run_id"`
	FinishTime  string  `json:"finish_time,omitempty"`
	StartTime   string  `json:"start_time"`
	TaskName    string  `json:"task_name"`
	FormName    string  `json:"form_name"`
	FormCount   int     `json:"form_count"`
	Status      string  `json:"status"`
	RecordCount int     `json:"record_count"`
	DurationSec float64 `json:"duration_seconds"`
}

// RiskItem holds a risk alert.
type RiskItem struct {
	Title        string `json:"title"`
	Desc         string `json:"desc"`
	Time         string `json:"time"`
	Severity     string `json:"severity"` // "high", "medium", "low"
	FailureCount int64  `json:"failure_count"`
}

func GetTodayStats() TodayStats {
	db := gormdb.DB
	if db == nil {
		return TodayStats{}
	}

	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	yesterdayStart := todayStart.AddDate(0, 0, -1)
	yesterdayEnd := todayStart

	var stats TodayStats

	// Today stats from go_sync_runs
	var todayCount int64
	db.Model(&gormdb.SyncRun{}).Where("start_time >= ?", todayStart).Count(&todayCount)
	stats.SyncCount = int(todayCount)

	var todaySuccess int64
	db.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND status = 'success'", todayStart).Count(&todaySuccess)

	if todayCount > 0 {
		stats.SuccessRate = float64(todaySuccess) / float64(todayCount) * 100
	}

	var todayFail int64
	db.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND status IN ('failed', 'failed_abnormal_exit')", todayStart).Count(&todayFail)
	stats.FailCount = int(todayFail)

	var avgDur *float64
	db.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND duration_seconds > 0", todayStart).
		Select("AVG(duration_seconds)").Scan(&avgDur)
	if avgDur != nil {
		stats.AvgDuration = *avgDur
	}

	var lastRun gormdb.SyncRun
	result := db.Where("start_time >= ?", todayStart).Order("start_time DESC").First(&lastRun)
	if result.Error == nil && !lastRun.StartTime.IsZero() {
		stats.LastSyncTime = lastRun.StartTime.Format("15:04:05")
	}

	// Yesterday stats
	var yesterdayCount int64
	db.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND start_time < ?", yesterdayStart, yesterdayEnd).Count(&yesterdayCount)
	stats.YesterdaySyncCount = int(yesterdayCount)

	var yesterdaySuccess int64
	db.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND start_time < ? AND status = 'success'", yesterdayStart, yesterdayEnd).Count(&yesterdaySuccess)

	if yesterdayCount > 0 {
		stats.YesterdayRate = float64(yesterdaySuccess) / float64(yesterdayCount) * 100
	}

	// Pending count (running or stuck)
	var pendingCount int64
	db.Model(&gormdb.SyncRun{}).Where("status = 'running'").Count(&pendingCount)
	stats.PendingCount = int(pendingCount)

	return stats
}

func GetTrend7d() []TrendDay {
	gdb := gormdb.DB
	if gdb == nil {
		return []TrendDay{}
	}

	var days []TrendDay
	now := time.Now()

	for i := 6; i >= 0; i-- {
		day := now.AddDate(0, 0, -i)
		dayStart := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, day.Location())
		dayEnd := dayStart.AddDate(0, 0, 1)

		trend := TrendDay{
			Date: day.Format("2006-01-02"),
		}

		var count int64
		gdb.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND start_time < ?", dayStart, dayEnd).Count(&count)
		trend.SyncCount = int(count)

		var totalRecords int64
		gdb.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND start_time < ?", dayStart, dayEnd).
			Select("COALESCE(SUM(total_records), 0)").Scan(&totalRecords)
		trend.Records = int(totalRecords)

		var successCount int64
		gdb.Model(&gormdb.SyncRun{}).Where("start_time >= ? AND start_time < ? AND status = 'success'", dayStart, dayEnd).Count(&successCount)

		if trend.SyncCount > 0 {
			trend.SuccessRate = float64(successCount) / float64(trend.SyncCount) * 100
		}

		days = append(days, trend)
	}

	return days
}

func GetTopForms7d(limit int) []TopForm {
	gdb := gormdb.DB
	if gdb == nil {
		return []TopForm{}
	}

	if limit <= 0 || limit > 20 {
		limit = 5
	}

	now := time.Now()
	weekAgo := now.AddDate(0, 0, -7)

	type Row struct {
		FormName     string `gorm:"column:form_name"`
		FailureCount int64  `gorm:"column:failure_count"`
		LastError    string `gorm:"column:last_error"`
	}

	var rows []Row
	gdb.Table("go_sync_errors").
		Where("created_at >= ?", weekAgo.Format("2006-01-02 15:04:05")).
		Where("level IN ?", []string{"ERROR", "WARNING"}).
		Select("form_name, COUNT(*) as failure_count, MAX(message) as last_error").
		Group("form_name").
		Order("failure_count DESC").
		Limit(limit).
		Scan(&rows)

	var result []TopForm
	for _, r := range rows {
		result = append(result, TopForm{
			FormName:     r.FormName,
			FailureCount: int(r.FailureCount),
			LastError:    truncateString(r.LastError, 100),
		})
	}

	return result
}

func GetHealthStatus() HealthStatus {
	// Return cached result if still valid
	healthMu.RLock()
	if time.Since(healthCacheTime) < healthTTL {
		cached := healthCache
		healthMu.RUnlock()
		return cached
	}
	healthMu.RUnlock()

	healthMu.Lock()
	defer healthMu.Unlock()

	// Double-check after acquiring write lock
	if time.Since(healthCacheTime) < healthTTL {
		return healthCache
	}

	var health HealthStatus

	// Kingdee API health with timeout
	done := make(chan struct{})
	var ok bool
	var duration int64
	go func() {
		start := time.Now()
		client := kind.SharedClient()
		ok = client.TestConnection()
		duration = time.Since(start).Milliseconds()
		close(done)
	}()

	select {
	case <-done:
		// completed
	case <-time.After(5 * time.Second):
		// timeout
		ok = false
		duration = 5000
	}

	health.KingdeeAPI.Status = map[bool]string{true: "ok", false: "error"}[ok]
	health.KingdeeAPI.ResponseMs = int(duration)
	health.KingdeeAPI.TodayCalls = 0 // Would need to track from logs

	// Database health
	if db.DB != nil {
		start := time.Now()
		err := db.DB.Ping()
		duration := time.Since(start).Milliseconds()

		health.Database.Status = map[bool]string{true: "ok", false: "error"}[err == nil]
		health.Database.ResponseMs = int(duration)

		// State SQLite probe: real read so a deleted or corrupt state file cannot
		// stay green behind the business-DB Ping.
		// （原因：09-05 状态文件被删除后 dashboard 仍报 ok，全零监控无人感知）
		probeStart := time.Now()
		if err := gormdb.ProbeStateDB(); err != nil {
			health.Database.Status = "error"
			health.Database.ResponseMs = int(time.Since(probeStart).Milliseconds())
		}

		stats := db.DB.Stats()
		health.Database.ConnCount = int(stats.InUse)
		health.Database.OpenConnections = int(stats.OpenConnections)
		health.Database.InUse = int(stats.InUse)
		health.Database.Idle = int(stats.Idle)
		health.Database.MaxOpenConns = int(stats.MaxOpenConnections)
		health.Database.WaitCount = stats.WaitCount
		health.Database.WaitDurationMs = stats.WaitDuration.Milliseconds()
		health.Database.MaxIdleClosed = stats.MaxIdleClosed
		health.Database.MaxIdleTimeClosed = stats.MaxIdleTimeClosed
	} else {
		health.Database.Status = "error"
	}

	// 定期探活最近状态（monitor.DBProbe 写入，未启动探活时保持缺省不展示）
	if healthy, at, ok := monitor.LastState(); ok {
		health.Database.ProbeHealthy = &healthy
		health.Database.ProbeAt = at.Format("2006-01-02 15:04:05")
	}

	// Scheduler health
	health.Scheduler.Status = "ok"
	health.Scheduler.Uptime = "运行中"
	health.Scheduler.NextExec = "已配置"

	// Log service health
	health.LogService.Status = "ok"
	health.LogService.WriteSpeed = "正常"
	health.LogService.LogSize = "正常"

	// Cache result
	healthCache = health
	healthCacheTime = time.Now()

	return health
}

func GetRecentRuns(limit int) []RecentRun {
	gdb := gormdb.DB
	if gdb == nil {
		return []RecentRun{}
	}

	if limit <= 0 || limit > 50 {
		limit = 10
	}

	// 使用 GORM ORM 查询，保证跨数据库兼容（内部状态库为 SQLite）。
	// 原先的 SQL Server 专用写法（SELECT TOP / CONVERT / ISNULL）在 SQLite 下会直接报错，
	// 导致返回 nil 切片、接口序列化为 data:null。（原因：修复最近同步为空的问题）
	var runs []gormdb.SyncRun
	gdb.Order("start_time DESC").Limit(limit).Find(&runs)

	// 用 make 初始化为空切片而非 nil，确保无数据时接口返回 [] 而不是 null。
	result := make([]RecentRun, 0, len(runs))
	for _, r := range runs {
		// Get form names
		var formNames []string
		gdb.Model(&gormdb.SyncRunForm{}).Where("run_id = ?", r.RunID).
			Pluck("form_name", &formNames)

		var displayForms string
		if len(formNames) == 0 {
			displayForms = "全部"
		} else if len(formNames) <= 3 {
			displayForms = joinStrings(formNames, "、")
		} else {
			displayForms = formNames[0] + "等" + fmt.Sprintf("%d个表单", len(formNames))
		}

		// Convert task name to Chinese
		taskName := map[string]string{
			"api":                 "手动同步",
			"manual_sync":         "手动同步",
			"default_incremental": "定时增量同步",
			"weekly_full":         "每周全量同步",
		}[r.TaskName]
		if taskName == "" {
			taskName = r.TaskName
		}

		// Format start_time to "MM-DD HH:MM"
		startTimeStr := ""
		if !r.StartTime.IsZero() {
			startTimeStr = r.StartTime.Format("01-02 15:04")
		}

		// 结束时间取运行库口径（与 GET /api/v1/runs 的 finished_at 同格式）；
		// 运行中的 run 无 end_time，留空由前端显示为进行中
		finishTimeStr := ""
		if r.EndTime != nil && !r.EndTime.IsZero() {
			finishTimeStr = r.EndTime.Local().Format("2006-01-02 15:04:05")
		}

		result = append(result, RecentRun{
			RunID:       r.RunID,
			FinishTime:  finishTimeStr,
			StartTime:   startTimeStr,
			TaskName:    taskName,
			FormName:    displayForms,
			FormCount:   r.FormCount,
			Status:      r.Status,
			RecordCount: int(r.TotalRecords),
			DurationSec: r.DurationSeconds,
		})
	}

	return result
}

// GetActiveRun 返回最近一个 running 状态的运行摘要；无进行中任务时返回 nil。
// DurationSec 按「现在 − 开始时间」实时计算（原因：库中 duration_seconds 要到
// run 收尾才写入，进行中恒为 0；此前 overview 从未填充 active_run，导致全局
// 同步指示器与概览 hero 的「正在同步」态永不出现，2026-12 审阅后补齐全链路面）
func GetActiveRun() *RecentRun {
	gdb := gormdb.DB
	if gdb == nil {
		return nil
	}
	var r gormdb.SyncRun
	if err := gdb.Where("status = ?", "running").Order("start_time DESC").First(&r).Error; err != nil {
		return nil
	}
	elapsed := time.Since(r.StartTime).Seconds()
	if elapsed < 0 {
		elapsed = 0
	}
	return &RecentRun{
		RunID:       r.RunID,
		StartTime:   r.StartTime.Local().Format("01-02 15:04"),
		TaskName:    r.SyncType,
		Status:      r.Status,
		FormCount:   r.FormCount,
		RecordCount: int(r.TotalRecords),
		DurationSec: elapsed,
	}
}

func GetRiskItems(limit int) []RiskItem {
	gdb := gormdb.DB
	if gdb == nil {
		return []RiskItem{}
	}

	if limit <= 0 || limit > 10 {
		limit = 3
	}

	var risks []RiskItem

	// Get forms with most errors in last 7 days
	now := time.Now()
	weekAgo := now.AddDate(0, 0, -7)

	type FailRow struct {
		FormName     string `gorm:"column:form_name"`
		FailureCount int64  `gorm:"column:failure_count"`
		LastError    string `gorm:"column:last_error"`
		LastTime     string `gorm:"column:last_time"`
	}

	// Use strftime to force SQLite to return a plain string for created_at.
	// （原因：SQLite 中 created_at 存储格式含纳秒和时区，GORM Scan 到 time.Time 会报
	// "unsupported Scan, storing driver.Value type string into type *time.Time"）
	var failRows []FailRow
	gdb.Table("go_sync_errors").
		Where("created_at >= ?", weekAgo.Format("2006-01-02 15:04:05")).
		// 只统计真实异常，否则 INFO 级流程日志（拉取进度/写入完成等）会被计入失败数
		// （原因：go_sync_errors 混存三个级别，不过滤会让风险面板长期误报）
		Where("level IN ?", []string{"ERROR", "WARNING"}).
		Select("form_name, COUNT(*) as failure_count, MAX(message) as last_error, " +
			"strftime('%Y-%m-%d %H:%M:%S', MAX(created_at)) as last_time").
		Group("form_name").
		Order("failure_count DESC").
		Limit(limit).
		Scan(&failRows)

	for _, r := range failRows {
		timeStr := ""
		if t, err := time.Parse("2006-01-02 15:04:05", r.LastTime); err == nil {
			timeStr = t.Format("01-02 15:04")
		} else if t, err := time.Parse("2006-01-02T15:04:05", r.LastTime); err == nil {
			timeStr = t.Format("01-02 15:04")
		} else {
			timeStr = r.LastTime
		}
		risks = append(risks, RiskItem{
			Title:        r.FormName,
			Desc:         "近期失败次数较多，请检查该表单同步日志",
			Time:         timeStr,
			Severity:     "high",
			FailureCount: r.FailureCount,
		})
	}

	// Add recent failed runs
	if len(risks) < limit {
		var recentRuns []gormdb.SyncRun
		gdb.Where("status IN ?", []string{string(contract.StatusFailed), string(contract.StatusFailedAbnormalExit)}).
			Order("start_time DESC").
			Limit(limit - len(risks)).
			Find(&recentRuns)

		for _, r := range recentRuns {
			risks = append(risks, RiskItem{
				Title:    r.TaskName,
				Desc:     truncateString(r.ErrorMessage, 80),
				Time:     r.StartTime.Format("01-02 15:04"),
				Severity: "medium",
			})
		}
	}

	return risks
}

func formatTime(t string) string {
	if t == "" {
		return "--"
	}
	if parsed, err := time.Parse("2006-01-02T15:04:05", t); err == nil {
		return parsed.Format("15:04")
	}
	if parsed, err := time.Parse("2006-01-02 15:04:05", t); err == nil {
		return parsed.Format("15:04")
	}
	if len(t) >= 5 {
		return t[len(t)-5:]
	}
	return t
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "..."
}

func joinStrings(slice []string, sep string) string {
	return strings.Join(slice, sep)
}

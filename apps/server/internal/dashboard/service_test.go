package dashboard

import (
	"fmt"
	"testing"
	"time"

	"github.com/kingdee-sync/go/internal/gormdb"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func setupDashboardTest(t *testing.T) *gorm.DB {
	t.Helper()
	oldDB := gormdb.DB
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:dashboard-test-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	require.NoError(t, err)
	gormdb.DB = db
	t.Cleanup(func() { gormdb.DB = oldDB })
	require.NoError(t, db.AutoMigrate(&gormdb.SyncRun{}, &gormdb.SyncRunForm{}, &gormdb.SyncError{}))
	return db
}

func TestGetActiveRunEmpty(t *testing.T) {
	setupDashboardTest(t)
	require.Nil(t, GetActiveRun())
}

func TestGetActiveRunReturnsLatestRunningWithElapsed(t *testing.T) {
	db := setupDashboardTest(t)
	now := time.Now()
	end := now.Add(-time.Hour)
	// 一条已完成 + 两条 running：必须取 running 中 start_time 最新的一条
	runs := []gormdb.SyncRun{
		{RunID: "done-1", SyncType: "full", Status: "success", StartTime: now.Add(-3 * time.Hour), EndTime: &end, LastHeartbeat: end, TotalRecords: 100},
		{RunID: "run-old", SyncType: "incremental", Status: "running", StartTime: now.Add(-30 * time.Minute), LastHeartbeat: now, TotalRecords: 5},
		{RunID: "run-new", SyncType: "incremental", Status: "running", StartTime: now.Add(-90 * time.Second), LastHeartbeat: now, FormCount: 21, TotalRecords: 7},
	}
	for i := range runs {
		require.NoError(t, db.Create(&runs[i]).Error)
	}

	active := GetActiveRun()
	require.NotNil(t, active)
	require.Equal(t, "run-new", active.RunID)
	require.Equal(t, "running", active.Status)
	require.Equal(t, 21, active.FormCount)
	// duration_seconds 实时计算（约 90 秒），不得是收尾才写入的库字段 0
	require.GreaterOrEqual(t, active.DurationSec, 89.0)
	require.Less(t, active.DurationSec, 180.0)
}

func TestGetRecentRunsCarriesRunIDAndFinishTime(t *testing.T) {
	db := setupDashboardTest(t)
	end := time.Now().Add(-10 * time.Minute)
	require.NoError(t, db.Create(&gormdb.SyncRun{
		RunID: "fin-1", SyncType: "full", Status: "success",
		StartTime: end.Add(-time.Minute), EndTime: &end, LastHeartbeat: end,
		TotalRecords: 42, FormCount: 1,
	}).Error)

	recent := GetRecentRuns(5)
	require.Len(t, recent, 1)
	require.Equal(t, "fin-1", recent[0].RunID)
	require.NotEmpty(t, recent[0].FinishTime)
	require.Equal(t, end.Local().Format("2006-01-02 15:04:05"), recent[0].FinishTime)
}

func TestGetDailyStatsZeroFillsAndAggregates(t *testing.T) {
	db := setupDashboardTest(t)
	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	yesterday := todayStart.AddDate(0, 0, -1)
	outside := todayStart.AddDate(0, 0, -10)

	runs := []gormdb.SyncRun{
		{RunID: "d-today-ok", SyncType: "incremental", Status: "success", StartTime: todayStart.Add(time.Hour), LastHeartbeat: now, TotalRecords: 10},
		{RunID: "d-today-fail", SyncType: "incremental", Status: "failed", StartTime: todayStart.Add(2 * time.Hour), LastHeartbeat: now, TotalRecords: 5},
		// failed_abnormal_exit 与 failed 同口径计入（与 TodayStats.FailCount 对齐）
		{RunID: "d-today-abnormal", SyncType: "full", Status: "failed_abnormal_exit", StartTime: todayStart.Add(3 * time.Hour), LastHeartbeat: now, TotalRecords: 3},
		{RunID: "d-yest", SyncType: "full", Status: "success", StartTime: yesterday.Add(time.Hour), LastHeartbeat: yesterday, TotalRecords: 40},
		// 窗口外（-10 天 < 7 天窗口）不得混入
		{RunID: "d-outside", SyncType: "full", Status: "success", StartTime: outside.Add(time.Hour), LastHeartbeat: outside, TotalRecords: 999},
	}
	for i := range runs {
		require.NoError(t, db.Create(&runs[i]).Error)
	}

	stats := GetDailyStats(7)
	require.Len(t, stats, 7)
	// 旧→新排序：末位必须是今天（前端热图左旧右新直接渲染）
	require.Equal(t, now.Local().Format("2006-01-02"), stats[6].Date)
	require.Equal(t, 3, stats[6].SyncCount)
	require.Equal(t, 2, stats[6].FailedCount)
	require.Equal(t, 18, stats[6].Records)
	require.Equal(t, yesterday.Local().Format("2006-01-02"), stats[5].Date)
	require.Equal(t, 1, stats[5].SyncCount)
	require.Equal(t, 0, stats[5].FailedCount)
	// 无运行的日期补零而非缺位
	require.Equal(t, 0, stats[0].SyncCount)
	require.Equal(t, 0, stats[0].Records)
}

func TestGetDailyStatsClampsDays(t *testing.T) {
	setupDashboardTest(t)
	require.Len(t, GetDailyStats(1), 7)
	require.Len(t, GetDailyStats(0), 7)
	require.Len(t, GetDailyStats(500), 90)
}

func TestGetDailyStatsExcludesSoftDeletedRuns(t *testing.T) {
	db := setupDashboardTest(t)
	now := time.Now()
	require.NoError(t, db.Create(&gormdb.SyncRun{
		RunID: "soft-1", SyncType: "full", Status: "failed",
		StartTime: now, LastHeartbeat: now, TotalRecords: 50,
	}).Error)
	require.NoError(t, db.Delete(&gormdb.SyncRun{}, "run_id = ?", "soft-1").Error)

	stats := GetDailyStats(7)
	require.Equal(t, 0, stats[6].SyncCount)
	require.Equal(t, 0, stats[6].FailedCount)
}

func TestGetDailyStatsNilDB(t *testing.T) {
	oldDB := gormdb.DB
	gormdb.DB = nil
	t.Cleanup(func() { gormdb.DB = oldDB })
	require.Empty(t, GetDailyStats(30))
}

func TestGetRiskItemsCountsOnlyRealErrors(t *testing.T) {
	db := setupDashboardTest(t)
	now := time.Now()
	// 即时库存混入大量 INFO 流程日志 + 2 条真实 ERROR；科目余额表 1 条 WARNING；物料仅 INFO
	errs := []gormdb.SyncError{
		{RunID: "r1", FormName: "即时库存", Level: "INFO", Message: "拉取进度: 60000 条", CreatedAt: now},
		{RunID: "r1", FormName: "即时库存", Level: "INFO", Message: "写入完成: 63607 条", CreatedAt: now},
		{RunID: "r1", FormName: "即时库存", Level: "ERROR", Message: "写入超时", CreatedAt: now},
		{RunID: "r1", FormName: "即时库存", Level: "ERROR", Message: "写入超时", CreatedAt: now},
		{RunID: "r2", FormName: "科目余额表", Level: "WARNING", Message: "字段截断", CreatedAt: now},
		{RunID: "r2", FormName: "物料", Level: "INFO", Message: "查询到 0 条数据", CreatedAt: now},
	}
	for i := range errs {
		require.NoError(t, db.Create(&errs[i]).Error)
	}

	risks := GetRiskItems(3)
	byForm := map[string]int64{}
	for _, r := range risks {
		byForm[r.Title] = r.FailureCount
	}
	// INFO 级流程日志不得计入失败数（原因：风险面板只应反映真实异常）
	require.Equal(t, int64(2), byForm["即时库存"])
	require.Equal(t, int64(1), byForm["科目余额表"])
	require.NotContains(t, byForm, "物料")
}

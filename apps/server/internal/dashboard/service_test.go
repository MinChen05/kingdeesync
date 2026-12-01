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

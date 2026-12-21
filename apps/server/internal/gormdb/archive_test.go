package gormdb

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestArchiveOldDataCascadesAndSweeps(t *testing.T) {
	db := setupStateTestDB(t)
	now := time.Now()
	cutoff := now.AddDate(0, 0, -90)

	seed := func(runID string, start time.Time) {
		require.NoError(t, db.Create(&SyncRun{
			RunID: runID, SyncType: "incremental", Status: "success",
			StartTime: start, LastHeartbeat: start, TotalRecords: 10,
		}).Error)
		require.NoError(t, db.Create(&SyncRunForm{
			RunID: runID, FormName: "表单_" + runID, Status: "success", TotalRecords: 10,
		}).Error)
		require.NoError(t, db.Create(&SyncError{
			RunID: runID, FormName: "表单_" + runID, Level: "error", Message: "boom",
		}).Error)
		require.NoError(t, db.Create(&ScheduleRun{
			JobID: 1, RunID: runID, Status: "success", StartTime: start,
		}).Error)
		require.NoError(t, db.Create(&Checkpoint{
			FormName: "大表_" + runID, RunID: runID, LastPosition: 5,
		}).Error)
		require.NoError(t, db.Create(&SnapshotMeta{
			SnapshotID: "snap_" + runID, RunID: runID, FormName: "表单_" + runID,
			TargetTable: "t_" + runID, Status: "validated",
		}).Error)
	}
	seed("old-1", now.AddDate(0, 0, -200))
	seed("old-2", now.AddDate(0, 0, -95))
	seed("keep-1", now.AddDate(0, 0, -10))

	// 软删行：近期 run 被软删（deleted_at 非空），归档应无条件物理回收
	require.NoError(t, db.Create(&SyncRun{
		RunID: "soft-1", SyncType: "full", Status: "success",
		StartTime: now.AddDate(0, 0, -5), LastHeartbeat: now,
	}).Error)
	require.NoError(t, db.Delete(&SyncRun{}, "run_id = ?", "soft-1").Error)
	require.NoError(t, db.Create(&SyncRunForm{
		RunID: "soft-1", FormName: "软删表单", Status: "success",
	}).Error)
	require.NoError(t, db.Delete(&SyncRunForm{}, "form_name = ?", "软删表单").Error)

	// 历史归档泄漏的孤儿行 + 系统级空 run_id 事件（不得被误删）
	require.NoError(t, db.Create(&SyncRunForm{
		RunID: "ghost", FormName: "孤儿表单", Status: "success",
	}).Error)
	require.NoError(t, db.Create(&SyncError{
		RunID: "", FormName: "", Level: "info", Message: "系统级事件",
	}).Error)

	stats, err := ArchiveOldData(cutoff)
	require.NoError(t, err)

	// 物理存在性核验（Unscoped 穿透软删视角）
	var n int64
	require.NoError(t, db.Unscoped().Model(&SyncRun{}).Where("run_id IN ?", []string{"old-1", "old-2"}).Count(&n).Error)
	require.Zero(t, n, "过期 run 本体必须物理消失")
	require.NoError(t, db.Unscoped().Model(&SyncRun{}).Where("run_id = ?", "soft-1").Count(&n).Error)
	require.Zero(t, n, "软删 run 必须被回收")
	require.NoError(t, db.Unscoped().Model(&SyncRunForm{}).Where("run_id = ?", "soft-1").Count(&n).Error)
	require.Zero(t, n, "软删表单必须被回收")
	require.NoError(t, db.Unscoped().Model(&SyncRunForm{}).Where("run_id = ?", "ghost").Count(&n).Error)
	require.Zero(t, n, "孤儿表单必须被清扫")

	// 保留期内的 run 及其全部子表原样存活
	for _, table := range []any{&SyncRun{}, &SyncRunForm{}, &SyncError{}, &ScheduleRun{}, &SnapshotMeta{}} {
		require.NoError(t, db.Model(table).Where("run_id = ?", "keep-1").Count(&n).Error)
		require.Equal(t, int64(1), n, "%T 中 keep-1 应保留", table)
	}
	require.NoError(t, db.Unscoped().Model(&Checkpoint{}).Where("run_id = ?", "keep-1").Count(&n).Error)
	require.Equal(t, int64(1), n)

	// 系统级空 run_id 事件不参与孤儿清扫
	require.NoError(t, db.Model(&SyncError{}).Where("run_id = ? AND message = ?", "", "系统级事件").Count(&n).Error)
	require.Equal(t, int64(1), n)

	require.EqualValues(t, 3, stats.RunsDeleted)  // old-1 old-2 本体 + soft-1 回收
	require.EqualValues(t, 3, stats.FormsDeleted) // old 两张级联 + 软删一张回收
	require.EqualValues(t, 2, stats.ErrorsDeleted)
	require.EqualValues(t, 2, stats.ScheduleRunsDeleted)
	require.EqualValues(t, 2, stats.SnapshotMetaDeleted)
	require.EqualValues(t, 2, stats.CheckpointsDeleted)
	require.EqualValues(t, 1, stats.OrphansDeleted)

	// VACUUM 冒烟：SQLite 内存库可执行且不影响数据
	require.NoError(t, Vacuum())
	require.NoError(t, db.Model(&SyncRun{}).Count(&n).Error)
	require.Equal(t, int64(1), n)
}

func TestSaveRecoveryNoticeCreatedFlag(t *testing.T) {
	setupStateTestDB(t)

	created, err := SaveRecoveryNotice("run-a", "大表X", "no valid checkpoint; manual recovery required")
	require.NoError(t, err)
	require.True(t, created, "首次入库应返回 created=true")

	created, err = SaveRecoveryNotice("run-a", "大表X", "no valid checkpoint; manual recovery required")
	require.NoError(t, err)
	require.False(t, created, "重复通报应返回 created=false")

	// 不同 reason 视为新通报
	created, err = SaveRecoveryNotice("run-a", "大表X", "checkpoint position is not positive")
	require.NoError(t, err)
	require.True(t, created)

	notices, err := ListRecoveryNotices("run-a")
	require.NoError(t, err)
	require.Len(t, notices, 2)
}

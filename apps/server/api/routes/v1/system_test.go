package v1

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kingdee-sync/go/internal/gormdb"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func setupSystemTest(t *testing.T) (*gin.Engine, *gorm.DB) {
	t.Helper()
	oldDB := gormdb.DB
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:v1-system-test-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	require.NoError(t, err)
	gormdb.DB = db
	t.Cleanup(func() { gormdb.DB = oldDB })
	require.NoError(t, gormdb.AutoMigrate())

	r := gin.New()
	InitRoutes(r, nil)
	return r, db
}

func TestArchiveSystemRejectsOutOfRangeRetention(t *testing.T) {
	r, _ := setupSystemTest(t)
	for _, days := range []int{0, 6, 3651} {
		rec := performReq(r, http.MethodPost, "/api/v1/system/archive", fmt.Sprintf(`{"days_to_keep":%d}`, days))
		require.Equal(t, http.StatusBadRequest, rec.Code, "days_to_keep=%d 应被拒绝", days)
	}
	rec := performReq(r, http.MethodPost, "/api/v1/system/archive", `not-json`)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

func TestArchiveSystemCascadeResponse(t *testing.T) {
	r, db := setupSystemTest(t)
	now := time.Now()

	seed := func(runID string, start time.Time) {
		require.NoError(t, db.Create(&gormdb.SyncRun{
			RunID: runID, SyncType: "incremental", Status: "success",
			StartTime: start, LastHeartbeat: start,
		}).Error)
		require.NoError(t, db.Create(&gormdb.SyncRunForm{
			RunID: runID, FormName: "表单_" + runID, Status: "success",
		}).Error)
		require.NoError(t, db.Create(&gormdb.SyncError{
			RunID: runID, FormName: "表单_" + runID, Level: "error", Message: "boom",
		}).Error)
	}
	seed("old-1", now.AddDate(0, 0, -400))
	seed("keep-1", now.AddDate(0, 0, -5))

	rec := performReq(r, http.MethodPost, "/api/v1/system/archive", `{"days_to_keep":90}`)
	require.Equal(t, http.StatusOK, rec.Code)

	var resp struct {
		Data struct {
			RunsDeleted         int64 `json:"runs_deleted"`
			FormsDeleted        int64 `json:"forms_deleted"`
			ErrorsDeleted       int64 `json:"errors_deleted"`
			ScheduleRunsDeleted int64 `json:"schedule_runs_deleted"`
			SnapshotMetaDeleted int64 `json:"snapshot_meta_deleted"`
			CheckpointsDeleted  int64 `json:"checkpoints_deleted"`
			OrphansDeleted      int64 `json:"orphans_deleted"`
			TotalDeleted        int64 `json:"total_deleted"`
			Vacuumed            bool  `json:"vacuumed"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.EqualValues(t, 1, resp.Data.RunsDeleted)
	require.EqualValues(t, 1, resp.Data.FormsDeleted)
	require.EqualValues(t, 1, resp.Data.ErrorsDeleted)
	require.EqualValues(t, 3, resp.Data.TotalDeleted)
	require.True(t, resp.Data.Vacuumed, "确有删除时应完成 VACUUM")

	// 保留期内数据完好
	var n int64
	require.NoError(t, db.Model(&gormdb.SyncRun{}).Where("run_id = ?", "keep-1").Count(&n).Error)
	require.Equal(t, int64(1), n)

	// 无删除的二轮调用：vacuumed=false（无删减不收缩）
	rec = performReq(r, http.MethodPost, "/api/v1/system/archive", `{"days_to_keep":90}`)
	require.Equal(t, http.StatusOK, rec.Code)
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Zero(t, resp.Data.TotalDeleted)
	require.False(t, resp.Data.Vacuumed)
}

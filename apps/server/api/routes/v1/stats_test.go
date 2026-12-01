package v1

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/kingdee-sync/go/internal/gormdb"
	"github.com/stretchr/testify/require"
)

func TestDailyStatsReturnsEnvelopeWithDefaultWindow(t *testing.T) {
	r, _ := setupV1Test(t)

	rec := performReq(r, http.MethodGet, "/api/v1/stats/daily", "")
	require.Equal(t, http.StatusOK, rec.Code)

	var result struct {
		Data []DailyStat `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
	// 空库也必须补满 30 天（原因：前端热图按固定网格渲染，缺位即错位）
	require.Len(t, result.Data, 30)
	require.Equal(t, time.Now().Local().Format("2006-01-02"), result.Data[29].Date)
	require.Equal(t, 0, result.Data[29].SyncCount)
}

func TestDailyStatsAggregatesSeededRuns(t *testing.T) {
	r, db := setupV1Test(t)
	now := time.Now()
	require.NoError(t, db.Create(&gormdb.SyncRun{
		RunID: "s-ok", SyncType: "incremental", Status: "success",
		StartTime: now, LastHeartbeat: now, TotalRecords: 8,
	}).Error)
	require.NoError(t, db.Create(&gormdb.SyncRun{
		RunID: "s-fail", SyncType: "incremental", Status: "failed_abnormal_exit",
		StartTime: now, LastHeartbeat: now, TotalRecords: 2,
	}).Error)

	rec := performReq(r, http.MethodGet, "/api/v1/stats/daily?days=7", "")
	require.Equal(t, http.StatusOK, rec.Code)

	var result struct {
		Data []DailyStat `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
	require.Len(t, result.Data, 7)
	last := result.Data[6]
	require.Equal(t, 2, last.SyncCount)
	require.Equal(t, 1, last.FailedCount)
	require.Equal(t, 10, last.Records)
}

func TestDailyStatsClampsDaysToBounds(t *testing.T) {
	r, _ := setupV1Test(t)

	cases := map[string]int{"days=1": 7, "days=0": 7, "days=-5": 7, "days=999": 90}
	for query, want := range cases {
		rec := performReq(r, http.MethodGet, "/api/v1/stats/daily?"+query, "")
		require.Equal(t, http.StatusOK, rec.Code, query)
		var result struct {
			Data []DailyStat `json:"data"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result), query)
		require.Len(t, result.Data, want, query)
	}
}

func TestDailyStatsRejectsNonNumericDays(t *testing.T) {
	r, _ := setupV1Test(t)

	rec := performReq(r, http.MethodGet, "/api/v1/stats/daily?days=abc", "")
	require.Equal(t, http.StatusBadRequest, rec.Code)
	require.Contains(t, rec.Body.String(), "days must be an integer")
}

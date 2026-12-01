package v1

import (
	"testing"

	"github.com/kingdee-sync/go/internal/dashboard"
	"github.com/stretchr/testify/require"
)

// toV1RunsFromRecent 此前丢失 run_id/finished_at，前端列表无法跳转详情
// （原因：2026-12 审阅发现，回归测试锁定映射完整性）
func TestToV1RunsFromRecentMapsRunIDAndFinishTime(t *testing.T) {
	recent := []dashboard.RecentRun{
		{RunID: "abc-123", Status: "success", TaskName: "全量同步", StartTime: "12-01 09:30", FinishTime: "2026-12-01 09:30:24", DurationSec: 24, RecordCount: 65795, FormCount: 1},
	}
	runs := toV1RunsFromRecent(recent)
	require.Len(t, runs, 1)
	require.Equal(t, "abc-123", runs[0].RunID)
	require.Equal(t, "2026-12-01 09:30:24", runs[0].FinishedAt)
	require.Equal(t, "success", runs[0].Status)
}

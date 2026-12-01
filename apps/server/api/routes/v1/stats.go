package v1

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/dashboard"
)

func initStatsRoutes(group *gin.RouterGroup) {
	group.GET("/stats/daily", getDailyStats)
}

const (
	dailyStatsDefaultDays = 30
	dailyStatsMinDays     = 7
	dailyStatsMaxDays     = 90
)

// getDailyStats 按日聚合运行统计（SYNC DECK V3 30 天热图数据源）。
// days 越界钳制到 [7,90] 而非 400（原因：热图宽度自适应时前端可能算出
// 越界值，钳制保持端点幂等好用）；非数字仍属调用方缺陷，返回 400。
func getDailyStats(c *gin.Context) {
	days := dailyStatsDefaultDays
	if raw := c.Query("days"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil {
			WriteProblem(c, http.StatusBadRequest, Problem{
				Code:    contract.CodeInvalidRequest,
				Message: "days must be an integer",
			})
			return
		}
		days = v
	}
	if days < dailyStatsMinDays {
		days = dailyStatsMinDays
	}
	if days > dailyStatsMaxDays {
		days = dailyStatsMaxDays
	}

	stats := dashboard.GetDailyStats(days)
	result := make([]DailyStat, len(stats))
	for i, s := range stats {
		result[i] = DailyStat{
			Date:        s.Date,
			SyncCount:   s.SyncCount,
			FailedCount: s.FailedCount,
			Records:     s.Records,
		}
	}
	WriteData(c, http.StatusOK, result)
}

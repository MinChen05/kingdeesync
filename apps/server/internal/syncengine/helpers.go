package syncengine

import (
	"fmt"
	"strings"
	"time"

	"github.com/kingdee-sync/go/internal/config"
)

func syncTypeLabel(syncType string) string {
	switch syncType {
	case "incremental":
		return "增量"
	case "full":
		return "全量"
	case "reset":
		return "重置"
	default:
		return syncType
	}
}

// parsePKColumns 解析 db.GetPrimaryKey 返回的逗号分隔主键列为 PK 列切片。
// 逐列过 IsSQLIdentifier：pkCols 会被拼进 staging DDL、反连接删除与 MERGE 的
// ON 条件，注入防线以「所有拼接点都过校验」为准，不依赖上游元数据碰巧干净
// （原因：GetPrimaryKey 兜底路径 getPrimaryKeyFromDB 读取库元数据，异常列名可透传）。
// 返回的 invalid 非空时调用方必须放弃依赖 PK 的写/删路径，fail-fast 而非带残缺列继续。
func parsePKColumns(pkStr string) (cols []string, invalid []string) {
	for _, p := range strings.Split(pkStr, ",") {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		if config.IsSQLIdentifier(p) {
			cols = append(cols, p)
		} else {
			invalid = append(invalid, p)
		}
	}
	return cols, invalid
}

// isWriteComplete reports whether a full sync wrote every fetched row. The
// written total is inserted+updated: a MERGE classifies pre-existing rows as
// "updated", so inserted alone under-counts and would wrongly flag a complete
// all-update sync as partial (skipping orphan cleanup).
// （原因：把"总写入=新增+更新"的完整性判定抽成纯函数，便于单测锁定该回归）
func isWriteComplete(fetched, inserted, updated int) bool {
	return inserted+updated >= fetched
}

// aggregateRowsByKey deduplicates rows by primary key, summing numeric columns.
// Used for snapshot forms (即时库存) where the Kingdee API may return multiple
// fragment rows for the same (material, warehouse) combination.
func aggregateRowsByKey(rows []map[string]interface{}, fieldKeys []string, fieldMap map[string]string) []map[string]interface{} {
	if len(rows) <= 1 {
		return rows
	}

	// Determine the aggregate key columns (PK columns from fieldKeys).
	// For 即时库存: FMATERIALID, FSTOCKID
	// The key columns are the first 2 fields that map to PK columns.
	keyCols := []string{"FMATERIALID", "FSTOCKID"}
	// Numeric columns to sum
	sumCols := []string{"FBASEQTY"}

	// Build key -> aggregated row map
	agg := make(map[string]map[string]interface{})
	order := []string{}
	for _, row := range rows {
		keyParts := make([]string, 0, len(keyCols))
		for _, kc := range keyCols {
			val := row[kc]
			if val == nil {
				keyParts = append(keyParts, "<nil>")
			} else {
				keyParts = append(keyParts, fmt.Sprintf("%v", val))
			}
		}
		key := strings.Join(keyParts, "|")
		if _, exists := agg[key]; !exists {
			agg[key] = make(map[string]interface{})
			// Copy all fields from first row
			for k, v := range row {
				agg[key][k] = v
			}
			order = append(order, key)
		} else {
			// Sum numeric columns
			for _, sc := range sumCols {
				existing := toFloat(agg[key][sc])
				newVal := toFloat(row[sc])
				agg[key][sc] = existing + newVal
			}
		}
	}

	result := make([]map[string]interface{}, 0, len(agg))
	for _, key := range order {
		result = append(result, agg[key])
	}
	return result
}

func toFloat(v interface{}) float64 {
	if v == nil {
		return 0
	}
	switch val := v.(type) {
	case float64:
		return val
	case float32:
		return float64(val)
	case int:
		return float64(val)
	case int64:
		return float64(val)
	default:
		return 0
	}
}

func accountBalanceEndPeriod(now time.Time) (int, int) {
	if now.Month() == time.January {
		return now.Year() - 1, 12
	}
	return now.Year(), int(now.Month()) - 1
}

// accountBalanceStartPeriod returns the start year/period for a window of
// `months` calendar months ending at the previous month (aligned with
// accountBalanceEndPeriod). Used to limit incremental syncs of the balance
// sheet to recent months instead of re-fetching the full history.
func accountBalanceStartPeriod(now time.Time, months int) (int, int) {
	if months < 1 {
		months = 1
	}
	endYear, endPeriod := accountBalanceEndPeriod(now)
	t := time.Date(endYear, time.Month(endPeriod), 1, 0, 0, 0, 0, time.Local)
	t = t.AddDate(0, -(months - 1), 0)
	return t.Year(), int(t.Month())
}

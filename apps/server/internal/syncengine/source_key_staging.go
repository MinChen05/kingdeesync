package syncengine

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/jmoiron/sqlx"
	"github.com/kingdee-sync/go/internal/config"
	"github.com/kingdee-sync/go/internal/db"
)

// 源键 staging 设施工具集：游标全量（sourceKeyCollector）、分区日期守卫（partition_date_guard）
// 与快照替换共用的落库原语。
// （原因：原宿主文件 orphan_reconcile.go 的首版孤儿对账实现已被两条活路径取代——
// cursor 域 sourceKeyCollector.ReconcileAndDelete 与 snapshot 域 SnapshotManager.DeleteOrphaned，
// 死实现删除时这些仍被活代码引用的原语按主题迁至本文件，见修复清单 F2/路线 A）

// sqlIdentifier 校验已统一至 config.IsSQLIdentifier（原因：多包共享同一标识符规则）

func lookupCaseInsensitive(row map[string]interface{}, column string) interface{} {
	if value, ok := row[column]; ok {
		return value
	}
	for key, value := range row {
		if strings.EqualFold(key, column) {
			return value
		}
	}
	return nil
}

func canonicalSourceKeys(rows []map[string]interface{}, keyColumns []string) ([]map[string]interface{}, string, int64, error) {
	encoded := make([]string, 0, len(rows))
	canonical := make([]map[string]interface{}, 0, len(rows))
	seen := make(map[string]struct{}, len(rows))
	var duplicates int64
	for index, row := range rows {
		keyRow := make(map[string]interface{}, len(keyColumns))
		values := make([]interface{}, len(keyColumns))
		for i, column := range keyColumns {
			value := lookupCaseInsensitive(row, column)
			if value == nil || strings.TrimSpace(fmt.Sprint(value)) == "" {
				return nil, "", duplicates, fmt.Errorf("source key row %d is missing %s", index, column)
			}
			keyRow[column] = value
			values[i] = value
		}
		data, err := json.Marshal(values)
		if err != nil {
			return nil, "", duplicates, fmt.Errorf("encode source key row %d: %w", index, err)
		}
		identity := string(data)
		if _, exists := seen[identity]; exists {
			duplicates++
			continue
		}
		seen[identity] = struct{}{}
		encoded = append(encoded, identity)
		canonical = append(canonical, keyRow)
	}
	sort.Strings(encoded)
	hash := sha256.Sum256([]byte(strings.Join(encoded, "\n")))
	return canonical, hex.EncodeToString(hash[:]), duplicates, nil
}

func (w *SQLServerWriter) openSQL(ctx context.Context) (*sqlx.DB, string, error) {
	// Reuse the global SQL Server connection (db.DB).
	// （原因：Doris 时代的独立 9030 连接已废弃；SQL Server 目标库就是主连接）
	if db.DB == nil {
		return nil, "", fmt.Errorf("database not initialized")
	}
	databaseName := "kingdee_sync"
	if cfg := config.Get(); cfg != nil && cfg.GetEffectiveDatabase().DBName != "" {
		databaseName = cfg.GetEffectiveDatabase().DBName
	}
	return db.DB, databaseName, nil
}

func createSourceKeyStaging(ctx context.Context, db *sqlx.DB, databaseName, targetTable, stagingTable string, keyColumns []string) error {
	// Load target key column types from INFORMATION_SCHEMA (SQL Server).
	// Use @p1 named parameter — go-mssqldb rejects "?" placeholders.
	// （原因：mssql 驱动只认 @pN，"?" 会语法错误导致 staging 建表失败）
	types := make(map[string]string, len(keyColumns))
	rows, err := db.QueryxContext(ctx, `SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, NUMERIC_PRECISION, NUMERIC_SCALE
		FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = @p1`, targetTable)
	if err != nil {
		return fmt.Errorf("load target key types: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var name, dataType string
		var maxLen sql.NullInt64
		var precision, scale sql.NullInt64
		if err := rows.Scan(&name, &dataType, &maxLen, &precision, &scale); err != nil {
			return err
		}
		types[strings.ToUpper(name)] = mapSourceKeyType(dataType, maxLen, precision, scale)
	}
	definitions := make([]string, len(keyColumns))
	quotedKeys := make([]string, len(keyColumns))
	for i, column := range keyColumns {
		columnType := types[strings.ToUpper(column)]
		if columnType == "" {
			return fmt.Errorf("target table %s lacks storage key column %s", targetTable, column)
		}
		definitions[i] = fmt.Sprintf("[%s] %s NOT NULL", column, columnType)
		quotedKeys[i] = "[" + column + "]"
	}
	_, _ = db.ExecContext(ctx, "IF OBJECT_ID(N'dbo."+stagingTable+"', 'U') IS NOT NULL DROP TABLE dbo."+stagingTable)
	ddl := fmt.Sprintf(
		"CREATE TABLE dbo.%s (%s, SYNC_TIME DATETIME NULL)",
		stagingTable, strings.Join(definitions, ", "),
	)
	if _, err := db.ExecContext(ctx, ddl); err != nil {
		return fmt.Errorf("create source key staging table: %w", err)
	}
	// Clustered index on the key columns speeds up the anti-join below.
	idxSQL := fmt.Sprintf("CREATE CLUSTERED INDEX [IX_%s] ON dbo.%s (%s)",
		stagingTable, stagingTable, strings.Join(quotedKeys, ", "))
	if _, err := db.ExecContext(ctx, idxSQL); err != nil {
		return fmt.Errorf("create source key staging index: %w", err)
	}
	return nil
}

// mapSourceKeyType maps an INFORMATION_SCHEMA column type to a SQL Server DDL type.
func mapSourceKeyType(dataType string, maxLen sql.NullInt64, precision, scale sql.NullInt64) string {
	switch strings.ToLower(dataType) {
	case "nvarchar", "varchar":
		if maxLen.Valid && maxLen.Int64 > 0 && maxLen.Int64 != 2147483647 {
			return strings.ToUpper(dataType) + fmt.Sprintf("(%d)", maxLen.Int64)
		}
		return "NVARCHAR(MAX)"
	case "nchar", "char":
		if maxLen.Valid && maxLen.Int64 > 0 {
			return strings.ToUpper(dataType) + fmt.Sprintf("(%d)", maxLen.Int64)
		}
		return "NVARCHAR(500)"
	case "decimal", "numeric":
		if precision.Valid && scale.Valid {
			return fmt.Sprintf("DECIMAL(%d,%d)", precision.Int64, scale.Int64)
		}
		return "DECIMAL(18,4)"
	default:
		return strings.ToUpper(dataType)
	}
}

// batchInsertSourceKeys inserts canonical key rows into the staging table
// using a plain parameter-free VALUES insert (small key sets).
func batchInsertSourceKeys(ctx context.Context, db *sqlx.DB, stagingTable string,
	rows []map[string]interface{}, keyColumns []string) (int, error) {

	if len(rows) == 0 {
		return 0, nil
	}
	colList := "[" + strings.Join(keyColumns, "], [") + "]"
	const batchSize = 1000
	total := 0
	for start := 0; start < len(rows); start += batchSize {
		end := start + batchSize
		if end > len(rows) {
			end = len(rows)
		}
		batch := rows[start:end]
		var builder strings.Builder
		builder.WriteString("INSERT INTO dbo.")
		builder.WriteString(stagingTable)
		builder.WriteString(" (")
		builder.WriteString(colList)
		builder.WriteString(") VALUES ")
		for i, row := range batch {
			if i > 0 {
				builder.WriteString(",")
			}
			builder.WriteString("(")
			for j, col := range keyColumns {
				if j > 0 {
					builder.WriteString(",")
				}
				value := lookupCaseInsensitive(row, col)
				if value == nil {
					value = ""
				}
				builder.WriteString(renderKeyLiteral(value))
			}
			builder.WriteString(")")
		}
		if _, err := db.ExecContext(ctx, builder.String()); err != nil {
			return total, fmt.Errorf("insert source keys into %s: %w", stagingTable, err)
		}
		total += len(batch)
	}
	return total, nil
}

// renderKeyLiteral renders a key value as a SQL literal (strings quoted, numbers raw).
func renderKeyLiteral(value interface{}) string {
	switch val := value.(type) {
	case string:
		return "N'" + strings.ReplaceAll(val, "'", "''") + "'"
	case int64:
		return fmt.Sprintf("%d", val)
	case float64:
		// 禁止 %v：大整数会被格式化为科学计数法（9181671 -> 9.181671e+06），
		// 写入 nvarchar 键列后无法与目标表的 "9181671" 匹配，孤儿反连接会全量失配。
		// （原因：生产表 FID/FENTRYID 为 nvarchar，曾导致 495 万行被误判为孤儿）
		return strconv.FormatFloat(val, 'f', -1, 64)
	case bool:
		if val {
			return "1"
		}
		return "0"
	default:
		s := fmt.Sprintf("%v", val)
		return "N'" + strings.ReplaceAll(s, "'", "''") + "'"
	}
}

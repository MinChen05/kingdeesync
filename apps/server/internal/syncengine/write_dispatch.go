package syncengine

import (
	"context"
	"fmt"
	"log"
	"strings"

	"github.com/kingdee-sync/go/internal/db"
)

// writeRows maps Kingdee fields to DB columns and delegates to the configured RowWriter.
// （原因：将列映射逻辑与具体写入实现解耦，通过 RowWriter 接口支持 SQL Server MERGE）
func (e *SyncEngine) writeRows(tableName string, rows []map[string]interface{}, fieldKeys []string, fieldMap map[string]string) (UpsertResult, error) {
	return e.writeRowsWithContext(context.Background(), tableName, rows, fieldKeys, fieldMap)
}

func (e *SyncEngine) writeRowsWithContext(ctx context.Context, tableName string, rows []map[string]interface{}, fieldKeys []string, fieldMap map[string]string) (UpsertResult, error) {
	return e.writeRowsWithMode(ctx, tableName, rows, fieldKeys, fieldMap, false, nil)
}

// supportsSnapshotReplace 判断当前写入器是否具备单事务整体替换能力（ADR-0007）。
// 注入 writeRowsFunc 的测试替身不走该路径。
func (e *SyncEngine) supportsSnapshotReplace() bool {
	if e.writeRowsFunc != nil || e.writer == nil {
		return false
	}
	_, ok := e.writer.(SnapshotReplacer)
	return ok
}

// unsafeTruncateBlocked 判定"事务外 TRUNCATE 后写回"的回退路径是否必须拒绝。
// 快照表单只允许单事务整体替换：写入器不具备 SnapshotReplacer 能力时，
// 先清后写存在"清空成功、写入失败 → 生产表被清空"的数据丢失窗口，
// 且 MERGE 路径不删旧行、同样无法达成快照语义，故一律拒绝而非降级执行
// （原因：2026-11-02 事故 stk_inventory 连续 5 轮被清空为 0 行，见 ADR-0007；
// 提取为纯函数以便表驱动测试锁定真值表，防止该分支在 runSync 大函数中再次漂移）。
func unsafeTruncateBlocked(isSnapshot, snapshotReplace bool) (bool, string) {
	if isSnapshot && !snapshotReplace {
		return true, "snapshot form requires single-transaction replace (ADR-0007), but current writer lacks SnapshotReplacer capability; refusing truncate-before-write"
	}
	return false, ""
}

// writeRowsWithMode 按写入模式派发到 RowWriter。
// snapshotReplace=true 时走单事务替换，snapshotScope 非空则限定替换作用域（见 SnapshotReplacer）。
func (e *SyncEngine) writeRowsWithMode(ctx context.Context, tableName string, rows []map[string]interface{}, fieldKeys []string, fieldMap map[string]string, snapshotReplace bool, snapshotScope []string) (UpsertResult, error) {
	if e.writeRowsFunc != nil {
		return e.writeRowsFunc(ctx, tableName, rows, fieldKeys, fieldMap)
	}
	if db.DB == nil {
		return UpsertResult{}, fmt.Errorf("database not initialized")
	}

	if len(rows) == 0 {
		return UpsertResult{}, nil
	}

	// Get PK for this table
	pkStr := db.GetPrimaryKey(tableName)
	if pkStr == "" {
		return UpsertResult{}, fmt.Errorf("no primary key defined for table %s", tableName)
	}
	pkCols, invalidPK := parsePKColumns(pkStr)
	if len(invalidPK) > 0 {
		// MERGE ON 条件由 pkCols 拼接，非法列名必须 fail-fast 而非带残缺列写入
		// （原因：注入防线覆盖所有拼接点）
		return UpsertResult{}, fmt.Errorf("primary key of table %s contains invalid identifier(s) %q", tableName, strings.Join(invalidPK, ","))
	}

	// Get existing columns in target table
	existingCols, err := e.getTableColumns(tableName)
	if err != nil {
		return UpsertResult{}, fmt.Errorf("failed to get table columns for %s: %w", tableName, err)
	}

	// Build Kingdee field -> DB column mapping (considering FieldMap config)
	// （原因：金蝶 API 返回的字段名如 "FGROUP.FNAME" 需要映射到数据库列 "FGROUP"）
	kingdeeToDB := make(map[string]string)
	for _, fk := range fieldKeys {
		fk = strings.TrimSpace(fk)
		if fk == "" {
			continue
		}
		// First check explicit field map
		if dbCol, ok := fieldMap[fk]; ok {
			if _, exists := existingCols[strings.ToUpper(dbCol)]; exists {
				kingdeeToDB[fk] = dbCol
				continue
			}
		}
		// Fallback: direct match by uppercase
		fkUpper := strings.ToUpper(fk)
		if actualName, ok := existingCols[fkUpper]; ok {
			kingdeeToDB[fk] = actualName
			continue
		}
		// For composite fields like "FMATERIALGROUP.fname", use the part before "." as DB column name.
		// （原因：金蝶 API 返回的关联字段如 FMATERIALGROUP.fname，SQL Server 中只存 FMATERIALGROUP 列）
		if dotIdx := strings.Index(fk, "."); dotIdx != -1 {
			baseField := strings.ToUpper(fk[:dotIdx])
			if actualName, ok := existingCols[baseField]; ok {
				kingdeeToDB[fk] = actualName
			}
		}
	}

	// Build ordered list of DB columns
	var cols []string
	for _, fk := range fieldKeys {
		fk = strings.TrimSpace(fk)
		if dbCol, ok := kingdeeToDB[fk]; ok {
			cols = append(cols, dbCol)
		}
	}

	// SYNC_TIME 是写入侧审计列而非金蝶字段，必须显式加入写列白名单
	// （原因：此前不在 cols 中被 staging/MERGE 过滤，SYNC_TIME 永不更新，
	// 增量窗口下界失效导致每轮按近全量拉取）
	cols = appendSyncTimeCol(cols, existingCols)

	if len(cols) == 0 {
		return UpsertResult{}, fmt.Errorf("no matching columns between Kingdee fields and table %s", tableName)
	}

	// 业务键重复校验只约束 MERGE 路径：MERGE 的 ON 命中同一目标行多次会整表单失败（8672），
	// 提前判定可把错误定位到表单与键值，而不是留下一条库端报错。
	// 快照替换路径不按业务键匹配（整表换入），源数据在该键上本就可能重复——
	// 实测 gl_rpt_accountbalance 的 FBALANCEID 有 318 组重复、最大值重复 5145 次，
	// 因此这里只告警不拦截，避免把"映射键选错"（issue #3）变成同步失败。
	if sample, dups := FindDuplicateBusinessKeys(rows, pkCols, kingdeeToDB, 3); dups > 0 {
		if !snapshotReplace {
			return UpsertResult{}, fmt.Errorf("table %s business key [%s] duplicated in %d groups (sample: %s); write refused",
				tableName, strings.Join(pkCols, ","), dups, strings.Join(sample, ", "))
		}
		log.Printf("[SYNC-ENGINE] WARN table %s business key [%s] duplicated in %d groups (sample: %s); snapshot replace continues, key mapping needs fixing (issue #3)",
			tableName, strings.Join(pkCols, ","), dups, strings.Join(sample, ", "))
	}

	mode := "merge"
	if snapshotReplace {
		mode = "snapshot-replace"
		if len(snapshotScope) > 0 {
			mode += "-scoped:" + strings.Join(snapshotScope, ",")
		}
	}
	log.Printf("[SYNC-ENGINE] writeRows: mode=%s, table=%s, rows=%d, cols=%d, pkCols=%v", mode, tableName, len(rows), len(cols), pkCols)

	// Delegate to the configured RowWriter (SQLServerWriter).
	// Pass kingdeeToDB so SQLServerWriter can look up values using Kingdee field names.
	if snapshotReplace {
		replacer, ok := e.writer.(SnapshotReplacer)
		if !ok {
			return UpsertResult{}, fmt.Errorf("writer does not support snapshot replace for table %s", tableName)
		}
		return replacer.ReplaceSnapshot(ctx, tableName, rows, cols, pkCols, kingdeeToDB, snapshotScope)
	}
	return e.writer.Upsert(ctx, tableName, rows, cols, pkCols, kingdeeToDB)
}

// getTableColumns returns a map of column names (upper) to their actual stored names.
// This is used to normalize Kingdee field names (mixed case) to DB column names.
func (e *SyncEngine) getTableColumns(tableName string) (map[string]string, error) {
	if db.DB == nil {
		return nil, fmt.Errorf("database not initialized")
	}

	cols := make(map[string]string)
	// go-mssqldb 仅识别 @pN 命名参数；表名改参数绑定（原因：消除拼接面，与 source_key_staging 等同类查询一致）
	rows, err := db.DB.Queryx(`
		SELECT COLUMN_NAME
		FROM INFORMATION_SCHEMA.COLUMNS
		WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = @p1
		ORDER BY ORDINAL_POSITION
	`, tableName)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var colName string
		if err := rows.Scan(&colName); err != nil {
			return nil, err
		}
		// Map uppercase -> actual stored name
		cols[strings.ToUpper(colName)] = colName
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return cols, nil
}

// deleteOrphanedWithSnapshot performs full-sync orphan deletion through the
// SnapshotManager, which validates the snapshot completeness before allowing
// any deletion. Recovery runs and cleanup-disabled states are explicitly skipped.
func (e *SyncEngine) deleteOrphanedWithSnapshot(
	ctx context.Context,
	runID, formName, tableName string,
	rows []map[string]interface{},
	fieldKeys []string,
	fieldMap map[string]string,
	inserted int,
) (int, error) {
	if e.writer == nil {
		return 0, fmt.Errorf("no writer configured")
	}

	// Get PK columns
	pkStr := db.GetPrimaryKey(tableName)
	if pkStr == "" {
		log.Printf("[SNAPSHOT] Skipping orphan delete for %s: no PK configured", tableName)
		return 0, nil
	}
	pkCols, invalidPK := parsePKColumns(pkStr)
	if len(invalidPK) > 0 {
		// 残缺 PK 下反连接删除会误伤，跳过孤儿清理（原因：与游标域同一 fail-safe 立场）
		log.Printf("[SNAPSHOT] Skipping orphan delete for %s: PK identifier check failed for %q", tableName, strings.Join(invalidPK, ","))
		return 0, nil
	}

	// Validate source data has valid PKs
	if err := ValidateSnapshotData(rows, pkCols, formName, fieldMap); err != nil {
		return 0, fmt.Errorf("snapshot data validation failed: %w", err)
	}

	// Create snapshot metadata — if this fails, refuse to delete.
	// We cannot prove write completeness without persisted snapshot state.
	mgr := NewSnapshotManager(runID, formName, tableName, e.writer)
	if err := mgr.Create(); err != nil {
		return 0, fmt.Errorf("snapshot creation failed, orphan deletion blocked: %w", err)
	}

	mgr.UpdateFetched(len(rows))
	mgr.UpdateWritten(inserted)
	mgr.UpdatePkCount(rows, pkCols)

	// Block deletion if actual write count differs from source count.
	// PartialSuccess from database means some rows were filtered; we cannot
	// safely assume the snapshot is complete.
	if inserted != len(rows) {
		log.Printf("[FULL-SYNC] Warning: partial write for %s: fetched=%d written=%d, skipping orphan deletion", tableName, len(rows), inserted)
		// 有意忽略 Abort 错误：上方 Warning 日志已留痕，Abort 仅推进快照状态机的
		// best-effort 标记，此处失败不该改写「跳过孤儿清理」这一主结果（原因：吞错口径整治声明意图）
		_ = mgr.Abort(fmt.Sprintf("partial write: fetched=%d written=%d", len(rows), inserted))
		return 0, nil
	}

	// Validate before deletion
	if err := mgr.Validate(rows, pkCols); err != nil {
		return 0, fmt.Errorf("snapshot validation failed, deletion blocked: %w", err)
	}

	// Safe to delete
	deleted, err := mgr.DeleteOrphaned(ctx, rows, pkCols)
	if err != nil {
		log.Printf("[FULL-SYNC] Warning: orphan deletion failed for %s: %v (data already synced, skipping)", tableName, err)
		return 0, nil
	}

	return deleted, nil
}

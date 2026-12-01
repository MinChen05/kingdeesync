package gormdb

import (
	"fmt"
	"time"

	"gorm.io/gorm"
)

// ArchiveStats 一次归档各表的物理删除计数。
type ArchiveStats struct {
	RunsDeleted         int64 `json:"runs_deleted"`
	FormsDeleted        int64 `json:"forms_deleted"`
	ErrorsDeleted       int64 `json:"errors_deleted"`
	ScheduleRunsDeleted int64 `json:"schedule_runs_deleted"`
	SnapshotMetaDeleted int64 `json:"snapshot_meta_deleted"`
	CheckpointsDeleted  int64 `json:"checkpoints_deleted"`
	OrphansDeleted      int64 `json:"orphans_deleted"`
}

// TotalDeleted 全部删除计数之和（保留旧响应 total_deleted 语义）。
func (s ArchiveStats) TotalDeleted() int64 {
	return s.RunsDeleted + s.FormsDeleted + s.ErrorsDeleted +
		s.ScheduleRunsDeleted + s.SnapshotMetaDeleted + s.CheckpointsDeleted + s.OrphansDeleted
}

// vacuumProne 返回随 run 生命周期存亡的子表模型（删除顺序：先子后父）。
func vacuumProneChildren() []any {
	return []any{&SyncRunForm{}, &SyncError{}, &ScheduleRun{}, &SnapshotMeta{}, &Checkpoint{}}
}

// ArchiveOldData 物理删除 start_time 早于 cutoff 的 run 及其全部子表行，
// 回收全部软删残留，并清扫指向不存在 run 的孤儿行。
//
// 口径统一为物理删除（Unscoped）：此前 runs 走 GORM 软删而 errors 物理删，
// 软删行对查询不可见却永久占库，还会被绕过软删 scope 的原生查询误读
// （原因：2026-12 手动清理实测——归档一次泄漏一万多孤儿 form 行，文件不收缩；
// 模型保留 DeletedAt 字段不做迁移，仅在归档边界强制回收）。
//
// VACUUM 不在本函数内执行——SQLite 不允许 VACUUM 进事务，由调用方在删除
// 成功且确有删除时执行。run_id 为空串的行（系统级事件）不参与孤儿清扫。
func ArchiveOldData(cutoff time.Time) (ArchiveStats, error) {
	var stats ArchiveStats
	if DB == nil {
		return stats, fmt.Errorf("gorm database not initialized")
	}

	err := DB.Transaction(func(tx *gorm.DB) error {
		// 每次独立构造子查询：复用同一 *gorm.DB 会让条件跨语句累积
		oldRunIDs := func() *gorm.DB {
			return tx.Unscoped().Model(&SyncRun{}).
				Select("run_id").Where("start_time < ?", cutoff)
		}

		for _, child := range vacuumProneChildren() {
			res := tx.Unscoped().Where("run_id IN (?)", oldRunIDs()).Delete(child)
			if res.Error != nil {
				return fmt.Errorf("archive child rows of %T: %w", child, res.Error)
			}
			addChildStat(&stats, child, res.RowsAffected)
		}

		res := tx.Unscoped().Where("start_time < ?", cutoff).Delete(&SyncRun{})
		if res.Error != nil {
			return fmt.Errorf("archive runs: %w", res.Error)
		}
		stats.RunsDeleted = res.RowsAffected

		// 软删残留回收：与 cutoff 无关，历史软删行一律物理清除
		for _, soft := range []any{&SyncRunForm{}, &SyncRun{}} {
			res := tx.Unscoped().Where("deleted_at IS NOT NULL").Delete(soft)
			if res.Error != nil {
				return fmt.Errorf("purge soft-deleted %T: %w", soft, res.Error)
			}
			addChildStat(&stats, soft, res.RowsAffected)
		}

		// 孤儿清扫：run_id 非空但父 run 已不存在的行（历史归档泄漏的自愈路径）
		for _, orphan := range vacuumProneChildren() {
			res := tx.Unscoped().
				Where("run_id <> '' AND run_id NOT IN (?)",
					tx.Unscoped().Model(&SyncRun{}).Select("run_id")).
				Delete(orphan)
			if res.Error != nil {
				return fmt.Errorf("sweep orphan %T: %w", orphan, res.Error)
			}
			stats.OrphansDeleted += res.RowsAffected
		}
		return nil
	})
	if err != nil {
		return ArchiveStats{}, err
	}
	return stats, nil
}

func addChildStat(stats *ArchiveStats, child any, n int64) {
	switch child.(type) {
	case *SyncRunForm:
		stats.FormsDeleted += n
	case *SyncError:
		stats.ErrorsDeleted += n
	case *ScheduleRun:
		stats.ScheduleRunsDeleted += n
	case *SnapshotMeta:
		stats.SnapshotMetaDeleted += n
	case *Checkpoint:
		stats.CheckpointsDeleted += n
	case *SyncRun: // 软删回收落在 runs 本体
		stats.RunsDeleted += n
	}
}

// Vacuum 收缩 SQLite 状态库文件。gormdb 仅支持 SQLite（glebarez 驱动），
// 无需按驱动分支；失败由调用方记日志，不视为归档失败。
func Vacuum() error {
	if DB == nil {
		return fmt.Errorf("gorm database not initialized")
	}
	if err := DB.Exec("VACUUM").Error; err != nil {
		return fmt.Errorf("vacuum state db: %w", err)
	}
	return nil
}

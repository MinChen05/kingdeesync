package syncengine

import (
	"context"
	"fmt"
	"log"

	"github.com/google/uuid"
	"github.com/kingdee-sync/go/internal/api/contract"
	"github.com/kingdee-sync/go/internal/gormdb"
)

// PrepareRecovery builds and persists a child run for an abnormal parent. It
// only selects large-table checkpoints that belong to that parent; all other
// cases are returned as manual-recovery notices without creating a run.
func (e *SyncEngine) PrepareRecovery(parentRunID string, dryRun bool) (*RecoveryPlan, error) {
	if gormdb.DB == nil {
		return nil, ErrSyncRunNotPersistent
	}
	if e.IsShuttingDown() {
		return nil, ErrSyncShuttingDown
	}
	if e.CurrentRunID() != "" {
		return nil, ErrSyncAlreadyRunning
	}
	parent, err := gormdb.GetSyncRun(parentRunID)
	if err != nil {
		return nil, fmt.Errorf("load abnormal sync run %s: %w", parentRunID, err)
	}
	if parent.Status != string(contract.StatusFailedAbnormalExit) {
		return nil, fmt.Errorf("sync run %s is not failed_abnormal_exit", parentRunID)
	}
	checkpoints, err := gormdb.GetCheckpointsForRun(parentRunID)
	if err != nil {
		return nil, err
	}
	plan := &RecoveryPlan{OriginalRunID: parentRunID, SyncType: parent.SyncType}
	seen := make(map[string]struct{})
	for _, cp := range checkpoints {
		if _, ok := seen[cp.FormName]; ok {
			continue
		}
		seen[cp.FormName] = struct{}{}
		if GetFormPriority(cp.FormName) != 2 {
			plan.Notices = append(plan.Notices, ManualRecoveryNotice{
				OriginalRunID: parentRunID,
				FormName:      cp.FormName,
				Reason:        "checkpoint form is not a large table",
			})
			continue
		}
		if cp.RunID != parentRunID || cp.LastPosition <= 0 {
			reason := "checkpoint validation failed"
			if cp.LastPosition <= 0 {
				reason = "checkpoint position is not positive"
			} else if cp.RunID != parentRunID {
				reason = "checkpoint does not belong to abnormal run"
			}
			plan.Notices = append(plan.Notices, ManualRecoveryNotice{
				OriginalRunID: parentRunID,
				FormName:      cp.FormName,
				Reason:        reason,
			})
			continue
		}
		plan.Forms = append(plan.Forms, cp.FormName)
	}
	if len(checkpoints) == 0 {
		formName := ""
		for _, form := range parent.Forms {
			if GetFormPriority(form.FormName) == 2 {
				formName = form.FormName
				break
			}
		}
		plan.Notices = append(plan.Notices, ManualRecoveryNotice{
			OriginalRunID: parentRunID,
			FormName:      formName,
			Reason:        "no valid checkpoint; manual recovery required",
		})
	}
	for i, notice := range plan.Notices {
		created, err := gormdb.SaveRecoveryNotice(notice.OriginalRunID, notice.FormName, notice.Reason)
		if err != nil {
			return nil, err
		}
		plan.Notices[i].IsNew = created
	}
	if len(plan.Forms) == 0 {
		return plan, nil
	}

	runID := "RUN-RECOVERY-" + uuid.NewString()
	reason := fmt.Sprintf("recovery of abnormal run %s", parentRunID)
	recoveryRun, err := gormdb.CreateRecoverySyncRun(runID, parentRunID, parent.TaskName, parent.SyncType, reason, len(plan.Forms))
	if err != nil {
		return nil, err
	}
	if err := e.PrepareRun(recoveryRun.RunID, dryRun); err != nil {
		// 收尾写库失败记日志（原因：与 runs.go i7 吞错整治同口径——恢复 run 若
		// 滞留 running 只能靠 3 小时兜底修复，无日志则期间完全不可见）
		if ferr := gormdb.FinishSyncRunWithRetry(recoveryRun.RunID, string(StatusFailed), 0, 0, 0, 0, 0, 0, 0, err.Error()); ferr != nil {
			log.Printf("[RECOVERY] run %s: finish after PrepareRun failure persist failed: %v (prepare err: %v)", recoveryRun.RunID, ferr, err)
		}
		return nil, err
	}
	plan.RunID = recoveryRun.RunID
	return plan, nil
}

// RecoverAbnormalRun is the synchronous recovery entry used by startup and
// tests. The returned plan contains manual notices even when no child run is
// created.
func (e *SyncEngine) RecoverAbnormalRun(ctx context.Context, parentRunID string, dryRun bool) (*RecoveryPlan, *SyncResult, error) {
	plan, err := e.PrepareRecovery(parentRunID, dryRun)
	if err != nil || plan.RunID == "" {
		return plan, nil, err
	}
	result, err := e.SyncDataWithRunID(ctx, plan.RunID, plan.Forms, plan.SyncType, dryRun)
	return plan, result, err
}

// RecoverPendingAbnormalRuns creates and starts all currently recoverable
// abnormal runs. Runs without a valid checkpoint only emit a manual notice.
func (e *SyncEngine) RecoverPendingAbnormalRuns(ctx context.Context, dryRun bool) ([]RecoveryPlan, error) {
	runs, err := gormdb.ListAbnormalSyncRuns()
	if err != nil {
		return nil, err
	}
	plans := make([]RecoveryPlan, 0, len(runs))
	for _, run := range runs {
		hasSuccessfulRecovery, err := gormdb.HasSuccessfulRecovery(run.RunID)
		if err != nil {
			return plans, err
		}
		if hasSuccessfulRecovery {
			continue
		}
		if e.CurrentRunID() != "" {
			break
		}
		plan, err := e.PrepareRecovery(run.RunID, dryRun)
		if err != nil {
			return plans, err
		}
		// 仅首次入库的通报打日志：重复启动不再对同一陈旧异常 run 刷屏
		// （原因：2026-12 审阅——固定噪音造成告警疲劳，淹没真正的新恢复事件；
		// 通报本身仍每次幂等落库，历史可查不受影响）
		for _, notice := range plan.Notices {
			if notice.IsNew {
				log.Printf("[RECOVERY] Manual recovery required (first notice, tracked in run errors): run=%s form=%s reason=%s", notice.OriginalRunID, notice.FormName, notice.Reason)
			}
		}
		plans = append(plans, *plan)
		if plan.RunID == "" {
			continue
		}
		go func(plan RecoveryPlan) {
			if _, err := e.SyncDataWithRunID(ctx, plan.RunID, plan.Forms, plan.SyncType, dryRun); err != nil {
				log.Printf("[RECOVERY] Recovery run %s failed: %v", plan.RunID, err)
			}
		}(*plan)
	}
	return plans, nil
}

package syncengine

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/kingdee-sync/go/internal/config"
)

// resolveFormBudget 返回本引擎对指定表单生效的单表单预算。
func (e *SyncEngine) resolveFormBudget(formName string) time.Duration {
	if e.formRunBudget > 0 {
		return e.formRunBudget
	}
	if d := config.GetFormRunTimeoutFor(formName); d > 0 {
		return d
	}
	return formRunTimeout
}

const stopTimeout = 60 * time.Second

// formRunTimeout 是单表单预算的兜底值（配置未加载时生效），保留包级变量以便测试注入。
var formRunTimeout = 10 * time.Minute

// formBudgetExceededCause 判定上下文结束是否由"本表单超预算"引起，而非整轮被停止/取消。
// 两者都表现为 context 结束，但只有前者应记为该表单的失败原因
// （原因：2026-11-02 事故中其余 15 张表被记为 "sync stopped"，掩盖了真正卡住的即时库存）。
func formBudgetExceededCause(roundCtx, formCtx, formFetchCtx context.Context, budget time.Duration) (string, bool) {
	if roundCtx == nil || roundCtx.Err() != nil {
		return "", false
	}
	if formCtx != nil && errors.Is(formCtx.Err(), context.DeadlineExceeded) {
		return fmt.Sprintf("表单执行超过 %s 预算上限，已单独中止", budget), true
	}
	if formFetchCtx != nil && errors.Is(formFetchCtx.Err(), context.DeadlineExceeded) {
		return fmt.Sprintf("表单执行超过 %s 预算上限，已单独中止", budget), true
	}
	return "", false
}

// PriorityMap defines form priority groups (aligned with Python side).
// Group 0: small tables — fast completion, release API bandwidth early.
// Group 1: medium tables — normal data volume.
// Group 2: large tables — exclusive bandwidth, run after smaller groups.
var PriorityMap = map[string]int{
	// Group 0: 小表
	"仓库":     0,
	"物料":     0,
	"客户资料":   0,
	"即时库存":   0,
	"物料清单":   0,
	"物料清单子项": 0,
	"预测订单":   0,
	// Group 1: 中表
	"销售订单":   1,
	"采购订单":   1,
	"应付单":    1,
	"销售出库单":  1,
	"销售退货单":  1,
	"发货通知单":  1,
	"委外订单":   1,
	"科目余额表":  1,
	"生产订单明细": 1,
	"生产入库单":  1,
	"应收单":    1,
	"采购入库单":  1,
	// Group 2: 大表（独占带宽）
	"生产订单主表":    2,
	"生产用料清单主表":  2,
	"生产用料清单明细表": 2,
}

// GetFormPriority returns the priority group for a form. Unknown forms default to group 1.
func GetFormPriority(formName string) int {
	if p, ok := PriorityMap[formName]; ok {
		return p
	}
	return 1
}

package metrics

import (
	"testing"

	"github.com/prometheus/client_golang/prometheus/testutil"
)

// TestObserveFormsAndRunVisible 冒烟：观测写入后抓取端必须能数到样本。
// （原因：F5 的核心契约是"指标可被抓取端消费"，序列化层面出问题时
//
//	看板与告警全部静默失效，测试卡在 gather 层而非内部字段）
func TestObserveFormsAndRunVisible(t *testing.T) {
	ObserveFormRuns("incremental", []FormObservation{
		{FormName: "测试表单A", Status: "success", DurationSec: 12.5},
		{FormName: "测试表单B", Status: "failed", DurationSec: 3.2},
	})
	ObserveRunTerminal("partial", "incremental")

	if n := testutil.CollectAndCount(formDurationSec); n < 2 {
		t.Fatalf("form_duration_seconds 样本数 = %d, 期望 >= 2", n)
	}
	if n := testutil.CollectAndCount(runTotal); n < 1 {
		t.Fatalf("runs_total 序列数 = %d, 期望 >= 1", n)
	}
	if problems, err := testutil.CollectAndLint(formDurationSec); err != nil {
		t.Fatalf("CollectAndLint: %v", err)
	} else if len(problems) > 0 {
		t.Fatalf("form_duration_seconds lint 发现问题: %v", problems)
	}
}

// TestBreakerFuncNeutralBeforeConnect 未接入来源时熔断 state 必须返回 -1 中性值，
// 而不是 0（0=closed 会被误读为"熔断器健康"）。
func TestBreakerFuncNeutralBeforeConnect(t *testing.T) {
	old := breakerFn
	t.Cleanup(func() { breakerFn = old })

	breakerFn = nil
	if v := testutil.ToFloat64(breakerState); v != -1 {
		t.Fatalf("未接入时 circuit_state = %v, 期望 -1", v)
	}

	ConnectBreaker(func() (float64, float64, float64) { return 2, 41, 9 })
	if v := testutil.ToFloat64(breakerState); v != 2 {
		t.Fatalf("接入后 circuit_state = %v, 期望 2(open)", v)
	}
	if v := testutil.ToFloat64(breakerFailures); v != 9 {
		t.Fatalf("circuit_failures_total = %v, 期望 9", v)
	}
}

// TestRateLimitSnapshotExposed 限流快照经闭包注入后抓取端可见。
func TestRateLimitSnapshotExposed(t *testing.T) {
	old := rateLimitFn
	t.Cleanup(func() { rateLimitFn = old })

	ConnectRateLimit(func() (float64, float64, float64, float64) { return 100, 2, 5, 50 })
	if v := testutil.ToFloat64(rateQPS); v != 50 {
		t.Fatalf("rate_limit_qps = %v, 期望 50", v)
	}
	if v := testutil.ToFloat64(rateTokens); v != 100 {
		t.Fatalf("rate_limited_tokens_total = %v, 期望 100", v)
	}
}

// TestRecoveryCounters 恢复计数为 0 时不得写入（避免噪声样本）。
func TestRecoveryCounters(t *testing.T) {
	before := testutil.CollectAndCount(staleRecoveriesTotal)
	ObserveStaleRecoveries(0)
	if got := testutil.CollectAndCount(staleRecoveriesTotal); got != before {
		t.Fatalf("计数为 0 时序列数从 %d 变为 %d，期望不写入", before, got)
	}
	ObserveStaleRecoveries(3)
	if v := testutil.ToFloat64(staleRecoveriesTotal); v != 3 {
		t.Fatalf("stale_recoveries_total = %v, 期望 3", v)
	}
}

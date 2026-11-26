package ratelimit

import (
	"context"
	"testing"
)

// TestLimiterStatsCounters 锁定 Stats 语义：成功计数 consumed、
// 取消等待计数 waitFailures、Allow 拒绝计数 denied。
// （原因：F5 指标语义的唯一裁决处，语义漂移会让 Prometheus 曲线说谎）
func TestLimiterStatsCounters(t *testing.T) {
	l := New(Config{QPS: 60})

	if err := l.WaitContext(context.Background()); err != nil {
		t.Fatalf("WaitContext: %v", err)
	}

	// 取消的等待：先把桶抽干，再在已取消的 ctx 上等待
	drained := New(Config{QPS: 1})
	for i := 0; i < 3; i++ {
		_ = drained.WaitContext(context.Background())
	}
	cancelCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := drained.WaitContext(cancelCtx); err == nil {
		t.Fatal("已取消 ctx 上的等待应返回错误")
	}

	// 禁用态：不计数
	off := New(Config{QPS: 0})
	_ = off.WaitContext(context.Background())

	// Allow 拒绝：burst 用尽后 denied
	deny := New(Config{QPS: 1}) // burst=2
	allowed, deniedN := 0, 0
	for i := 0; i < 5; i++ {
		if deny.Allow() {
			allowed++
		} else {
			deniedN++
		}
	}

	c1, f1, d1, qps1, en1 := l.Stats()
	if c1 != 1 || f1 != 0 || d1 != 0 {
		t.Fatalf("limiter Stats = (%d,%d,%d), 期望 (1,0,0)", c1, f1, d1)
	}
	if qps1 != 60 || !en1 {
		t.Fatalf("limiter qps/enabled = (%v,%v), 期望 (60,true)", qps1, en1)
	}
	_, f2, _, _, _ := drained.Stats()
	if f2 != 1 {
		t.Fatalf("取消等待未计入 waitFailures: %d", f2)
	}
	c3, _, _, _, en3 := off.Stats()
	if c3 != 0 || en3 {
		t.Fatalf("禁用态不应计数或标记 enabled: (%d,%v)", c3, en3)
	}
	_, _, d3, _, _ := deny.Stats()
	if d3 != uint64(deniedN) || allowed == 0 {
		t.Fatalf("Allow 计数不一致: stats_denied=%d actual_denied=%d allowed=%d", d3, deniedN, allowed)
	}

	// nil 接收者安全
	var nilL *Limiter
	if c, f, d, q, e := nilL.Stats(); c != 0 || f != 0 || d != 0 || q != 0 || e {
		t.Fatal("nil Limiter 的 Stats 应返回零值")
	}
}

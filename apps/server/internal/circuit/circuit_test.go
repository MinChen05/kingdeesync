package circuit

import (
	"fmt"
	"testing"
	"time"

	gobreaker "github.com/sony/gobreaker"
)

// TestReadyToTripUsesConsecutiveFailures 验证阈值判定使用"连续失败"而非"累计失败"：
// 间歇性失败（失败与成功交替）不应触发熔断；连续失败达到阈值才应打开熔断器。
// （原因：此前用 TotalFailures 累计计数且成功不清零，长生命周期进程必然攒满阈值，
// 任何一次网络抖动都会误触发全局熔断，2026-12-02 04:00 增量 partial 即此成因）
func TestReadyToTripUsesConsecutiveFailures(t *testing.T) {
	b := New(Config{
		Name:                 "test-consecutive",
		MaxRequests:          1,
		Timeout:              200 * time.Millisecond,
		ReadyToTripThreshold: 5,
	})

	// 交替失败/成功共 12 次失败：累计早已超过阈值，但连续失败始终为 1，不应熔断
	for i := 0; i < 6; i++ {
		if err := b.Execute(func() error { return errFake }); err == nil {
			t.Fatal("expected error from failing call")
		}
		if err := b.Execute(func() error { return nil }); err != nil {
			t.Fatalf("intermittent failures must not trip breaker: %v", err)
		}
	}
	if s := b.State(); s != gobreaker.StateClosed {
		t.Fatalf("intermittent failures must not open breaker, state=%v", s)
	}

	// 连续失败 5 次：达到阈值，应打开熔断器
	for i := 0; i < 5; i++ {
		if err := b.Execute(func() error { return errFake }); err == nil {
			t.Fatal("expected error from failing call")
		}
	}
	// 此时后续调用应被快速拒绝，且错误可被 IsOpen 识别
	err := b.Execute(func() error {
		t.Error("fn must not be called while breaker is open")
		return nil
	})
	if !IsOpen(err) {
		t.Fatalf("expected open-state error, got %v", err)
	}

	// 冷却期过后进入 Half-Open，一次成功探测即应恢复
	time.Sleep(250 * time.Millisecond)
	if err := b.Execute(func() error { return nil }); err != nil {
		t.Fatalf("breaker must recover after timeout: %v", err)
	}
	if s := b.State(); s != gobreaker.StateClosed {
		t.Fatalf("breaker must be closed after probe success, state=%v", s)
	}
}

// TestIsOpenDetectsWrappedError 验证 IsOpen 能识别经 %w 逐层包装后的熔断错误。
func TestIsOpenDetectsWrappedError(t *testing.T) {
	b := New(Config{Name: "test-isopen", ReadyToTripThreshold: 1})
	for i := 0; i < 2; i++ {
		if err := b.Execute(func() error { return errFake }); err == nil {
			t.Fatal("expected error from failing call")
		}
	}
	wrapped := fmt.Errorf("login request failed: %w", b.Execute(func() error { return nil }))
	if !IsOpen(wrapped) {
		t.Fatalf("IsOpen must unwrap wrapped breaker errors, got %v", wrapped)
	}
	if IsOpen(nil) {
		t.Fatal("IsOpen(nil) must be false")
	}
	if IsOpen(errFake) {
		t.Fatal("unrelated error must not be treated as open-state")
	}
}

// TestInitGlobalBreakerIsIdempotent 验证全局熔断器初始化幂等：
// 重复 InitGlobalBreaker 不得替换已存在的熔断器（原因：替换会清零累计失败计数，
// "连续 N 次失败才熔断"在每次建金蝶客户端都初始化的场景下永远无法触发）。
func TestInitGlobalBreakerIsIdempotent(t *testing.T) {
	old := globalCB
	t.Cleanup(func() { globalCB = old })
	globalCB = nil

	InitGlobalBreaker(DefaultConfig())
	first := GetGlobalBreaker()
	if first == nil {
		t.Fatal("InitGlobalBreaker must set the global breaker")
	}

	// 累计一次失败，模拟熔断计数已产生
	_ = GlobalExecute(func() error { return errFake })

	InitGlobalBreaker(DefaultConfig())
	second := GetGlobalBreaker()
	if second != first {
		t.Fatal("second InitGlobalBreaker must not replace the global breaker")
	}
	if second.Counts().ConsecutiveFailures != 1 {
		t.Fatalf("consecutive error count lost after re-init: got %d, want 1", second.Counts().ConsecutiveFailures)
	}
}

type fakeError struct{}

func (fakeError) Error() string { return "fake" }

var errFake = fakeError{}

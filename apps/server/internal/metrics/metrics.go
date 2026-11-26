// Package metrics 暴露运行态指标（Prometheus 文本格式）供抓取端消费。
//
// 设计约束（原因：架构审阅 F5——预算机制 resolveFormBudget 已存在但无指标面，
// "窗口跑不完"只能事后从日志发现；uptime-kuma 仅证明进程存活）：
//   - 本包零 internal 依赖：具体来源（熔断器、限流器）经 main.go 闭包注入，
//     避免 metrics ↔ circuit/ratelimit 的包依赖方向纠缠；
//   - 观测点只放在终态收口（runSync 尾部、启动恢复），不在热路径加锁；
//   - /metrics 端点挂在 API 端口，F1 后 API 仅回环绑定，外部面不可达。
package metrics

import (
	"net/http"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// FormObservation 是单表单终态观测点。
// 独立于 syncengine.FormStat 定义（原因：保持本包零 internal 依赖，
// 由 syncengine 在终态收口处做一次显式转换，依赖方向单向）。
type FormObservation struct {
	FormName    string
	Status      string
	DurationSec float64
}

// BreakerSnapshot 返回 (state, totalSuccesses, totalFailures)。
// state 为 gobreaker.State 数值（0=closed, 1=half-open, 2=open）；-1 表示未初始化。
type BreakerSnapshot func() (state, successes, failures float64)

// RateLimitSnapshot 返回 (tokensConsumed, waitFailures, denied, currentQPS)。
type RateLimitSnapshot func() (consumed, waitFailures, denied, qps float64)

var (
	// formDurationSec 桶覆盖 0.5s~4h：生产最长全量表单实测 85 分钟
	//（原因：默认桶上界 10s 会把长表单全部堆进 +Inf，预算对比失真）。
	formDurationSec = prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Namespace: "kingdee_sync",
		Subsystem: "run",
		Name:      "form_duration_seconds",
		Help:      "Per-form sync duration in seconds within completed runs.",
		Buckets:   prometheus.ExponentialBucketsRange(0.5, 14400, 16),
	}, []string{"form", "sync_type", "status"})

	runTotal = prometheus.NewCounterVec(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "runs_total",
		Help:      "Sync runs reaching a terminal status, labeled by final status and sync type.",
	}, []string{"status", "sync_type"})

	staleRecoveriesTotal = prometheus.NewCounter(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "stale_recoveries_total",
		Help:      "Runs marked failed_abnormal_exit by stale-run recovery (ADR-0006).",
	})

	abnormalRecoveriesTotal = prometheus.NewCounter(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "abnormal_recoveries_total",
		Help:      "Abnormal runs recovered on startup.",
	})
)

// 运行时来源闭包（Connect* 注入前为 nil，对应 Func 返回中性值）。
var (
	breakerFn    BreakerSnapshot
	rateLimitFn  RateLimitSnapshot
	breakerState = prometheus.NewGaugeFunc(prometheus.GaugeOpts{
		Namespace: "kingdee_sync",
		Name:      "circuit_state",
		Help:      "Global Kingdee circuit breaker state (0=closed, 1=half-open, 2=open, -1=uninitialized).",
	}, func() float64 {
		if breakerFn == nil {
			return -1
		}
		s, _, _ := breakerFn()
		return s
	})
	breakerSuccesses = prometheus.NewCounterFunc(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "circuit_successes_total",
		Help:      "Cumulative successful calls through the global circuit breaker.",
	}, func() float64 {
		if breakerFn == nil {
			return 0
		}
		_, su, _ := breakerFn()
		return su
	})
	breakerFailures = prometheus.NewCounterFunc(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "circuit_failures_total",
		Help:      "Cumulative failed calls through the global circuit breaker.",
	}, func() float64 {
		if breakerFn == nil {
			return 0
		}
		_, _, fa := breakerFn()
		return fa
	})
	rateTokens = prometheus.NewCounterFunc(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "rate_limited_tokens_total",
		Help:      "Cumulative tokens consumed through the global Kingdee rate limiter.",
	}, func() float64 {
		if rateLimitFn == nil {
			return 0
		}
		c, _, _, _ := rateLimitFn()
		return c
	})
	rateWaitFailures = prometheus.NewCounterFunc(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "rate_limit_wait_failures_total",
		Help:      "Cumulative rate-limit waits aborted by context cancellation/error.",
	}, func() float64 {
		if rateLimitFn == nil {
			return 0
		}
		_, f, _, _ := rateLimitFn()
		return f
	})
	rateDenied = prometheus.NewCounterFunc(prometheus.CounterOpts{
		Namespace: "kingdee_sync",
		Name:      "rate_limit_denied_total",
		Help:      "Cumulative Allow() rejections on the global Kingdee rate limiter.",
	}, func() float64 {
		if rateLimitFn == nil {
			return 0
		}
		_, _, d, _ := rateLimitFn()
		return d
	})
	rateQPS = prometheus.NewGaugeFunc(prometheus.GaugeOpts{
		Namespace: "kingdee_sync",
		Name:      "rate_limit_qps",
		Help:      "Current configured QPS limit of the global Kingdee rate limiter (0=disabled).",
	}, func() float64 {
		if rateLimitFn == nil {
			return 0
		}
		_, _, _, q := rateLimitFn()
		return q
	})
)

func init() {
	prometheus.MustRegister(
		formDurationSec, runTotal,
		staleRecoveriesTotal, abnormalRecoveriesTotal,
		breakerState, breakerSuccesses, breakerFailures,
		rateTokens, rateWaitFailures, rateDenied, rateQPS,
	)
}

// ConnectBreaker 接入全局熔断器快照，仅应在服务启动时调用一次。
func ConnectBreaker(fn BreakerSnapshot) { breakerFn = fn }

// ConnectRateLimit 接入全局限流器快照，仅应在服务启动时调用一次。
func ConnectRateLimit(fn RateLimitSnapshot) { rateLimitFn = fn }

// ObserveFormRuns 记录一次运行内全部表单的终态（由 runSync 终态收口调用，
// 手动与调度轮共同经过此处，单点覆盖全部路径）。
func ObserveFormRuns(syncType string, obs []FormObservation) {
	for _, o := range obs {
		formDurationSec.WithLabelValues(o.FormName, syncType, o.Status).Observe(o.DurationSec)
	}
}

// ObserveRunTerminal 记录一次运行的终态裁决。
func ObserveRunTerminal(status, syncType string) {
	runTotal.WithLabelValues(status, syncType).Inc()
}

// ObserveStaleRecoveries 记录启动期脏运行恢复条数（ADR-0006）。
func ObserveStaleRecoveries(n int) {
	if n > 0 {
		staleRecoveriesTotal.Add(float64(n))
	}
}

// ObserveAbnormalRecoveries 记录启动期异常运行恢复条数。
func ObserveAbnormalRecoveries(n int) {
	if n > 0 {
		abnormalRecoveriesTotal.Add(float64(n))
	}
}

// Handler 返回 Prometheus 文本抓取端 handler。
func Handler() http.Handler { return promhttp.Handler() }

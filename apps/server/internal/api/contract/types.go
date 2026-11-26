package contract

import "time"

// SyncStatus is the public state machine for a sync run.
type SyncStatus string

const (
	StatusRunning            SyncStatus = "running"
	StatusStopping           SyncStatus = "stopping"
	StatusSuccess            SyncStatus = "success"
	StatusPartial            SyncStatus = "partial"
	StatusFailed             SyncStatus = "failed"
	StatusStopped            SyncStatus = "stopped"
	StatusFailedAbnormalExit SyncStatus = "failed_abnormal_exit"
)

var validStatuses = map[SyncStatus]struct{}{
	StatusRunning:            {},
	StatusStopping:           {},
	StatusSuccess:            {},
	StatusPartial:            {},
	StatusFailed:             {},
	StatusStopped:            {},
	StatusFailedAbnormalExit: {},
}

// IsValidStatus reports whether status is part of the public contract.
func IsValidStatus(status SyncStatus) bool {
	_, ok := validStatuses[status]
	return ok
}

// IsTerminalStatus reports whether a run cannot be changed by normal execution.
func IsTerminalStatus(status SyncStatus) bool {
	switch status {
	case StatusSuccess, StatusPartial, StatusFailed, StatusStopped, StatusFailedAbnormalExit:
		return true
	default:
		return false
	}
}

// CanTransition describes transitions that can be caused by a normal run.
// failed_abnormal_exit is deliberately excluded; only recovery may create it.
func CanTransition(from, to SyncStatus) bool {
	if from == to {
		return from == StatusRunning || from == StatusStopping
	}
	switch from {
	case StatusRunning:
		return to == StatusStopping || to == StatusSuccess || to == StatusPartial || to == StatusFailed
	case StatusStopping:
		return to == StatusStopped
	default:
		return false
	}
}

type SyncStartRequest struct {
	Forms    []string `json:"forms"`
	SyncType string   `json:"sync_type"`
	DryRun   *bool    `json:"dry_run"`
}

type SyncStartData struct {
	RunID  string `json:"run_id"`
	DryRun bool   `json:"dry_run"`
}

// SyncStopData is returned after a stop request has been accepted.
type SyncStopData struct {
	RunID  string     `json:"run_id"`
	Status SyncStatus `json:"status"`
}

type SyncFormStatus struct {
	FormName     string     `json:"form_name"`
	Fetched      int        `json:"fetched"`
	Inserted     int        `json:"inserted"`
	Errors       int        `json:"errors"`
	DurationSec  float64    `json:"duration_sec"`
	Status       SyncStatus `json:"status"`
	ErrorSummary string     `json:"error_summary,omitempty"`
}

type SyncStatusData struct {
	RunID          string           `json:"run_id"`
	Status         SyncStatus       `json:"status"`
	Progress       int              `json:"progress"`
	CurrentForm    string           `json:"current_form"`
	Message        string           `json:"message"`
	ErrorSummary   string           `json:"error_summary"`
	ElapsedSeconds float64          `json:"elapsed_seconds"`
	StartedAt      time.Time        `json:"started_at"`
	FormStats      []SyncFormStatus `json:"form_stats"`
}

type APIResponse struct {
	OK    bool        `json:"ok"`
	Data  interface{} `json:"data"`
	Error string      `json:"error"`
	Code  string      `json:"code"`
}

// v1 Problem 错误码。常量值即线上 wire 值，与 docs/openapi.yaml 承诺一致，
// 修改任何值都是破坏性契约变更（原因：此前 Code* 长码常量全仓零引用、与 routes
// 实际使用的短码双轨并存，字面量无编译器兜底；并轨到 wire 值使 routes 可引用常量，
// 而不改变任何对外取值）。
const (
	// 通用
	CodeInvalidRequest   = "INVALID_REQUEST"
	CodeInvalidParams    = "INVALID_PARAMS"
	CodeNotFound         = "NOT_FOUND"
	CodeInternalError    = "INTERNAL_ERROR"
	CodeNotImplemented   = "NOT_IMPLEMENTED"
	CodeShuttingDown     = "SHUTTING_DOWN"
	CodeDBError          = "DB_ERROR"
	CodeDBNotInitialized = "DB_NOT_INITIALIZED"
	CodeDBNotAvailable   = "DB_NOT_AVAILABLE"

	// 同步运行
	CodeAlreadyRunning    = "ALREADY_RUNNING"
	CodeNotActive         = "NOT_ACTIVE"
	CodeRunNotFound       = "RUN_NOT_FOUND"
	CodeNoFailedForms     = "NO_FAILED_FORMS"
	CodeInvalidFormName   = "INVALID_FORM_NAME"
	CodeSyncEngineNotInit = "SYNC_ENGINE_NOT_INITIALIZED"
	CodeGrantQueueBusy    = "TARGET_DB_GRANT_QUEUE_BUSY"
	CodeReservationFailed = "RESERVATION_FAILED"
	CodeSnapshotNotFound  = "SNAPSHOT_NOT_FOUND"

	// 定时任务
	CodeScheduleNotFound = "SCHEDULE_NOT_FOUND"
)

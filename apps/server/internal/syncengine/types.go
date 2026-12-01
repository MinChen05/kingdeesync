package syncengine

import (
	"errors"
	"time"

	"github.com/kingdee-sync/go/internal/api/contract"
)

type SyncStatus string

const (
	StatusIdle               SyncStatus = "idle" // internal compatibility value; never returned by the API
	StatusRunning            SyncStatus = SyncStatus(contract.StatusRunning)
	StatusStopping           SyncStatus = SyncStatus(contract.StatusStopping)
	StatusSuccess            SyncStatus = SyncStatus(contract.StatusSuccess)
	StatusFailed             SyncStatus = SyncStatus(contract.StatusFailed)
	StatusPartial            SyncStatus = SyncStatus(contract.StatusPartial)
	StatusStopped            SyncStatus = SyncStatus(contract.StatusStopped)
	StatusFailedAbnormalExit SyncStatus = SyncStatus(contract.StatusFailedAbnormalExit)
)

var (
	ErrSyncAlreadyRunning   = errors.New("sync engine already has an active run")
	ErrSyncRunNotPrepared   = errors.New("sync run was not prepared")
	ErrSyncRunNotPersistent = errors.New("sync run is not persistent")
	ErrSyncRunNotActive     = errors.New("sync run is not active")
	ErrSyncShuttingDown     = errors.New("sync engine is shutting down")
)

type ManualRecoveryNotice struct {
	OriginalRunID string
	FormName      string
	Reason        string
	// IsNew 标记该通报本次是否首次入库（重复启动不再打日志，见 RecoverPendingAbnormalRuns）
	IsNew bool
}

type RecoveryPlan struct {
	OriginalRunID string
	RunID         string
	SyncType      string
	Forms         []string
	Notices       []ManualRecoveryNotice
}

type SyncResult struct {
	RunID        string     `json:"run_id"`
	Status       SyncStatus `json:"status"`
	Message      string     `json:"message"`
	StartTime    time.Time  `json:"start_time"`
	EndTime      time.Time  `json:"end_time"`
	DurationSec  float64    `json:"duration_seconds"`
	TotalRecords int        `json:"total_records"`
	FormStats    []FormStat `json:"form_stats"`
	DryRun       bool       `json:"dry_run"`
}

// StatusSnapshot is an atomic status view for one run.
type StatusSnapshot struct {
	RunID       string
	Status      SyncStatus
	Message     string
	Progress    int
	CurrentForm string
	Elapsed     float64
	StartedAt   time.Time
	FormStats   []FormStat
}

type FormStat struct {
	FormName      string     `json:"form_name"`
	TableName     string     `json:"table_name"`
	FetchedCount  int        `json:"fetched_count"`
	InsertedCount int        `json:"inserted_count"`
	UpdatedCount  int        `json:"updated_count"`
	ErrorCount    int        `json:"error_count"`
	Status        SyncStatus `json:"status"`
	DurationSec   float64    `json:"duration_seconds"`
	Error         string     `json:"error,omitempty"`
}

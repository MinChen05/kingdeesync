package contract

import "testing"

// 锁定错误码与状态的 wire 值。这些取值已与 docs/openapi.yaml 及前端消费方一致，
// 任何改动都属于破坏性契约变更，必须经本测试失败来显性暴露
// （原因：i5 之前 routes 散落字面量、Code* 常量与线上取值双轨并存，
// main.go webhook 分支的 "abnormal_exit" 拼写漂移即为此类已发生的缺陷；
// 常量化后仍需防止常量值本身被误改）。
func TestErrorCodeWireValues(t *testing.T) {
	cases := map[string]string{
		CodeInvalidRequest:    "INVALID_REQUEST",
		CodeInvalidParams:     "INVALID_PARAMS",
		CodeNotFound:          "NOT_FOUND",
		CodeInternalError:     "INTERNAL_ERROR",
		CodeNotImplemented:    "NOT_IMPLEMENTED",
		CodeShuttingDown:      "SHUTTING_DOWN",
		CodeDBError:           "DB_ERROR",
		CodeDBNotInitialized:  "DB_NOT_INITIALIZED",
		CodeDBNotAvailable:    "DB_NOT_AVAILABLE",
		CodeAlreadyRunning:    "ALREADY_RUNNING",
		CodeNotActive:         "NOT_ACTIVE",
		CodeRunNotFound:       "RUN_NOT_FOUND",
		CodeNoFailedForms:     "NO_FAILED_FORMS",
		CodeInvalidFormName:   "INVALID_FORM_NAME",
		CodeSyncEngineNotInit: "SYNC_ENGINE_NOT_INITIALIZED",
		CodeGrantQueueBusy:    "TARGET_DB_GRANT_QUEUE_BUSY",
		CodeReservationFailed: "RESERVATION_FAILED",
		CodeSnapshotNotFound:  "SNAPSHOT_NOT_FOUND",
		CodeScheduleNotFound:  "SCHEDULE_NOT_FOUND",
	}
	for got, want := range cases {
		if got != want {
			t.Errorf("错误码 wire 值漂移: got %q want %q", got, want)
		}
	}
}

func TestSyncStatusWireValues(t *testing.T) {
	cases := map[SyncStatus]string{
		StatusRunning:            "running",
		StatusStopping:           "stopping",
		StatusSuccess:            "success",
		StatusPartial:            "partial",
		StatusFailed:             "failed",
		StatusStopped:            "stopped",
		StatusFailedAbnormalExit: "failed_abnormal_exit",
	}
	for got, want := range cases {
		if string(got) != want {
			t.Errorf("状态 wire 值漂移: got %q want %q", string(got), want)
		}
	}
}

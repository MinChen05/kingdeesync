# 架构审阅修复文档（第二轮 · 2026-11-26）

> **基线**：分支 `fix/snapshot-truncate-fail-fast` @ `819f8e4`。
> 本文档是第二轮架构审阅的可执行修复清单，与首轮《架构审阅-行动清单》（`原型/架构审阅-行动清单.html`）互补：首轮已立项且未完成的条目在 §4 登记状态，本文 §2 只收录**本轮新增**问题。
> 全部证据锚点均为 2026-11-26 在开发/生产主机（192.169.0.194）实测核验，非推断。

## 0. 验证基线（本轮实测）

| 检查 | 结果 |
|---|---|
| `go vet ./...` | 0 问题 |
| `go test ./...` | 15 包 ok，0 FAIL（dashboard/datasource/task 无测试文件） |
| `pnpm test`（apps/web） | 115/115 通过，19 个测试文件（首轮 Q5 `[待确认]` 就此闭环） |
| CI（`.github/workflows/go-react.yml`） | gofmt + vet + race 测试 + tsc + vitest + 生产构建，六门齐备 |

## 1. 修复项总览

| 编号 | 级别 | 标题 | 预估 | 前置 | 状态 |
|---|---|---|---|---|---|
| F1 | 🔴 高 | Quadlet 端口绑定收紧 + nginx 访问控制 | 0.5h（+审批） | 澄清 Q-A | ✅ 端口绑定已交付 @ce2ef63（生产已改并验证回环绑定）；nginx ACL 待 Q-A |
| F2 | 🔴 高 | 孤儿清理防线：删除或接回，二选一 | 删除 0.5 天 / 接回 2-3 天 | 澄清 Q-B | ✅ 路线 A 已交付 @039fdbf（代码考古推翻 Q-B 前提：两条活路径已在生产承担孤儿清理，死实现连同审批流删除，CONTEXT.md 同步纠偏） |
| F3 | 🟡 中 | Quadlet 单元收编入仓库并纳入守护测试 | 0.5 天 | F1 定稿后 | ✅ 已交付 @ce2ef63（`deploy/quadlet/` + 守护测试 7 检全过） |
| F4 | ~~🟡 中~~ | ~~状态库快照与调试脚本出库~~ | — | ❌ 复核证伪，撤回（见 F4′） | ❌ 撤回 @9a954f4 |
| F5 | 🟡 中 | `/metrics` 指标端点（run 时长 vs 预算、熔断、限流） | 1 天 | 无 | ✅ 已交付 @e973568，@c9d0ca3 修 web prepare 镜像兼容；@16:05 发布 release-20261126-160505，16:30 全量已验证指标落数 |
| F6 | 🟢 低 | ADR-0008「单副本运行形态与伸缩边界」 | 1h | 无 | ✅ 已交付 @10103b7 |
| F7 | 🟢 低 | 工作树卫生（.mimosa / 原型页归档策略） | 0.5h | 无 | ✅ 已交付 @9a954f4 |

---

## 2. 修复项详情（本轮新增）

### F1 🔴 收紧发布端口绑定，补齐访问控制

**问题**：README.md:318 声明"管理台未内置用户认证与权限体系，应部署在可信内网，或置于带认证的反向代理之后"。实查生产机两条补偿控制**均不成立**：

- `/etc/containers/systemd/kingdee-sync.pod`：`PublishPort=8000:8000`、`PublishPort=8001:80`，无 `127.0.0.1:` 前缀 → 监听全网卡；
- Go API 端口 `8000` 被直接发布，**完全绕过 nginx**，"反向代理"防线对 API 不存在；
- `deploy/docker/nginx.conf` 无任何 `allow/deny`、auth 配置。

**影响面**：可触发全量同步、回滚配置快照、执行归档维护（`/api/v1/system/archive`、`config/snapshots/:id/rollback`）；服务端 ini 存有金蝶账套凭据。

**修复步骤**：

1. `kingdee-sync.pod` 改为：
   ```ini
   PublishPort=127.0.0.1:8000:8000
   PublishPort=8001:80
   ```
   若 8000 仅用于 nginx 反代，优先方案是**不发布 8000**，Pod 内 nginx 经容器网络直连 api:8000（现有 nginx.conf `proxy_pass http://127.0.0.1:8000` 需同步改为服务名）。
2. 如确有本机运维经 8000 直连的需求，改为 `127.0.0.1:` 前缀即可，nginx 侧不变。
3. nginx:8001 增加访问控制（按澄清 Q-A 结论择一）：`allow <办公网段>; deny all;` 或 basic auth。
4. `systemctl --user daemon-reload && systemctl --user restart kingdee-sync-pod.service` 前先核对发布链的既有守护口径（参见 `d5b2e4c`：restart 与前置校验必须连同 Pod 单元，避免 Dependency failed 停摆）。

**验证**：`ss -tlnp | grep -E '8000|8001'` 确认绑定地址；从异机 `curl http://<host>:8000/health` 应失败（若选择停发 8000）；前端页面与调度轮回归正常。

**回滚**：单元文件还原 + daemon-reload + restart，秒级。

---

### F2 🔴 孤儿清理防线：消除"文档背书、代码悬空"

**问题**：ADR-0003 整套孤儿清理安全设计（安全评估三态、完整性门控、安全帽）在生产链路**零执行点**，但 `CONTEXT.md` 术语表将其列为现行机制：

- `SQLServerWriter.ReconcileOrphans`（`orphan_reconcile.go:50`）：仅 `orphan_reconcile_integration_test.go` 调用；
- `SyncEngine.deleteOrphanedWithSnapshot`（`engine.go:2171`）：**零调用点**（实测 grep，排除定义行后为空）；
- 对应 issue #8（"两套实现均无生产调用点"）。

风险不是死代码本身，而是后续维护者基于文档假设"孤儿有人管"，实际目标库孤儿无声累积。

**路线 A（推荐先行评估）：删除**
1. 删除 `deleteOrphanedWithSnapshot`；`ReconcileOrphans` 及其安全阀实现若一并下线，则同删 `orphan_reconcile.go`、`orphan_safety.go` 与对应测试；若保留 ADR-0003 设计资产待复活，可将实现留档于 ADR 附注而非源码。
2. 改写 `CONTEXT.md` 术语表：孤儿条目改标"（未启用，见 issue #8）"，从"应避免的说法"表同步校准。
3. `go test ./...` 全绿 + 编译期确认无残留引用。

**路线 B：接回生产**
1. 在 runSync 终态裁决前为游标表单接入 `ReconcileOrphans`，前置 `isWriteComplete` 门控（该纯函数已在，`engine.go:1862`）。
2. 安全帽与 `go_orphan_delete_approvals` 审批流（状态库表已存在）走通，Web 端补审批入口。
3. 先 dry-run 观察一周孤儿量再放开删除。

**决策依据（澄清 Q-B）**：先量化目标库现状孤儿规模：按游标表单逐张对比金蝶源侧计数 vs 目标计数，决定删除（无孤儿诉求）还是接回（有真实脏数据痛点）。

**执行结果（2026-11-26，路线 A @039fdbf）**：Q-B 量化在执行前被代码考古取代——原审查遗漏了两条**已在生产运行**的孤儿清理活路径：

1. **游标域**：`engine.go` 在 `syncType=="full" && !dryRun && !resumed` 且配置主键时挂载 `sourceKeyCollector`（`cursor_orphan.go`），全量分页时把源侧 PK 累积进 staging 表，收尾 `ReconcileAndDelete` 反连接删除，内置三重门禁：完整性（`fetched==0` 或 `written!=fetched` 拒删）、staged 计数对账（`stagedCount==fetched`）、10% 比例安全帽（`orphanCount*10 > targetCount` 拒删报错）。
2. **快照域**：`engine.go` 快照替换路径经 `deleteOrphanedWithSnapshot` → `SnapshotManager.DeleteOrphaned`（`snapshot.go`），以快照状态机 `Validated` 为删除前置门禁，且 fetched==written 完整性在更早阶段强制。

即：ADR-0003 的安全意图（完整性门控 + 安全帽）在活路径中均已存在，仅"三态审批流"一项被简化为"超限直接拒删、留人工核查"。据此死实现 `orphan_reconcile.go`（`ReconcileOrphans`+`DeleteKeys`）、`orphan_safety.go`（`EvaluateOrphanDelete` 三态）与 `OrphanDeleteApproval` 审批模型整体删除（净 -448 行）；被活代码引用的 staging 原语原样迁至 `source_key_staging.go`。生产 SQLite 中既有 `go_orphan_delete_approvals` 表（0 行）保留不删，AutoMigrate 不再为新库建该表。`go vet` / `go build` / `go test ./...` 16 包全绿。路线 A 为纯死代码移除，生产无需重发布。

---

### F3 🟡 Quadlet 单元收编入仓库

**问题**：生产运行拓扑在 `/etc/containers/systemd/`（`kingdee-sync.pod` / `kingdee-sync-api.container` / `kingdee-sync-web.container`），仓库内只有已退役语义的 `deploy/docker/compose.yaml`。端口策略、依赖顺序、重启策略不可审阅、不可回滚、CI 不可断言。首轮 Q4（ADR-0005 未增补 Quadlet 演进）与本项同根。

**修复步骤**：
1. 新建 `deploy/quadlet/`，从生产机原样收编三个单元文件（F1 修改后的最终版）。
2. 新增守护测试（沿用 `build-and-run.test.sh` 模式）：断言 `PublishPort` 必须带 `127.0.0.1:` 前缀或白名单端口；断言发布脚本 restart 链覆盖 Pod 单元（`d5b2e4c` 已有先例）。
3. `deploy/docker/compose.yaml` 标注"仅本地开发"或删除，避免双真相源。
4. ADR-0005 增补 Quadlet 决策（回应首轮 Q4），或新开 ADR-0008 承载（与 F6 合并考虑）。

**验证**：守护测试进入 CI；生产机单元文件与仓库版本 diff 为空。

---

### F4′ ❌ 撤回（原 F4"状态库快照与调试脚本出库"系误报）

**原结论**：称 `apps/server/go_state.db` 与 `compare_inv*.py` 被 git 跟踪，与 ADR-0002 权威源叙事冲突。

**复核证据（2026-11-26 修复执行时实测）**：

- `git log --all -- <三文件>` 零命中 → 从未进入任何历史提交；
- `git ls-files apps/server | grep -cE 'go_state|compare_inv'` = 0 → 当前未跟踪；
- `git check-ignore -v` 显示 `go_state.db`（.gitignore:48 前缀）、`apps/server/*.py`（:86）、`usage_log.jsonl`（:100）均已覆盖。

**误报根因**：侦察命令用分号拼接了 `git ls-files | grep` 与 `git check-ignore`，两段输出粘连，把 check-ignore 的"命中忽略"误读为"被跟踪"。

**结论**：仓库无伪权威副本，ADR-0002 叙事与仓库事实一致，本项无需任何动作。原报告 M-B 同步作废。

---

### F5 🟡 `/metrics` 指标端点

**问题**：无 metrics 面。核心健康信号（run 时长 vs `resolveFormBudget` 预算、gobreaker 熔断开合、金蝶 50 QPS 限流水位、stale-run 恢复次数）只能经看板页面与 webhook 事后获知；uptime-kuma 仅能证明 HTTP 存活。对受 cron 时间窗约束的同步系统，"窗口跑不完"目前只能在事后发现。

**修复步骤**：
1. 引入 `prometheus/client_golang`，挂 `GET /metrics`（同 F1 逻辑：仅本机/内网抓取，不对外发布）。
2. 首批指标（复用既有数据，不新增采集逻辑）：
   - `kingdee_sync_run_duration_seconds{form}` 直方图 vs `kingdee_sync_form_budget_seconds{form}`；
   - `kingdee_sync_circuit_state{name}`（gobreaker 已有状态回调面）；
   - `kingdee_sync_kingdee_rate_limit_events_total`（ratelimit 包拒绝/等待计数）;
   - `kingdee_sync_stale_recovery_total`。
3. uptime-kuma 增加 metrics 抓取项或后续接 Prometheus（按运维现状择小）。

**验证**：本地 `curl :8000/metrics` 出指标；一次 dry-run 后 run 直方图有样本；`go test ./...` 绿。

---

### F6 🟢 ADR-0008：单副本运行形态与伸缩边界

**内容要点**：SQLite 单写（状态库文件锁）+ `beginRun` 进程内单飞（`engine.go:369`，`e.active` 互斥）+ 单副本 Pod 部署，共同构成**明确的伸缩天花板**：双实例必脑裂、水平扩容不支持。22 张表单规模下此为正确选型；写成 ADR 是为阻止"顺手加从节点/多副本"式误演进。同时登记既有缓解：`TARGET_DB_GRANT_QUEUE_BUSY` 409 排队、`RejectNewRuns` 优雅停机。

---

### F7 🟢 工作树卫生

- `.mimosa/`（根 + apps/server + apps/web 三层）未跟踪噪声 → `.gitignore` 补 `.mimosa/`（已随本批执行）；
- 根目录 `go_state.db` 与 `usage_log.jsonl`：实测已被 ignore 覆盖（F4′），无需动作；
- `原型/架构审阅-行动清单.html` 为**未跟踪**的本机审阅产物（localStorage 记账）——不入 git 是合理选择，是否归档出仓库由用户决定，本轮不动。

---

## 3. 待澄清 / 需拍板

| 编号 | 问题 | 影响 |
|---|---|---|
| Q-A | 192.169.0.194 所在网络是否已有网络层 ACL / 是否仅运维可达？ | 决定 F1 紧迫度：无 ACL → 当日执行；有 ACL → F1 降为纵深加固，但仍建议做（文档宣称与事实需一致） |
| Q-B | ~~目标库游标表单现状孤儿规模？~~ | ✅ 已消解：代码考古确认两条活路径（`cursor_orphan.go:ReconcileAndDelete` / `snapshot.go:DeleteOrphaned`）已在生产承担孤儿清理并自带安全帽，F2 据此走路线 A @039fdbf |
| Q-C | 首轮遗留：Q1 antd 6 与 AGENTS.md「Ant Design 5」基准矛盾；Q3 openapi 手工维护终态 | 首轮清单原样待拍板 |
| Q-D | ADR-0007 真实实例原子性验证：是否安排专用 SQL Server 测试实例（`MSSQL_INTEGRATION=1`）？ | `snapshot_replace_integration_test.go` 已就位，只欠实例 |

## 4. 首轮清单遗留项状态（本轮实测复核，不在本文重复实施细节）

| 首轮项 | 状态 | 备注 |
|---|---|---|
| H1 TRUNCATE fail-fast | ✅ 已交付 `ceed12d` | 真实实例验证待 Q-D |
| H2 webhook 状态拼写 | ✅ 已交付 `819f8e4` | `codes_test.go` 锁 wire 值 |
| M2 状态/错误码并轨 | ✅ 已交付 `819f8e4` | |
| M4 git 钩子 / lint 门禁 | ✅ 已交付 `c481ac1` | |
| H3 runSync 拆分（现 716 行） | ⏳ 未动 | 维持"特征测试先行"策略：先锁终态裁决与停止路径，再拆「表单执行器 + 轮收敛器」 |
| M1 routes 业务下沉 | 🔶 半程 | 吞错 DELETE 已改日志可见（`runs.go` goroutine 内 `db.Create` 失败已 log）；`config → gormdb` 反向依赖仍在（`config.go:22/429`）；完整下沉挂 issue #10 |
| M3 generated-api 真生成 | ⏳ 未动 | `generated-api.ts` 仍手写冒充生成；`v1.ts` 残留 4 处 `as any`（本轮实测） |
| M6 overview 缓存键统一 | ⏳ 未动 | 三个 queryKey 竞态结论沿用首轮 |

## 5. 建议执行顺序

1. **今天**：F1（10 分钟改绑定 + 重启，先口头确认 Q-A）→ ~~F4~~（F4′ 证伪撤回）。✅ 已完成 @ce2ef63 / @9a954f4
2. **本周**：F2 路线 A ✅ @039fdbf（Q-B 被考古消解，死实现移除+文档纠偏）→ F3 收编 Quadlet ✅ @ce2ef63 → F6 ADR ✅ @10103b7。
3. **随迭代**：F5 指标 ✅ @e973568（已于 16:05 发布并验证）、F7 卫生 ✅ @9a954f4、首轮 H3/M3/M1/M6 按原排期推进。

> 本文档由第二轮架构审阅产生；执行任何一项后请回填「状态」列（待办 / 进行中 / 已交付 @commit），供第三轮审阅对照。

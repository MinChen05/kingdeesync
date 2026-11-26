# Quadlet 运行单元（生产拓扑权威源）

本目录是生产运行拓扑的**版本控制权威源**：Pod 与容器单元的端口、挂载、环境、
监护策略以此为准，宿主机 `/etc/containers/systemd/` 中的单元必须与本目录一致。

（原因：2026-11-26 架构审阅发现生产 Quadlet 单元只存在于宿主机，端口绑定、
依赖顺序、重启策略不可审阅、不可回滚、CI 不可断言——"当前架构可断言链"
在此断裂。收编后由 `quadlet.test.sh` 在 CI 与发布前双向锁定。）

## 单元清单

| 文件 | 作用 |
|---|---|
| `kingdee-sync.pod` | Pod 与端口发布。API 仅 `127.0.0.1:8000`（管理台无认证，对外唯一入口为 web:8001） |
| `kingdee-sync-api.container` | Go API 容器：配置/种子/日志/状态库挂载与运行环境 |
| `kingdee-sync-web.container` | nginx 前端容器（Pod 共享网络内直连 api:8000） |

## 变更与同步流程

1. 在本目录修改单元文件，跑 `bash quadlet.test.sh` 全绿；
2. 同步到宿主机并重建：

   ```bash
   sudo cp deploy/quadlet/kingdee-sync.* /etc/containers/systemd/
   sudo systemctl daemon-reload
   sudo systemctl restart kingdee-sync-pod.service kingdee-sync-api.service kingdee-sync-web.service
   ```

   或直接走 `deploy/scripts/build-and-run.sh`（restart 链已连同 Pod 单元，
   见 ADR-0005 与 2026-11-13 停摆教训）。

3. 验证绑定：`ss -tlnp | grep -E ':8000|:8001'` —— 8000 只允许出现在 127.0.0.1。

## 端口策略（勿回退）

- `127.0.0.1:8000:8000` — API 仅回环。宿主机健康检查、uptime-kuma（host 网络）经
  127.0.0.1 探活不受影响。
- `8001:80` — 管理台唯一对外入口（nginx）。若后续接入认证反代或 IP 白名单，
  在 `deploy/docker/nginx.conf` 实施，不改本目录的发布策略。

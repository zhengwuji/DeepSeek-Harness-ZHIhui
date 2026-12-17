# dsh-commander (v2.4.0)

DSH Desktop 本地远程指挥中心插件：为外部 AI 客户端提供本机 `127.0.0.1` + Bearer Token HTTP/SSE 桥接，并在 DSH 左侧栏提供 4-Tab「指挥中心」调度台。

## 核心能力
- 接单主模型选择、快捷槽位、角色路由、备用链与模型健康度断路器
- 自动验收门禁（Windows 原生兼容 `&&` 与超时进程树回收）
- 远程审批闭环（`input-required` 远程批准/拒绝/回复）
- Unified Diff 补丁直出、单文件粒度回滚与检查点自动 GC
- SSE 实时日志流与轻量轮询（页面隐藏自动暂停）
- 项目 / 工作区级 Profile（支持 `.dsh-commander.json`）
- 同仓库 Git Worktree 隔离并行派单
- 防烧额度熔断、模型单价费用估算、无打扰桌面通知与外部客户端一键接入

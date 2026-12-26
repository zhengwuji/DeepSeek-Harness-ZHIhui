# DeepSeek-Harness 指挥中心 (`dsh-commander` v12)

让外部 AI（Antigravity、Claude Code、Codex、Cursor、Windsurf 等）通过本机安全桥接（`127.0.0.1` + Bearer Token）直接指挥你的 **DSH Desktop**，严格使用你在 DSH 界面里手动选好的 AI 模型干活，并固化全链路自动化验收、远程审批、防偷停、防烧额度与无打扰安全保障。

> 面向外部 AI Agent 的完整接入手册与工具速查见：[AI使用教程.md](AI使用教程.md)。

## 核心功能清单（v12）

1. **手动选定接单模型 + 快捷槽位（最多 8 个）+ 角色自动路由**：支持按提供方筛选、关键词秒搜、视觉标记（`[图]`）及推理强度；可选绑定「常规编码 / 视觉识图 / 疑难深思」角色模型（带截图自动切视觉模型、返工/验收失败自动升级深思模型）。
2. **主/备模型自动故障切换链 + 模型健康度断路器**：主模型遇 `403/429/5xx`/限流/超时自动切备用模型续跑，并将异常模型自动置入短时冷却（默认 240s），新单直接绕行健康模型，支持面板与 `dsh_model_health` 手动复位。
3. **自动验收门禁（Auto-Verify Gate，Windows 原生兼容 `&&`）**：派单可传 `verifyCommand`（或在项目 Profile/全局默认中配置），DSH 完工后后台无打扰执行构建/单测，超时清理整棵进程树防孤儿进程，失败自动把真实报错打回 DSH 修复（最多 5 轮）。
4. **远程审批应答闭环（`dsh_respond_input` + 面板紧急审批卡）**：当 DSH 停在 `input-required` 等待工具权限或提问时，支持由指挥 AI 或用户在面板一键批准/拒绝/回复，彻底打通无人值守。
5. **Unified Diff 审阅 + 单文件粒度回滚 + 检查点自动 GC**：支持 Git（含中文路径与子目录精确映射）与非 Git 目录检查点；`dsh_get_diff` 直接输出带截断保护的补丁供审核；`dsh_rollback_task` 支持全量或按 `files` 单文件精准回滚；内置按份数/容量上限自动垃圾回收。
6. **SSE 实时日志流 + MCP `notifications/progress` / `cancelled`**：暴露 `/v1/session/:id/stream` 实时事件流，MCP 等待支持实时进度上报与取消中断，面板支持展开每个任务的实时工具日志流。
7. **项目 / 工作区级 Profile（含 `.dsh-commander.json`）**：按目录或工作区绑定独立的 `verifyCommand`、角色模型、权限预设与预算上限，也支持在项目根目录放置 `.dsh-commander.json` 自动生效。
8. **单任务防烧额度熔断 + 费用估算看板**：支持最大 Token / 轮次 / 耗时熔断（含后台周期巡检）与自定义各模型单价，统计看板展示今日/7天派单数、Token、估算费用、验收通过率与防偷停统计。
9. **同目录防冲突串行锁 + 跨项目并发 + 同仓库 Git Worktree 隔离并行**：同目录自动串行加锁（含 `wait:false` 后台持锁防踩踏）；`dsh_dispatch_batch` 支持 `isolateWorktree: true`、`requireIsolation: true`（严格隔离，创建失败不回退原目录）、`async: true`（配合 `dsh_get_batch` / `dsh_cancel_batch` 查询与取消整批）。
10. **4-Tab 零构建指挥台 + 跨平台安全通知 + 外部客户端一键接入**：重构为「控制台总览 / 任务监控 / 模型与路由 / 项目与高级」4 个 Tab，支持 SSE 实时流（含轮询降级）、模型/项目柱状图、报告导出（JSON/Markdown）、队列暂停/恢复与优先级、搜索筛选与批量删除、崩溃恢复与插件更新提示条；内置一键健康自测派单；Windows Toast 支持 Base64 防注入与 `clickUrl` 协议回调（并兼容 macOS/Linux）；自动探测并备份写入 Claude Code / Cursor / Windsurf / Codex / VS Code Cline / Roo Code / OpenCode 的 MCP 配置。
11. **Worktree 元数据持久化与一键预演/合并（`dsh_merge_worktree`）**：独立 sidecar 与 `worktrees.json` 持久化，重启后仍可安全清理与合并；支持 `dryRun` 冲突预演、`autoCommit`、冲突自动 `merge --abort` 与一键合并清理闭环。
12. **任务模板 CRUD、断路器半开探测与智能验收摘要**：内置并支持自定义任务模板（`dsh_manage_templates`）；断路器升级 `closed/open/half-open` 单探测、指数退避、`Retry-After` 与磁盘持久化（重启不失忆）；验收日志改为首段+关键报错+尾段智能摘要；内置主流模型参考价与 Prompt Cache 分层计费；安装脚本支持备份自动轮转（保留 5 份）与 `--rollback` 一键回滚。
13. **任务 DAG 依赖编排、远程 Webhook 推送与变更安全护栏**：`dsh_dispatch_batch` 支持 `id` + `dependsOn` 拓扑编排、防环校验、上游摘要注入、未完成/等待审批自动暂停下游（`allowOnFailure` 仅允许越过明确失败）；支持单任务 `requestKey` 幂等重试复用与 `dsh_preview_dispatch` 只读配置预览；远程推送支持通用 Webhook / 飞书 / 钉钉 / 企业微信 / Telegram；支持分层验收（`fastVerifyCommand` → `fullVerifyCommand`）与禁改路径/文件数上限护栏（`warn`/`block`）。
14. **冷归档分块翻页检索、非 Git 快照去重、任务时间轴与一键沉淀**：超出 50 条热列表的历史任务自动追加归档至 `tasks-archive.jsonl` 并支持异步尾部按块游标翻页检索（`dsh_search_archive`，兼容跨块中文 UTF-8、CRLF 与快照边界）；非 Git 检查点支持 `.dshignore` 忽略与 `_blobs/` 内容哈希去重（GC 自动回收孤立 blob）；任务卡片内置阶段耗时时间轴瀑布条，并支持一键沉淀为模板 / 项目 Profile / `.dsh-commander.json`（`dsh_promote_task`）。
15. **跨客户端独立运行、双端显式交接与只读隧道隔离（方案 C）**：DSH 插件随启动释放权威 `runtime/mcp-server.mjs` 与只读 `runtime/mcp-readonly.mjs`（不再依赖 `.gemini` 路径），调用端上报 `x-dsh-caller` / 版本 / 哈希以识别旧进程；安装器缺入口拒写并支持 4 级诊断（`scripts/doctor.mjs` / `dsh_doctor`）；审批强校验 `pendingInput`/`requestId` 并禁用文本兜底伪批准；同会话共享唯一监控循环防重复催办验收；断路器半开探针绑定 `probeToken` + TTL 防永久卡死；服务端按 `commander` / `readonly` scoped token 强校验路由白名单与 `Origin`，支持显式任务移交（`dsh_handoff_session`）；提供默认关闭的 ChatGPT Secure MCP Tunnel 只读启动器（`scripts/tunnel-readonly.mjs`）。
16. **跨客户端可见的「DSH 指挥中心」界面**：新增 Antigravity 原生侧边栏 UI 插件（`sidecars/panel`，出现在右上角「插件」下拉菜单中，DSH 离线也可做 4 级自检与一键写入 Codex/Claude 等配置）与本机通用 Web 指挥台（`GET /ui`，可通过 `node scripts/open-ui.mjs` 一键在浏览器打开，共用同一份零依赖 `dashboard.html`）。

## 目录结构

```text
DeepSeek-Harness指挥中心/
├── dsh-plugin/                      # DSH Desktop 插件源码（Cordis 宿主 + 浏览器 4-Tab 指挥中心）
│   ├── package.json
│   ├── index.js                     # Cordis 宿主插件入口（事件总线 + 后台防偷停监工）
│   ├── cordis.patch.yml
│   ├── icon.svg
│   ├── lib/
│   │   ├── store.js                 # 防抖原子持久化、配置/Profile/统计与费用估算
│   │   ├── checkpoint.js            # Git/非Git检查点、Unified Diff、单文件回滚与自动 GC
│   │   ├── circuit-breaker.js       # 模型健康度断路器与冷却排序
│   │   ├── worktree-manager.js      # 同仓库 Git Worktree 隔离并行管理器
│   │   ├── verify-gate.js           # 跨平台无打扰验收执行器（兼容 && + 进程树回收）
│   │   ├── notifier.js              # 不抢焦点 Windows Toast 通知（Base64 防注入 + 节流）
│   │   ├── client-installer.js      # 外部 AI 客户端自动探测与安全配置写入
│   │   ├── dsh-adapter.js           # 调度核心（并发锁/路由/审批/SSE/验收/熔断）
│   │   ├── bridge-server.js         # 本机 127.0.0.1 鉴权 HTTP & SSE 桥接（/v1/*）
│   │   ├── panel-routes.js          # DSH UI 面板路由（/api/dsh-commander.*）
│   │   └── client.js                # 零构建 4-Tab 前端界面
│   └── scripts/
│       └── install-to-dsh.mjs       # 进程检测、备份并安装到 DSH Desktop .generations
├── antigravity-plugin/              # Antigravity 插件与通用 MCP Server 源码
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── assets/logo.svg
│   ├── server/mcp-server.mjs        # 零依赖 MCP stdio 服务（36 个工具 + progress/cancel）
│   ├── rules/AGENTS.md
│   └── skills/dsh-commander/SKILL.md
├── tests/                           # 零依赖 node:test 单元测试与端到端集成测试
├── scripts/
│   └── install-all.mjs              # 一键备份并同步安装 Antigravity 插件与 DSH 插件
└── README.md
```

## 测试与安装

1. 运行完整自动化测试套件（零依赖）：
   ```powershell
   node --test tests/*.test.mjs
   ```
2. 仅同步 Antigravity 插件（无需关闭 DSH Desktop）：
   ```powershell
   node scripts/install-all.mjs --antigravity-only
   ```
3. 完整更新 DSH 插件 + Antigravity 插件（先退出 DSH Desktop 再执行）：
   ```powershell
   node scripts/install-all.mjs
   ```

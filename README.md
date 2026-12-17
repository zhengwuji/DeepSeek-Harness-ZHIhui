# DeepSeek-Harness 指挥中心 (`dsh-commander` v2.2.0)

让外部 AI（Antigravity、Claude Code、Codex、Cursor、Windsurf 等）通过本机安全桥接（`127.0.0.1` + Bearer Token）直接指挥你的 **DSH Desktop**，严格使用你在 DSH 界面里手动选好的 AI 模型干活，并固化全链路自动化验收、防偷停、防烧额度与无打扰安全保障。

## 核心功能清单（v2.2.0）

1. **手动选定接单模型 + 常用快捷槽位（最多 8 个） + 角色自动路由**：支持按提供方筛选、关键词秒搜、视觉标记（`[图]`）及推理强度；可选绑定「常规编码 / 视觉识图 / 疑难深思」角色模型（带截图自动切视觉模型、返工/验收失败自动升级深思模型）。
2. **主/备模型自动故障切换链（最多 3 个备用）**：主模型遇 `403` / `429` / `5xx` / 限流 / 超时自动切备用模型续跑，支持中途手动 `dsh_switch_model`。
3. **自动验收门禁（Auto-Verify Gate）**：派单可传 `verifyCommand`（或在面板配默认命令），DSH 完工后后台无打扰执行构建/单测，失败自动把真实报错日志直接打回给 DSH 修复（最多 5 轮），通过后再交指挥 AI 深度审核；也支持 `dsh_verify_task` 单独触发。
4. **单任务防烧额度熔断 + 今日/7天统计看板**：支持单任务最大 Token / 最大轮次 / 最长耗时熔断（超限自动中止并通知指挥 AI），并在面板展示派单数、Token 消耗、验收通过率与防偷停续推统计（`dsh_get_stats`）。
5. **同目录防冲突串行排队 + 跨项目多任务并行（`dsh_dispatch_batch`）**：同 `cwd` 自动串行加锁防文件覆盖，不同 `cwd` 支持并发执行（可配最大并发数 1–6）。
6. **截图/图片附件直接透传**：支持 `images` 参数直传本地参考图给支持视觉的模型，纯文本模型自动优雅降级。
7. **派单前自动检查点 + 改动 Diff 摘要 + 一键回滚**：自动适配 Git 仓库与非 Git 目录（`dsh_get_changes` / `dsh_rollback_task`）。
8. **防中途偷停自动续推监工 + 防卡死看门狗**：自动识别 DSH 提前停步或反问“是否继续”并自动催干完（`dsh_nudge_session`），超时无响应自动标红告警。
9. **不抢焦点 Windows 桌面横幅通知**：完工 / 疑似卡死 / 等待确认 / 预算熔断 / 验收失败时静默桌面提醒，绝不抢鼠键与当前窗口焦点。
10. **外部 AI 客户端自动探测与一键写入 MCP 配置**：自动检测 Claude Code / Cursor / Windsurf / Codex 接入状态，自动备份旧配置并一键安全写入 MCP 配置。

## 目录结构

```text
DeepSeek-Harness-ZHIhui/
├── dsh-plugin/                  # DSH Desktop 插件源码（Cordis 宿主 + 浏览器「指挥中心」界面）
│   ├── package.json
│   ├── index.js                 # Cordis 宿主插件入口（事件监听 + 后台自动续推监工）
│   ├── cordis.patch.yml
│   ├── icon.svg
│   ├── lib\
│   │   ├── store.js             # 持久化配置、收藏/备用模型、默认提示词与任务记录
│   │   ├── checkpoint.js        # Git / 非 Git 检查点、Diff 摘要与一键回滚引擎
│   │   ├── dsh-adapter.js       # 对接 DSH 原生服务（模型/故障切换/图片透传/续推/看门狗）
│   │   ├── bridge-server.js     # 本机 127.0.0.1 鉴权 HTTP 桥接（/v1/*）
│   │   ├── panel-routes.js      # DSH UI 面板路由（/api/dsh-commander.*）
│   │   └── client.js            # 零构建前端界面（左侧栏「指挥中心」+ 插件页卡片）
│   └── scripts\
│       └── install-to-dsh.mjs   # 备份并安装到 DSH Desktop .generations
├── antigravity-plugin\          # Antigravity 插件与通用 MCP Server 源码
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── assets\logo.svg
│   ├── server\mcp-server.mjs    # 零依赖 MCP stdio 服务（12 个工具 + initialize.instructions + prompts）
│   ├── rules\AGENTS.md
│   └── skills\dsh-commander\SKILL.md
├── scripts\
│   └── install-all.mjs          # 一键同步安装 Antigravity 插件与 DSH 插件
└── README.md
```

## 快速更新与安装

1. 仅同步 Antigravity 插件（无需关闭 DSH Desktop）：
   ```powershell
   node scripts/install-all.mjs --antigravity-only
   ```
2. 完整更新 DSH 插件 + Antigravity 插件（先完全退出 DSH Desktop，再执行，然后重新打开 DSH Desktop）：
   ```powershell
   node scripts/install-all.mjs
   ```

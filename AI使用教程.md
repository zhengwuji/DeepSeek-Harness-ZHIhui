# DSH Commander (`dsh-commander` v12) — AI 协同使用教程

> 本文档面向接入本项目的 **外部 AI 助手 / Agent**（如 Antigravity、Claude Code、Codex、Cursor、Windsurf 或自研 Agent），帮助你快速接入并通过本机安全桥接指挥 **DSH Desktop** 完成开发、验收、审批、审核与交付闭环。

---

## 一、工作原理与接入前置条件

1. **架构简述**：
   - DSH Desktop 内运行的插件 `dsh-commander` 会启动一个仅监听本机回环地址的鉴权 HTTP/SSE 桥接服务（默认 `http://127.0.0.1:19731`，若端口被占用则自动回退到可用端口），并将端口与随机 Bearer Token 写入桥接文件：
     - Windows 默认路径：`%APPDATA%\dsh-desktop\harness\dsh-commander\bridge.json`
     - 可通过环境变量 `DSH_COMMANDER_BRIDGE_FILE` 覆盖该路径。
   - 外部 AI 客户端通过零依赖 MCP stdio 服务（DSH 随升级释放的权威入口 `%APPDATA%\dsh-desktop\harness\dsh-commander\runtime\mcp-server.mjs`，兼容旧版 [`antigravity-plugin/server/mcp-server.mjs`](antigravity-plugin/server/mcp-server.mjs)）连接该桥接，共暴露 **36 个 MCP 工具** 与 **1 个 Prompt（`dsh_commander_workflow`）**；也支持直接读取 `bridge.json` 调用 `/v1/*` HTTP/SSE 接口。
   - **ChatGPT 只读隔离入口**：`runtime\mcp-readonly.mjs` 仅暴露 **3 个脱敏只读工具**，仅读取独立的 `readonly-bridge.json`（默认关闭，需显式配置允许项目），与全权 `bridge.json` 严格隔离。

2. **前提检查**：
   - 确保本机 **DSH Desktop** 已启动且 `dsh-commander` 插件处于启用状态。
   - 若尚未同步/安装插件，可在仓库根目录执行：
     ```powershell
     # 运行全部单元测试与端到端测试
     node --test tests/unit-core.test.mjs tests/e2e-bridge-mcp.test.mjs

     # 仅更新 Antigravity 插件（无需关闭 DSH）
     node scripts/install-all.mjs --antigravity-only

     # 全量安装 DSH 插件 + Antigravity 插件（需先退出 DSH Desktop）
     # ⚠️ 外部 AI 若要帮用户执行安装/重启，必须先查 dsh_status 确认 runningTasks === 0，严禁打断运行中任务
     node scripts/install-all.mjs
     ```
   - **非正常强退后的锁文件排错**：若强杀进程后重开 DSH Desktop 弹窗报错 `profile-in-use: .desktop-profile-use.lock`，先确认后台已无 `DSH Desktop.exe` 及命令行含 `dsh-desktop` 的残留 `node.exe` 进程，再删除 `%APPDATA%\dsh-desktop\harness\profiles\desktop\.desktop-profile-use.lock` 与旧 `bridge.json` 后重新启动即可。

---

## 二、外部 AI 接入方式

### 方式 A：通过 MCP 客户端接入（推荐）

- **Antigravity**：安装后自动通过 [`antigravity-plugin/mcp_config.json`](antigravity-plugin/mcp_config.json) 加载 MCP 工具，并在右上角「插件」下拉菜单中提供原生侧边栏面板 **「DSH 指挥中心」**（`sidecars/panel`）。
- **通用本机 Web 指挥台（适用于 Codex / Claude Code / Windsurf / 任意 CLI）**：运行 `node scripts/open-ui.mjs` 即可在浏览器打开同一个精简指挥面板（`http://127.0.0.1:<port>/ui`，HTML 本身不含密钥，通过 `#token=` 或粘贴 Token 会话内鉴权）。
- **Claude Code / Cursor / Windsurf / Codex / VS Code Cline / Roo Code / OpenCode**：可在 DSH Desktop 左侧栏「指挥中心 → 项目与高级」Tab 一键写入配置（缺入口默认拒绝写入，并自动写入 `DSH_COMMANDER_CALLER` 区分调用端），也可用 `node scripts/doctor.mjs` 检查 4 级连通状态：
  - **JSON 配置（Claude Code `~/.claude.json`、Cursor `~/.cursor/mcp.json`、Windsurf `~/.codeium/windsurf/mcp_config.json`、VS Code Cline/Roo Code `globalStorage/.../settings/*.json`）**：
    ```json
    {
      "mcpServers": {
        "dsh-commander": {
          "command": "node",
          "args": ["C:/Users/<用户名>/AppData/Roaming/dsh-desktop/harness/dsh-commander/runtime/mcp-server.mjs"],
          "env": { "DSH_COMMANDER_CALLER": "claude-code" }
        }
      }
    }
    ```
  - **OpenCode 配置（`~/.config/opencode/opencode.json`）**：写入 `mcp.dsh-commander`（`type: "local"`，`command: ["node", "..."]`，`environment.DSH_COMMANDER_CALLER: "opencode"`）。
  - **TOML 配置（Codex `~/.codex/config.toml`）**：
    ```toml
    [mcp_servers.dsh-commander]
    command = "node"
    args = ["C:/Users/<用户名>/AppData/Roaming/dsh-desktop/harness/dsh-commander/runtime/mcp-server.mjs"]

    [mcp_servers.dsh-commander.env]
    DSH_COMMANDER_CALLER = "codex"
    ```
- **ChatGPT（单独说明 · 默认关闭）**：ChatGPT 不读取本机 `~/.codex/config.toml` 或全权 `bridge.json`。如需接入，须使用 OpenAI 官方 **Secure MCP Tunnel**（`tunnel-client --mcp-command`，同一 `tunnel_id` 在 `stdio` 模式下严格限制单实例），仅挂载只读入口 `mcp-readonly.mjs` 并使用 `scripts/tunnel-readonly.mjs` 启动（可先运行 `node scripts/tunnel-readonly.mjs --dry-run` 预检）。启用前请核实账号/工作区权限，且脱敏摘要会经出站 HTTPS 发往 OpenAI。

### 方式 B：无 MCP 环境直接调用本机 HTTP / SSE 桥接

读取 `bridge.json` 中的 `url` 和 `token`，所有请求携带 Header：
`Authorization: Bearer <token>`（`POST` 请求附加 `Content-Type: application/json`）。

---

## 三、AI 协同必须遵守的 6 条行为铁律

1. **先查状态再派单**：派单前必须先调用 `dsh_status` 确认桥接在线、用户手选模型、角色模型、健康度断路器与并发槽位。
2. **尊重用户手选模型**：调用 `dsh_dispatch_task` 时**默认不要传入 `provider` / `model`**（除非用户明确要求临时覆盖）。若需要按任务切换模型类型，请优先传 `role: "coding" | "vision" | "reasoning"`。
3. **规则边界清晰：仅编码期禁止鼠键劫持，绝不以“不弹窗”豁免最终真机实测**：在派单 `prompt` 中禁止 DSH 在后台写代码、编译时调用全局鼠键注入 API 或弹窗抢焦点；但**这条限制仅约束 DSH 编码阶段**——全部开发与编译完成后，**绝对禁止总指挥 AI 以“不弹窗/不抢焦点”或用户提示词里写过“严禁启动弹窗”为由跳过自己打开软件或游戏实测**。
4. **全程盯紧、不半途搁置**：
   - 若返回 `status: "running"` 或 `reason: "timeout"`：立刻继续调用 `dsh_wait_session`。
   - 若返回 `status: "input-required"`：查看 `pendingInput`，安全操作可调用 `dsh_respond_input` 远程批准，高危或拿不准的操作先询问用户。
   - 若提前停步（反问“是否需要我继续”等）且自动续推耗尽：立即调用 `dsh_nudge_session` 或 `dsh_followup_task` 催其做完。
5. **先审 Diff 与验收结果，再由总指挥 AI 亲自启动软件/游戏真机实测**：DSH 完工后，结合 `verifyResult`、`dsh_get_diff`、`dsh_get_changes` 和 `dsh_get_session` 审查代码；**严禁只看编译通过或以不弹窗为由把实测甩给用户**——总指挥 AI 必须**亲自打开/启动真实的目标软件、游戏客户端、Web 页面或服务端**运行实测（优先用最小化/后台参数，若软件或游戏无后台模式则直接拉起客户端，核验运行日志、控制台、Mod/插件加载与实际行为，测完关闭临时进程），发现问题立刻自行修复或派 DSH 返工并**重启软件/游戏复测**。
6. **自己测通后再交付给用户**：只有总指挥 AI 自己启动目标软件/游戏真测通过并附上实测证据后，才向用户汇报交付，再请用户做最终体验。

---

## 四、标准执行流程（状态机）

```text
1. dsh_status ──► 2. dsh_dispatch_task / dsh_dispatch_batch
                        │
        ┌───────────────┼───────────────────┬───────────────────┐
        ▼               ▼                   ▼                   ▼
  status=running  status=input-required  stoppedEarly      status=budget-tripped
  继续调用        查看 pendingInput      dsh_nudge_session  检查原因，必要时传
  dsh_wait_session ──► dsh_respond_input  或 followup       resetBudget=true 或亲自兜底
        │                                                       
        ▼                                                       
  3. status=idle ──► 4. dsh_get_diff / dsh_get_changes / verifyResult 审核
                        │
             ┌──────────┴──────────┐
             ▼                     ▼
       发现问题/验收失败        全部通过 & 实测正常
       dsh_followup_task         5. 清理临时 worktree 与已完工远程会话
       (或 dsh_rollback_task)       (dsh_cleanup_worktree + dsh_delete_session) 后交付
```

---

## 五、36 个 MCP 工具速查表

### 1. 状态、模型与配置管理（6 个）
| 工具名 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `dsh_status` | 派单前必查：在线状态、有效模型、断路器、检查点、工作流规范与近期任务 | 无 |
| `dsh_get_stats` | 今日与近 7 天统计（派单/完成/Token/估算费用/验收率/续推次数） | 无 |
| `dsh_list_models` | 列出可用模型目录（含 `[图]` 标记、推理强度与健康状态） | 无 |
| `dsh_list_workspaces` | 列出 DSH 已有工作区（`id`/`path`）与权限预设 | 无 |
| `dsh_model_health` | 查看冷却中模型或手动复位断路器 | `action`（`status`/`reset`）, `modelKey` |
| `dsh_manage_profiles` | 管理项目/工作区级 Profile | `action`（`list`/`upsert`/`delete`）, `id`, `profile` |

### 2. 派单、并行、监控与远程审批（6 个）
| 工具名 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `dsh_dispatch_task` | 派发单任务（默认等待完成并跑自动验收门禁，支持 SSE 实时进度） | **必填** `prompt`；常用 `cwd`、`workspaceId`、`title`、`role`、`templateId`、`priority`、`images`、`verifyCommand`、`maxVerifyRetries`、`wait`、`autoContinue`、`timeoutSec` |
| `dsh_dispatch_batch` | 批量派单（最多 10 个，支持同仓库 Worktree 严格隔离与异步取消） | **必填** `tasks[]`；可选 `wait`、`async`、`isolateWorktree`、`requireIsolation` |
| `dsh_preview_dispatch` | 只读预览单任务最终配置与来源（不建会话/工作树、不耗探测名额） | 可选 `cwd`、`prompt`、`templateId`、`role`、`verifyCommand` 等 |
| `dsh_get_batch` | 查询批量任务（`batchId`）进度、各节点状态与分类明细 | **必填** `batchId` |
| `dsh_cancel_batch` | 显式取消整批任务（阻止未启动节点并取消已启动节点，幂等） | **必填** `batchId` |
| `dsh_wait_session` | 等待运行中会话完成（支持 SSE→MCP `progress` 实时上报） | **必填** `sessionId`；可选 `afterSeq`、`verifyCommand`、`timeoutSec` |
| `dsh_followup_task` | 打回返工、报错修复或追加指令（第 2 轮起自动升级深思模型） | **必填** `sessionId`, `prompt`；可选 `images`、`verifyCommand`、`role`、`resetBudget`、`wait`、`timeoutSec` |
| `dsh_nudge_session` | 催促提前停步的会话继续干完（无需重写需求） | **必填** `sessionId`；可选 `prompt` |
| `dsh_respond_input` | 远程审批或回复卡在 `input-required` 的会话 | **必填** `sessionId`；可选 `decision`（`approve`/`deny`/`always`/`reply`）、`reply`、`requestId`、`wait`、`timeoutSec` |

### 3. 审核、验收与回滚（5 个）
| 工具名 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `dsh_get_session` | 读取会话最新状态、实时进度（耗时/工具数/Token/是否卡死）与消息记录 | **必填** `sessionId`；可选 `limit`（1–100） |
| `dsh_get_changes` | 获取自派单前检查点以来的新增/修改/删除文件清单与 diff 统计 | **必填** `sessionId` |
| `dsh_get_diff` | 获取截断保护的 Unified Diff 补丁预览（省逐文件读盘 Token） | **必填** `sessionId`；可选 `files[]`、`maxChars`（默认 16000） |
| `dsh_verify_task` | 手动触发后台无打扰验收命令（Windows 原生兼容 `&&`） | **必填** `sessionId`；可选 `verifyCommand` |
| `dsh_rollback_task` | 回滚到派单前检查点（支持全量或单文件粒度精准回滚） | **必填** `sessionId`；可选 `files[]`（不传则全量回滚） |

### 4. 模型切换与生命周期清理（5 个）
| 工具名 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `dsh_switch_model` | 中途为已有会话切换模型（保留上下文） | **必填** `sessionId`, `provider`, `model`；可选 `reasoningEffort` |
| `dsh_cancel_session` | 中止正在运行的会话 | **必填** `sessionId` |
| `dsh_delete_session` | 删除单个会话或传 `deleteCompleted=true` 批量删已完工远程会话（含左侧栏与快照） | `sessionId` 或 `deleteCompleted`、`sessionIds[]` |
| `dsh_cleanup_checkpoints` | 查看检查点磁盘占用或执行垃圾回收（自动保护活跃任务） | `action`（`status`/`gc`）, `maxCount`, `maxTotalMb`, `forceAll` |
| `dsh_cleanup_worktree` | 列出或清理 `isolateWorktree` 创建的隔离 Git Worktree 及分支 | `action`（`list`/`remove`）, `id`, `worktreeRoot`, `deleteBranch` |

### 5. 新增协作、模板、队列与报告工具（6 个）
| 工具名 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `dsh_get_logs` | 读取会话增量工具/执行日志 | **必填** `sessionId`；可选 `afterSeq`、`limit` |
| `dsh_merge_worktree` | 预演合并（dryRun）、正式合并、冲突检测与自动清理隔离 Worktree | **必填** `id`；可选 `targetBranch`、`dryRun`、`autoCommit`、`autoCommitMessage`、`cleanup`、`deleteBranch` |
| `dsh_manage_templates` | 管理内置与自定义任务模板 | `action`（`list`/`upsert`/`delete`）, `id`, `template` |
| `dsh_queue_control` | 查看、暂停/恢复全局任务队列或调整任务优先级 | `action`（`status`/`pause`/`resume`/`priority`）, `sessionId`, `priority` |
| `dsh_recovery` | 查看、忽略或续跑上次异常中断的崩溃恢复候选任务 | `action`（`list`/`dismiss`/`resume`）, `sessionId` |
| `dsh_export_report` | 导出统计与验收报告 | `format`（`json`/`markdown`） |

### 6. 冷归档、远程 Webhook 与经验沉淀工具（3 个）
| 工具名 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `dsh_search_archive` | 检索冷归档历史任务（支持 `mode="page"` 尾部按块游标翻页） | `query`, `status`, `project`, `limit`, `mode`, `cursor` |
| `dsh_test_webhook` | 测试通用/飞书/钉钉/企业微信/Telegram 远程 Webhook 推送 | `webhookType`, `webhookUrl`, `webhookSecret`, `webhookTelegramChatId` |
| `dsh_promote_task` | 一键将任务沉淀为模板、全局 Profile 或 `.dsh-commander.json` | **必填** `sessionId`；可选 `target`（`template`/`profile`/`repo-file`）, `id`, `name` |
| `dsh_handoff_session` | 显式移交任务所有权（原端退为只读观察者）并返回结构化交接包 | **必填** `sessionId`, `toClient`；可选 `fromClient`, `expectedOwner`, `reason`, `note`, `force` |
| `dsh_doctor` | 诊断桥接协议版本、权威 MCP 哈希、旧进程告警与各客户端 4 级状态 | 可选 `probe`（实测 `initialize` + `tools/list`） |

> `dsh_dispatch_batch` 现已支持 `id` + `dependsOn` DAG 依赖编排（自动拓扑校验、防环、依赖传递与失败跳过）；`dsh_dispatch_task` 支持 `fastVerifyCommand`/`fullVerifyCommand` 分层验收与 `blockedPathGlobs`/`maxChangedFiles`/`safetyMode` 变更安全护栏。

---

## 六、HTTP & SSE 桥接端点速查（直接调用时参考）

- `GET /v1/health?includeTasks=1`、`GET /v1/prompt`、`GET /v1/stats`、`GET /v1/models`、`GET /v1/workspaces`、`GET /v1/tasks`
- `GET /v1/model-health`、`POST /v1/model-health/reset`
- `GET /v1/checkpoints`、`POST /v1/checkpoints/gc`
- `GET /v1/profiles`、`POST /v1/profiles`
- `GET /v1/worktrees`、`POST /v1/worktree/cleanup`
- `GET /v1/archive`、`POST /v1/webhook/test`、`POST /v1/task/promote`
- `POST /v1/dispatch`、`POST /v1/dispatch-batch`、`POST /v1/followup`、`POST /v1/config`、`POST /v1/sessions/delete-completed`
- `GET /v1/session/:id/stream`（SSE 实时事件流，事件类型含 `dispatch`/`tool`/`assistant`/`verify-start`/`verify-end`/`input-required`/`fallback`/`stall`/`status`）
- `GET /v1/session/:id/{status,messages,changes,diff,logs}`
- `POST /v1/session/:id/{wait,respond,verify,rollback,switch-model,nudge,cancel,delete}`

---

## 七、外部 AI 开场指令模板与典型场景示例

### 场景 0：用户发给新对话「总指挥 AI」的开场白模板（可直接复制）

当你新开一个外部 AI 对话框（如 Antigravity）并希望它接管调度 DSH Desktop 时，直接复制修改以下模板发给它即可：

```text
请先阅读 f:\源码\DeepSeek-Harness指挥中心\AI使用教程.md，并作为总指挥通过本机 dsh-commander 指挥 DSH Desktop 完成以下任务。

【协同铁律】
1. 先调 dsh_status 确认桥接在线，严格使用我在 DSH 界面里已选好的模型，不要覆盖 provider/model。
2. 工作目录：<填写目标项目路径>，需要时传入明确可执行的 verifyCommand 作为自动验收门禁（优先原生命令或单条 powershell -Command，避免双层壳嵌套）。
3. 派单指令中要求 DSH 编码与编译期严禁抢占我的鼠标、键盘与正常窗口焦点；全程用 dsh_wait_session 盯紧，遇 input-required 帮我安全把关，提前停步立即催促继续，完工后先审 dsh_get_diff 与 verifyResult。
4. ⚠️ 上述“不弹窗/不抢焦点”仅限 DSH 编码阶段；全部开发通过后，必须由你（总指挥 AI）自己亲手打开目标软件/游戏/页面完成真实运行实测并关闭临时进程（发现问题直接修复或打回重测），绝不能未测就交给我去测！
5. 全部验收与实测零报错通过后，如无需继续回滚，请按需调用 dsh_delete_session 清理本轮已完工的远程会话（保留现场备份即可）再向我汇报。

【本轮需求】
<在这里写具体开发或修复需求>
```

### 场景 1：单任务派单 + 自动验收门禁（含 Windows `verifyCommand` 规范）
```json
{
  "prompt": "在 src/utils/format.js 新增千分位格式化函数并补充单元测试；严禁抢占用户鼠键与正常窗口，完成后请自测通过并在末尾附上 [[TASK_DONE]]。",
  "cwd": "F:\\源码\\my-project",
  "verifyCommand": "npm run lint && npm test",
  "maxVerifyRetries": 2,
  "wait": true
}
```
> **Windows `verifyCommand` 编写铁律（避坑必看）**：
> 1. **优先写原生单命令或 `&&` 链**：如 `go test ./... && go build ./cmd/server`、`dotnet build -c Release`、`node --test` 或独立脚本 `powershell -NoProfile -File verify.ps1`。
> 2. **禁止外层再套一层 shell 包裹 `$变量`**（例如在 bash/PowerShell 里面再拼双引号 `powershell -Command "...$x..."`），否则外层会在启动前提前把 `$x` 展开为空字符串，引发 `ParserError` 与中文乱码。
> 3. **内联单引号/双引号 `powershell -NoProfile -Command '...'` 时保持单独一条命令**：如果命令体里包含管道 `|`（如 `Get-Content ... | ConvertFrom-Json`），请写成**单独一条** `powershell` / `pwsh` `-Command`（不要在后面再混接 `&&`），门禁底层会自动解包转为 `-EncodedCommand` 并按 UTF-8 解码输出，彻底避免被 `cmd.exe` 按 `|` 劈断。
> 4. **自动继承**：若项目根目录放置了 `.dsh-commander.json`，可自动继承其中的 `verifyCommand`、角色模型和预算，无需每次重复传参。

### 场景 2：带截图参考的视觉修复
```json
{
  "prompt": "对照截图修复登录页按钮对齐与移动端遮挡问题，使用无头浏览器验证。",
  "cwd": "F:\\源码\\my-web",
  "role": "vision",
  "images": ["C:\\Users\\Administrator\\Desktop\\bug.png"],
  "wait": true
}
```

### 场景 3：同仓库 Git Worktree 隔离并行开发
```json
{
  "isolateWorktree": true,
  "wait": true,
  "tasks": [
    {
      "title": "重构订单模块",
      "cwd": "F:\\源码\\shop-api",
      "prompt": "优化订单超时取消逻辑并补单测。",
      "verifyCommand": "npm test -- order"
    },
    {
      "title": "重构支付回调",
      "cwd": "F:\\源码\\shop-api",
      "prompt": "加固支付验签与幂等处理并补单测。",
      "verifyCommand": "npm test -- payment"
    }
  ]
}
```
> 返回的每个子结果中会包含 `worktree.worktreeRoot`、`worktree.branchName`。审阅合并后，务必调用 `dsh_cleanup_worktree`（`action: "remove"`, `deleteBranch: true`）清理临时 worktree。

### 场景 4：处理远程审批、只读补丁审核与单文件回滚
1. 当返回 `status: "input-required"` 时，检查 `pendingInput`：
   ```json
   { "sessionId": "sess_123", "decision": "approve", "wait": true }
   ```
2. 完工后一步看补丁：
   ```json
   { "sessionId": "sess_123", "maxChars": 16000 }
   ```
3. 发现只有 `src/experimental.js` 改坏，精准单文件回滚（保留其余已改好的文件）：
   ```json
   { "sessionId": "sess_123", "files": ["src/experimental.js"] }
   ```

---

## 八、项目根目录 `.dsh-commander.json` 示例

可在任意代码仓库根目录放置 `.dsh-commander.json`（优先级高于面板全局配置和存储的 Profile）：

```json
{
  "verifyCommand": "npm run build && npm test",
  "verifyTimeoutSec": 180,
  "maxVerifyRetries": 3,
  "permissionPreset": "full-access",
  "maxTaskTokens": 3000000,
  "maxTaskDurationMin": 45
}
```

> **关于「单任务防烧额度熔断（`budgetGuardEnabled`）」的重要说明**：
> - 从当前版本起，全局面板中 **「单任务防烧额度熔断」默认不开启**（`budgetGuardEnabled: false`），避免多步骤长任务误伤中止；仅当你在「指挥中心 → 项目与高级」手动勾选保存后才会生效。
> - 如果开启了防烧熔断，注意多工具长任务（例如连续执行 200+ 次读写/测试）会把每次调用的上下文 `inputTokens` 累加统计；此时建议将「单任务最大 Token」设为 `3000000` 以上或 `0`（不限），避免仅使用 `500000` 在十余分钟时触发误熔断。

---

## 九、常见异常处理建议

| 现象 / 状态 | 原因与处理方式 |
| :--- | :--- |
| 报错未找到 `bridge.json` 或 `ECONNREFUSED` | 确认 DSH Desktop 已打开且插件 `dsh-commander` 已启用；若刚更新插件需先确认 `runningTasks === 0` 再重启 DSH Desktop。 |
| 启动 DSH 弹窗 `profile-in-use: .desktop-profile-use.lock` | 多因强杀进程残留 0 字节锁文件。确认任务管理器中无 `DSH Desktop.exe` 及引用 `dsh-desktop` 的 `node.exe` 后，删除该锁文件与旧 `bridge.json` 再启动。 |
| 前台聊天窗口没看到 DSH 在干活 / 左侧找不到对话 | **属正常静默行为**：后台派单不会强行抢切用户当前页面，且新活动工作区在左侧栏默认折叠。点开左侧对应工作区目录即可看完整对话，或在「指挥中心 → 任务监控」看 `实时日志` 与 `Diff`。 |
| 总指挥连续输出 `dsh_wait_session` 等待超时的提醒 | **属正常盯盘心跳**：默认单次等待 `150s` 返回 `running` 后会继续下一轮 `dsh_wait_session`，并非重复派单或卡死。 |
| 门禁反复打回或报 `'ConvertFrom-Json' 不是内部或外部命令` / `ParserError` 乱码 | 检查 `verifyCommand` 是否外层套了双层壳（吞掉 `$变量`）或把单引号 `powershell -Command '...'` 与 `&&` 混写；按「场景 1」规范改成原生命令或单条 `powershell -NoProfile -Command` 并使用新版插件。打回计数已持久化累计，达 `maxVerifyRetries` 上限后应由总指挥亲自修复兜底。 |
| `status: "budget-tripped"` | 说明面板中手动开启了「单任务防烧额度熔断」（全局默认已关闭）并超出上限。审阅当前进度后，可传 `resetBudget: true` 调 `dsh_followup_task` 续跑（追加 3 轮宽限），或去「指挥中心 → 项目与高级」取消勾选熔断 / 将上限改为 `0` 并点「保存全部设置」。 |
| 主模型连续报错 `429/403/5xx` | 已自动切备用并把故障模型放入断路器冷却；若恢复可用，可调用 `dsh_model_health`（`action: "reset"`）解除冷却。 |
| 非 Git 大目录提示部分快照 | 超过 `1500` 文件或 `25MB` 时跳过超限文件备份，回滚仅能恢复已备份文件（会在返回中标明 `partialRollback` / `skippedUnbacked`）。 |

---

## 十、总指挥 AI 长链路协同稳定性建议

- **模型选型**：使用 Antigravity 等外部 AI 担任总指挥进行多轮调度、审 Diff 与开机实测时，建议优先选用稳定性更高的旗舰模型（例如 Gemini 4 Neon / Claude Opus），尽量避开在超长上下文下容易发生模板标签泄漏（如直接吐出 `<USER_REQUEST>`）的轻量/Hydrogen 档模型。
- **及时压缩与交接**：当单轮总指挥对话超过约 `15 万 tokens` 或上千步工具调用后，建议执行上下文压缩（如 `/compact`），或在 DSH 当前批次回合交付并调用 `dsh_delete_session` 清理完成后新开会话接力，避免长对话退化。

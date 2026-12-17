# DSH Commander (`dsh-commander` v2.4.0) — AI 协同使用教程

> 本文档面向接入本项目的 **外部 AI 助手 / Agent**（如 Antigravity、Claude Code、Codex、Cursor、Windsurf 或自研 Agent），帮助你快速接入并通过本机安全桥接指挥 **DSH Desktop** 完成开发、验收、审批、审核与交付闭环。

---

## 一、工作原理与接入前置条件

1. **架构简述**：
   - DSH Desktop 内运行的插件 `dsh-commander` 会启动一个仅监听本机回环地址的鉴权 HTTP/SSE 桥接服务（默认 `http://127.0.0.1:19731`，若端口被占用则自动回退到可用端口），并将端口与随机 Bearer Token 写入桥接文件：
     - Windows 默认路径：`%APPDATA%\dsh-desktop\harness\dsh-commander\bridge.json`
     - 可通过环境变量 `DSH_COMMANDER_BRIDGE_FILE` 覆盖该路径。
   - 外部 AI 客户端通过零依赖 MCP stdio 服务 [`antigravity-plugin/server/mcp-server.mjs`](antigravity-plugin/server/mcp-server.mjs) 连接该桥接，共暴露 **22 个 MCP 工具** 与 **1 个 Prompt（`dsh_commander_workflow`）**；也支持直接读取 `bridge.json` 调用 `/v1/*` HTTP/SSE 接口。

2. **前提检查**：
   - 确保本机 **DSH Desktop** 已启动且 `dsh-commander` 插件处于启用状态。
   - 若尚未同步/安装插件，可在仓库根目录执行：
     ```powershell
     # 运行全部单元测试与端到端测试
     node --test tests/unit-core.test.mjs tests/e2e-bridge-mcp.test.mjs

     # 仅更新 Antigravity 插件（无需关闭 DSH）
     node scripts/install-all.mjs --antigravity-only

     # 全量安装 DSH 插件 + Antigravity 插件（需先退出 DSH Desktop）
     node scripts/install-all.mjs
     ```

---

## 二、外部 AI 接入方式

### 方式 A：通过 MCP 客户端接入（推荐）

- **Antigravity**：安装后自动通过 [`antigravity-plugin/mcp_config.json`](antigravity-plugin/mcp_config.json) 加载。
- **Claude Code / Cursor / Windsurf / Codex**：可在 DSH Desktop 左侧栏「指挥中心 → 项目与高级」Tab 一键写入配置，或手动写入：
  - **JSON 配置（Claude Code `~/.claude.json`、Cursor `~/.cursor/mcp.json`、Windsurf `~/.codeium/windsurf/mcp_config.json`）**：
    ```json
    {
      "mcpServers": {
        "dsh-commander": {
          "command": "node",
          "args": ["C:/Users/<用户名>/.gemini/config/plugins/dsh-commander/server/mcp-server.mjs"]
        }
      }
    }
    ```
  - **TOML 配置（Codex `~/.codex/config.toml`）**：
    ```toml
    [mcp_servers.dsh-commander]
    command = "node"
    args = ["C:/Users/<用户名>/.gemini/config/plugins/dsh-commander/server/mcp-server.mjs"]
    ```

### 方式 B：无 MCP 环境直接调用本机 HTTP / SSE 桥接

读取 `bridge.json` 中的 `url` 和 `token`，所有请求携带 Header：
`Authorization: Bearer <token>`（`POST` 请求附加 `Content-Type: application/json`）。

---

## 三、AI 协同必须遵守的 6 条行为铁律

1. **先查状态再派单**：派单前必须先调用 `dsh_status` 确认桥接在线、用户手选模型、角色模型、健康度断路器与并发槽位。
2. **尊重用户手选模型**：调用 `dsh_dispatch_task` 时**默认不要传入 `provider` / `model`**（除非用户明确要求临时覆盖）。若需要按任务切换模型类型，请优先传 `role: "coding" | "vision" | "reasoning"`。
3. **编码期禁止鼠键劫持，但不得以“不弹窗”豁免最终真机实测**：在派单 `prompt` 中禁止 DSH 调用全局鼠键注入 API 干扰用户；但在全部开发与编译完成后，**绝对禁止总指挥 AI 以“不弹窗/不抢焦点”为由跳过打开软件或游戏实测**。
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
       dsh_followup_task         5. 清理临时 worktree 后向用户交付
       (或 dsh_rollback_task)
```

---

## 五、22 个 MCP 工具速查表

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
| `dsh_dispatch_task` | 派发单任务（默认等待完成并跑自动验收门禁） | **必填** `prompt`；常用 `cwd`、`workspaceId`、`title`、`role`、`images`、`verifyCommand`、`maxVerifyRetries`、`wait`、`autoContinue`、`timeoutSec` |
| `dsh_dispatch_batch` | 批量派单（最多 10 个，支持同仓库 Worktree 隔离并行） | **必填** `tasks[]`；可选 `wait`、`isolateWorktree` |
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

---

## 六、HTTP & SSE 桥接端点速查（直接调用时参考）

- `GET /v1/health?includeTasks=1`、`GET /v1/prompt`、`GET /v1/stats`、`GET /v1/models`、`GET /v1/workspaces`、`GET /v1/tasks`
- `GET /v1/model-health`、`POST /v1/model-health/reset`
- `GET /v1/checkpoints`、`POST /v1/checkpoints/gc`
- `GET /v1/profiles`、`POST /v1/profiles`
- `GET /v1/worktrees`、`POST /v1/worktree/cleanup`
- `POST /v1/dispatch`、`POST /v1/dispatch-batch`、`POST /v1/followup`、`POST /v1/config`、`POST /v1/sessions/delete-completed`
- `GET /v1/session/:id/stream`（SSE 实时事件流，事件类型含 `dispatch`/`tool`/`assistant`/`verify-start`/`verify-end`/`input-required`/`fallback`/`stall`/`status`）
- `GET /v1/session/:id/{status,messages,changes,diff,logs}`
- `POST /v1/session/:id/{wait,respond,verify,rollback,switch-model,nudge,cancel,delete}`

---

## 七、典型场景调用示例（MCP JSON 参数）

### 场景 1：单任务派单 + 自动验收门禁
```json
{
  "prompt": "在 src/utils/format.js 新增千分位格式化函数并补充单元测试；严禁抢占用户鼠键与正常窗口，完成后请自测通过并在末尾附上 [[TASK_DONE]]。",
  "cwd": "F:\\源码\\my-project",
  "verifyCommand": "npm run lint && npm test",
  "maxVerifyRetries": 2,
  "wait": true
}
```
> 提示：若项目根目录放置了 `.dsh-commander.json`，可自动继承其中的 `verifyCommand`、角色模型和预算，无需每次重复传参。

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
  "maxTaskTokens": 800000,
  "maxTaskDurationMin": 45
}
```

---

## 九、常见异常处理建议

| 现象 / 状态 | 原因与处理方式 |
| :--- | :--- |
| 报错未找到 `bridge.json` 或 `ECONNREFUSED` | 确认 DSH Desktop 已打开且插件 `dsh-commander` 已启用；若刚更新插件需重启 DSH Desktop。 |
| `status: "budget-tripped"` | 触发单任务 Token / 轮次 / 时长熔断防烧额度。审阅当前进度后，如需继续可传 `resetBudget: true` 调 `dsh_followup_task`（追加 3 轮宽限），或由指挥 AI 接手收尾。 |
| 主模型连续报错 `429/403/5xx` | 已自动切备用并把故障模型放入断路器冷却；若恢复可用，可调用 `dsh_model_health`（`action: "reset"`）解除冷却。 |
| 非 Git 大目录提示部分快照 | 超过 `1500` 文件或 `25MB` 时跳过超限文件备份，回滚仅能恢复已备份文件（会在返回中标明 `partialRollback` / `skippedUnbacked`）。 |

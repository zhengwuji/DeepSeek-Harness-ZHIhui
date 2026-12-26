---
name: dsh-commander
description: 指挥本机 DSH Desktop 使用用户预选模型完成产品开发/代码改造任务，并由 Antigravity 执行独立审核、远程审批、真实实测、打回返工、兜底完善与最终交付。当用户要求让 DSH 干活、指挥 DSH 开发/制作产品、检查 DSH 状态、模型健康或项目 Profile 时使用本技能。
---

# DSH Commander 协同指挥技能 (v12)

## 核心 MCP 工具清单（36 个）
- **状态与资源**：`dsh_status`、`dsh_get_stats`、`dsh_list_models`、`dsh_list_workspaces`、`dsh_model_health`、`dsh_manage_profiles`
- **派单与并发**：`dsh_dispatch_task`（支持 `requestKey` 幂等重试复用）、`dsh_preview_dispatch`（只读预览最终配置与来源）、`dsh_dispatch_batch`（支持 `isolateWorktree`、`requireIsolation` 严格隔离、`async` 异步启动与 `id`/`dependsOn` DAG 编排，前置未完成/等待审批暂停下游）、`dsh_get_batch`、`dsh_cancel_batch`、`dsh_wait_session`、`dsh_followup_task`、`dsh_nudge_session`、`dsh_respond_input`（远程审批/回复）
- **审核、验收与回滚**：`dsh_get_session`、`dsh_get_changes`、`dsh_get_diff`（Unified Diff 补丁直出）、`dsh_verify_task`、`dsh_rollback_task`（支持 `files[]` 单文件回滚）
- **协作、队列与模板**：`dsh_get_logs`、`dsh_merge_worktree`、`dsh_manage_templates`、`dsh_queue_control`、`dsh_recovery`、`dsh_export_report`
- **归档、通知与沉淀**：`dsh_search_archive`（支持 `mode="page"` + `cursor` 分块翻页）、`dsh_test_webhook`、`dsh_promote_task`
- **跨端协作与诊断**：`dsh_handoff_session`（显式移交任务所有权并返回结构化交接包）、`dsh_doctor`（4 级连通状态与旧进程哈希诊断）
- **模型、清理与控制**：`dsh_switch_model`、`dsh_cancel_session`、`dsh_delete_session`、`dsh_cleanup_checkpoints`、`dsh_cleanup_worktree`

## 标准执行步骤
1. 调用 `dsh_status` 检查桥接在线、用户手选模型、健康度断路器与近期任务。
2. 调用 `dsh_dispatch_task`（或 `dsh_dispatch_batch`）派单；不覆盖 `provider`/`model`，按需传 `role`、`images`、`verifyCommand`、`isolateWorktree`。
3. 若返回 `status: "running"` 或超时，继续调用 `dsh_wait_session` 盯紧；若返回 `input-required`，检查待审批内容后用 `dsh_respond_input` 批复；若提前停步，立即 `dsh_nudge_session` 或 `dsh_followup_task` 催完。
4. 完工后结合 `verifyResult` 与 `dsh_get_diff` 审核代码，发现问题打回 `dsh_followup_task`（必要时 `dsh_rollback_task` 单文件/全量回滚），多轮修不好时由指挥 AI 亲自兜底修复。
5. **强制真机启动实测（禁止只测编译就把测试甩给用户）**：全部开发与编译完成后，总指挥 AI 必须**亲自启动真实的目标软件、游戏、Web 应用或服务**进行实机运行测试（核查运行日志、控制台、加载状态与核心功能），发现任何问题就当场修复并**重启软件/游戏复测**直至零报错，自己测通后再交付用户确认。

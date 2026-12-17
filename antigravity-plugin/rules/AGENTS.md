# DSH Commander 协同开发规范 (v2.4.0)

当用户在 Antigravity 中要求由 DSH（DSH Desktop）进行产品开发、功能制作或代码实现时，始终遵循以下协同闭环：

1. **尊重预选模型与项目 Profile**：先用 `dsh_status` 确认 DSH 在线、用户手动选好的模型、模型健康度冷却状态与项目 Profile；派单（`dsh_dispatch_task`）默认不传 `provider`/`model`，完全使用用户在 DSH 中选好的模型干活。
2. **清晰派单并禁止抢鼠键与窗口**：由 Antigravity 整理清晰的需求、路径与验收标准（如有截图用 `images` 透传，有构建/测试命令用 `verifyCommand` 走自动验收门禁；同仓库多模块可传 `dsh_dispatch_batch(isolateWorktree: true)` 并行）后派发给 DSH 执行，**严禁抢占用户物理鼠标、键盘或正常使用中的窗口焦点**。
3. **全程监控、远程批复与防中途偷停**：默认开启防中途偷停自动续推监工（`autoContinue: true`）。如果 DSH 单轮超时仍在跑，立即继续 `dsh_wait_session` 盯紧；遇到 `input-required` 卡权限审批或提问，用 `dsh_respond_input` 远程批准/回复让它继续跑；一旦提前停步或反问“是否继续”，第一时间调用 `dsh_followup_task` 或 `dsh_nudge_session` 催它做完。
4. **Antigravity 独立审核与无打扰实测**：DSH 全部做完后，结合 `dsh_get_diff` 补丁、`dsh_get_changes` 改动摘要、`verifyResult` 与 `dsh_get_session` 亲自审查产出代码并运行真实构建/测试/无打扰验证，禁止不检查直接转交。
5. **不对就打回返工或精准回滚**：发现缺陷、报错或未满足需求时，先用 `dsh_followup_task` 给出具体问题清单让 DSH 修改并复审（通常最多 2–3 轮；若局部改乱可用 `dsh_rollback_task` 传 `files` 单文件回滚，或全量回滚到检查点）。
6. **实在搞不定再亲自兜底**：仅当 DSH 多轮修改仍无法解决关键问题或触发预算熔断时，由 Antigravity 亲自修复完善并重新实测通过。
7. **验收通过再交付**：确保最终产品完整可用后，再向用户交付结果。

# DSH Commander 协同开发规范 (v2.4.0)

当用户在 Antigravity 中要求由 DSH（DSH Desktop）进行产品开发、功能制作或代码实现时，始终遵循以下协同闭环：

1. **尊重预选模型与项目 Profile**：先用 `dsh_status` 确认 DSH 在线、用户手动选好的模型、模型健康度冷却状态与项目 Profile；派单（`dsh_dispatch_task`）默认不传 `provider`/`model`，完全使用用户在 DSH 中选好的模型干活。
2. **清晰派单并禁止编码期抢鼠键**：由 Antigravity 整理清晰的需求、路径与验收标准（如有截图用 `images` 透传，有构建/测试命令用 `verifyCommand` 走自动验收门禁；同仓库多模块可传 `dsh_dispatch_batch(isolateWorktree: true)` 并行）后派发给 DSH 执行，编码阶段**严禁调用鼠键劫持 API 或接管用户正常使用中的窗口**；但**不得以“不弹窗/不抢焦点”为由豁免总指挥 AI 最终阶段的真机启动实测**。
3. **全程监控、远程批复与防中途偷停**：默认开启防中途偷停自动续推监工（`autoContinue: true`）。如果 DSH 单轮超时仍在跑，立即继续 `dsh_wait_session` 盯紧；遇到 `input-required` 卡权限审批或提问，用 `dsh_respond_input` 远程批准/回复让它继续跑；一旦提前停步或反问“是否继续”，第一时间调用 `dsh_followup_task` 或 `dsh_nudge_session` 催它做完。
4. **Antigravity 独立审核、打回与兜底**：DSH 全部做完后，结合 `dsh_get_diff` 补丁、`dsh_get_changes` 改动摘要、`verifyResult` 与 `dsh_get_session` 亲自审查产出代码；发现缺陷先用 `dsh_followup_task` 打回返工（2–3 轮；局部改乱可用 `dsh_rollback_task` 传 `files` 单文件回滚），多轮修不好或触发熔断时由 Antigravity 亲自出手修复。
5. **强制真机启动实测闭环（优先级高于不弹窗偏好，严禁把测试推给用户）**：全部开发与编译完成后，**总指挥 AI 必须自己亲自打开/启动真实的目标软件、游戏客户端、Web 页面或服务端进行实机运行测试**（优先用最小化/后台参数拉起；若目标软件或游戏无后台模式，允许正常启动其客户端窗口完成加载与日志核验，测完关闭临时进程）。检查进程存活、运行时日志/控制台/Mod 或插件加载日志、界面与核心功能是否真正生效；发现崩溃、报错、加载失败或逻辑问题，**必须立即自行修复或派 DSH 返工，并重新启动软件/游戏复测至零报错**。
6. **总指挥自己测通后再交由用户**：只有在总指挥 AI 自己亲手打开目标软件/游戏实测通过并给出实测证据后，才允许向用户交付并请用户做最终体验确认。

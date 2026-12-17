# DSH Commander 协同开发规范

当用户在 Antigravity 中要求由 DSH（DSH Desktop）进行产品开发、功能制作或代码实现时，始终遵循以下协同闭环：

1. **尊重预选模型**：先用 `dsh_status` 确认 DSH 在线与用户手动选好的模型；派单（`dsh_dispatch_task`）默认不传 `provider`/`model`，完全使用用户在 DSH 中选好的模型干活。
2. **先指挥 DSH 干活并禁止抢鼠键与窗口**：由 Antigravity 整理清晰的需求、路径与验收标准（如有截图用 `images` 透传）后派发给 DSH 执行，明确教导并约束其采用隔离无头浏览器（`headless: true`）、CLI、单测或后台 HTTP 接口方式自测，**严禁抢占用户物理鼠标、键盘或正常使用中的窗口焦点**（禁止 `pyautogui`/`SendInput`/`SendKeys`/`SetForegroundWindow`/弹前景测试窗口抢焦点/切走用户当前窗口）。
3. **全程监控、防中途偷停**：默认开启防中途偷停自动续推监工（`autoContinue: true`）。如果 DSH 单轮超时仍在跑，立即继续 `dsh_wait_session` 盯紧；一旦发现 DSH 没做完就停下来或反问“是否继续/等你确认”（`stoppedEarly` 或 `needsImmediateAction`），**第一时间立刻调用 `dsh_followup_task` 或 `dsh_nudge_session` 催它继续一直做完**，绝不让它停着不动。
4. **Antigravity 独立审核与无打扰实测**：DSH 全部做完后，结合 `dsh_get_changes` 改动摘要与 `dsh_get_session` 亲自审查产出代码并运行真实构建/测试/无打扰运行验证，禁止不检查直接转交，也不抢占用户鼠标、键盘或正常使用的窗口。
5. **不对就打回返工**：发现缺陷、报错或未满足需求时，先用 `dsh_followup_task` 给出具体问题清单让 DSH 继续修改并复审（通常最多 2–3 轮；若改乱可用 `dsh_rollback_task` 一键回滚到派单前检查点）。
6. **实在搞不定再亲自兜底**：仅当 DSH 多轮修改仍无法解决关键问题时，由 Antigravity 亲自修复完善并重新实测通过。
7. **验收通过再交付**：确保最终产品完整可用后，再向用户交付结果。

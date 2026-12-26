/**
 * DSH Commander v11 浏览器端 UI（零构建产物）。
 * - 左侧栏「指挥中心」（sidebar.panellist + main，4-Tab 模块化界面）
 * - 插件页行内配置卡片（plugins.row.config）
 */
window.__ModuleLoader__.load({
  id: 'dsh-commander',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef, useMemo } = React;

    const NS = 'dsh-commander';
    const PANEL_KEY = 'dsh-commander';
    const CARD_SLOT = 'plugins.row.config';
    const CARD_KEY = 'dsh-commander#dsh-commander';

    const ROUTES = Object.freeze({
      state: '/api/dsh-commander.state',
      meta: '/api/dsh-commander.meta',
      live: '/api/dsh-commander.live',
      stream: '/api/dsh-commander.stream',
      config: '/api/dsh-commander.config',
      dispatch: '/api/dsh-commander.dispatch',
      cancel: '/api/dsh-commander.cancel',
      deleteSession: '/api/dsh-commander.delete',
      deleteCompleted: '/api/dsh-commander.delete-completed',
      bulkDelete: '/api/dsh-commander.bulk-delete',
      clear: '/api/dsh-commander.clear',
      changes: '/api/dsh-commander.changes',
      diff: '/api/dsh-commander.diff',
      rollback: '/api/dsh-commander.rollback',
      nudge: '/api/dsh-commander.nudge',
      verify: '/api/dsh-commander.verify',
      respond: '/api/dsh-commander.respond',
      logs: '/api/dsh-commander.logs',
      switchModel: '/api/dsh-commander.switch-model',
      resetModelHealth: '/api/dsh-commander.reset-model-health',
      gcCheckpoints: '/api/dsh-commander.gc-checkpoints',
      profiles: '/api/dsh-commander.profiles',
      preview: '/api/dsh-commander.preview',
      worktreeCleanup: '/api/dsh-commander.worktree-cleanup',
      worktreeMerge: '/api/dsh-commander.worktree-merge',
      queue: '/api/dsh-commander.queue',
      templates: '/api/dsh-commander.templates',
      recovery: '/api/dsh-commander.recovery',
      exportReport: '/api/dsh-commander.export',
      updateStatus: '/api/dsh-commander.update-status',
      installClient: '/api/dsh-commander.install-client',
      testNotify: '/api/dsh-commander.test-notify',
      testWebhook: '/api/dsh-commander.test-webhook',
      archive: '/api/dsh-commander.archive',
      promoteTask: '/api/dsh-commander.promote-task',
    });

    const STYLE_ID = 'dsh-commander-styles';
    const CSS_TEXT = `
.dc-page {
  height: 100%;
  overflow-y: auto;
  padding: 20px 24px 56px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary, #1f2329);
  background: var(--dsw-alias-bg-page, transparent);
  font-family: inherit;
}
.dc-compact { padding: 12px 0; color: var(--dsw-alias-label-primary, #1f2329); }
.dc-wrap { max-width: 1100px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.dc-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dc-title-group { display: flex; flex-direction: column; gap: 4px; }
.dc-title { margin: 0; font-size: 20px; font-weight: 650; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dc-sub { font-size: 12.5px; color: var(--dsw-alias-label-secondary, #646a73); }
.dc-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.05));
}
.dc-tab {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #646a73);
  padding: 7px 14px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dc-tab:hover { color: var(--dsw-alias-label-primary, #1f2329); background: rgba(128,128,128,0.1); }
.dc-tab-active {
  background: var(--dsw-alias-accent-primary, #2563eb) !important;
  color: #fff !important;
}
.dc-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.dc-stat-box {
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04));
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dc-stat-label { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #646a73); }
.dc-stat-value { font-size: 17px; font-weight: 650; }
.dc-stat-sub { font-size: 11px; color: var(--dsw-alias-label-secondary, #646a73); }
.dc-card {
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04));
  padding: 15px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.dc-card-warn {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.08);
}
.dc-card-title {
  font-size: 14px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.dc-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.dc-field { display: flex; flex-direction: column; gap: 5px; }
.dc-label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary, #646a73); }
.dc-input, .dc-select, .dc-textarea {
  width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06));
  color: inherit;
  padding: 7px 10px;
  font-size: 13px;
  outline: none;
  font-family: inherit;
}
.dc-textarea { min-height: 92px; resize: vertical; line-height: 1.5; }
.dc-input:focus, .dc-select:focus, .dc-textarea:focus { border-color: var(--dsw-alias-accent-primary, #3b82f6); }
.dc-btn {
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
  color: inherit;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.dc-btn:hover:not(:disabled) { opacity: 0.9; border-color: var(--dsw-alias-accent-primary, #3b82f6); }
.dc-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.dc-btn-primary {
  background: var(--dsw-alias-accent-primary, #2563eb);
  border-color: transparent;
  color: #fff;
}
.dc-btn-danger { color: #ef4444; border-color: rgba(239, 68, 68, 0.45); }
.dc-btn-warn { color: #d97706; border-color: rgba(245, 158, 11, 0.5); }
.dc-btn-ok { color: #16a34a; border-color: rgba(34, 197, 94, 0.45); }
.dc-btn-sm { padding: 3px 8px; font-size: 11.5px; border-radius: 6px; }
.dc-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  background: rgba(128,128,128,0.14);
}
.dc-badge-ok { background: rgba(34,197,94,0.16); color: #16a34a; }
.dc-badge-warn { background: rgba(245,158,11,0.18); color: #d97706; }
.dc-badge-err { background: rgba(239,68,68,0.16); color: #dc2626; }
.dc-badge-run { background: rgba(59,130,246,0.16); color: #2563eb; }
.dc-code {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.14);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.48;
  overflow-x: auto;
  max-height: 360px;
  white-space: pre;
}
.dc-list { display: flex; flex-direction: column; gap: 8px; }
.dc-item {
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
  padding: 11px 13px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dc-item-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.dc-item-title { font-size: 13.5px; font-weight: 600; word-break: break-word; }
.dc-meta { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #646a73); display: flex; gap: 10px; flex-wrap: wrap; }
.dc-switch { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; cursor: pointer; user-select: none; }
.dc-toast { font-size: 12.5px; padding: 8px 12px; border-radius: 8px; background: rgba(34,197,94,0.14); color: #15803d; }
.dc-toast-err { background: rgba(239,68,68,0.14); color: #b91c1c; }
.dc-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06));
  cursor: pointer;
}
.dc-chip-active { border-color: #2563eb; background: rgba(37,99,235,0.14); color: #2563eb; font-weight: 600; }
.dc-diff-box {
  margin-top: 6px;
  padding: 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.08);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dc-log-row {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  padding: 3px 6px;
  border-radius: 4px;
  background: rgba(128,128,128,0.08);
  display: flex;
  gap: 8px;
}
.dc-card-info {
  border-color: rgba(59, 130, 246, 0.45);
  background: rgba(59, 130, 246, 0.07);
}
.dc-card-err {
  border-color: rgba(239, 68, 68, 0.5);
  background: rgba(239, 68, 68, 0.08);
}
.dc-banner-region { display: flex; flex-direction: column; gap: 10px; }
.dc-badge-muted { background: rgba(128,128,128,0.12); color: var(--dsw-alias-label-secondary, #646a73); }
.dc-select-sm, .dc-input-sm { padding: 4px 8px; font-size: 12px; border-radius: 6px; width: auto; }
.dc-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(128,128,128,0.05);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dc-checkbox { width: 15px; height: 15px; cursor: pointer; accent-color: var(--dsw-alias-accent-primary, #2563eb); }
.dc-chart { display: flex; flex-direction: column; gap: 8px; }
.dc-chart-row { display: grid; grid-template-columns: minmax(110px, 210px) 1fr minmax(90px, auto); align-items: center; gap: 10px; font-size: 12px; }
.dc-chart-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.dc-chart-track { height: 12px; border-radius: 999px; background: rgba(128,128,128,0.14); overflow: hidden; position: relative; }
.dc-chart-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #2563eb, #3b82f6); min-width: 2px; transition: width 0.2s ease; }
.dc-chart-fill-alt { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #16a34a, #22c55e); min-width: 2px; transition: width 0.2s ease; }
.dc-chart-val { text-align: right; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary, #646a73); white-space: nowrap; }
.dc-conflict-list {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.4);
  background: rgba(239, 68, 68, 0.08);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.dc-conflict-file { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #dc2626; word-break: break-all; }
.dc-charts-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 12px; }
.dc-timeline { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
.dc-tl-bar { display: flex; height: 8px; border-radius: 999px; overflow: hidden; background: rgba(128,128,128,0.14); gap: 1px; }
.dc-tl-seg { height: 100%; min-width: 3px; }
.dc-tl-queued { background: #94a3b8; }
.dc-tl-running { background: #2563eb; }
.dc-tl-waiting_input { background: #f59e0b; }
.dc-tl-verifying { background: #0891b2; }
.dc-tl-rework { background: #ea580c; }
.dc-tl-done { background: #16a34a; }
.dc-tl-error { background: #dc2626; }
.dc-tl-cancelled { background: #64748b; }
.dc-tl-budget_tripped { background: #9333ea; }
.dc-tl-legend { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary, #646a73); }
`;

    function ensureStyles() {
      if (document.getElementById(STYLE_ID)) return () => {};
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = CSS_TEXT;
      document.head.appendChild(el);
      return () => { el.remove(); };
    }

    async function apiRequest(url, options) {
      const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
      const text = await res.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function formatVersionLabel(raw) {
      const s = String(raw || '').trim();
      if (!s) return 'v1';
      if (/^v\d+$/i.test(s)) return `v${s.slice(1)}`;
      const semverMatch = s.match(/^v?(\d+)\.0\.0$/i);
      if (semverMatch) return `v${semverMatch[1]}`;
      return s.startsWith('v') ? s : `v${s}`;
    }

    function formatModel(m) {
      if (!m || !m.provider || !m.model) return '未设置';
      return `${m.provider} / ${m.model}${m.reasoningEffort ? ` (${m.reasoningEffort})` : ''}`;
    }

    function formatTokens(n) {
      const v = Number(n) || 0;
      const abs = Math.abs(v);
      if (abs >= 99995000) return `${(v / 100000000).toFixed(2)}亿`;
      if (abs >= 10000) {
        const wan = v / 10000;
        const r1 = Math.abs(Number(wan.toFixed(1)));
        return `${r1 >= 100 ? Math.round(wan) : wan.toFixed(1)}万`;
      }
      return String(Math.round(v));
    }

    function formatDuration(sec) {
      const s = Math.max(0, Math.round(Number(sec) || 0));
      if (s < 60) return `${s}s`;
      const m = Math.floor(s / 60);
      const r = s % 60;
      return r ? `${m}m ${r}s` : `${m}m`;
    }

    function statusMeta(task) {
      if (task.isStalled) return { label: `疑似卡死 (${formatDuration(task.lastActivityAgoSec)})`, cls: 'dc-badge dc-badge-err' };
      if (task.status === 'running') return { label: '执行中', cls: 'dc-badge dc-badge-run' };
      if (task.status === 'input-required') return { label: '等待审批/输入', cls: 'dc-badge dc-badge-warn' };
      if (task.status === 'budget-tripped') return { label: '预算熔断', cls: 'dc-badge dc-badge-err' };
      if (task.status === 'rolled-back') return { label: '已回滚', cls: 'dc-badge dc-badge-warn' };
      if (task.status === 'cancelled') return { label: '已中止', cls: 'dc-badge dc-badge-warn' };
      if (task.status === 'error') return { label: '异常', cls: 'dc-badge dc-badge-err' };
      if (task.stoppedEarly) return { label: '提前停步', cls: 'dc-badge dc-badge-warn' };
      if (task.verifyResult && !task.verifyResult.passed) return { label: '验收未通过', cls: 'dc-badge dc-badge-err' };
      return { label: '已完成', cls: 'dc-badge dc-badge-ok' };
    }

    function formatTime(iso) {
      if (!iso) return '';
      try { return new Date(iso).toLocaleTimeString(); } catch { return String(iso); }
    }

    function normalizePathKey(p) {
      return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    }

    function resolveWorktreeStatus(wt, tasks) {
      const existsOnDisk = wt?.existsOnDisk !== false;
      const dirtyCount = existsOnDisk ? (Number(wt?.dirtyCount) || 0) : null;
      const commitsAhead = existsOnDisk && wt?.commitsAhead !== undefined && wt?.commitsAhead !== null
        ? Number(wt.commitsAhead)
        : null;
      const unmergedCommits = existsOnDisk && wt?.unmergedCommits !== undefined && wt?.unmergedCommits !== null
        ? Number(wt.unmergedCommits)
        : null;
      const mergedIntoTarget = Boolean(existsOnDisk && wt?.mergedIntoTarget);
      const cherryMerged = Boolean(existsOnDisk && wt?.cherryMerged);
      const targetBranch = wt?.targetBranch || '主分支';

      let linkedTask = wt?.linkedTask || null;
      if (!linkedTask && Array.isArray(tasks) && tasks.length > 0) {
        const wtKeys = [normalizePathKey(wt?.worktreeRoot), normalizePathKey(wt?.taskCwd)].filter(Boolean);
        const matches = tasks.filter((t) => {
          const tk = normalizePathKey(t?.cwd);
          return tk && wtKeys.includes(tk);
        });
        if (matches.length > 0) {
          matches.sort((a, b) => {
            const rank = (s) => (s === 'running' ? 3 : (s === 'input-required' ? 2 : 1));
            const rd = rank(b?.status) - rank(a?.status);
            if (rd !== 0) return rd;
            return (Date.parse(b?.updatedAt || '') || 0) - (Date.parse(a?.updatedAt || '') || 0);
          });
          const best = matches[0];
          linkedTask = {
            sessionId: best.sessionId,
            title: best.title || best.sessionId,
            status: best.status || 'idle',
            stopReason: best.stopReason || '',
            stoppedEarly: Boolean(best.stoppedEarly),
            isStalled: Boolean(best.isStalled),
            elapsedSec: Number(best.elapsedSec) || 0,
            lastActivityAgoSec: best.lastActivityAgoSec !== undefined ? Number(best.lastActivityAgoSec) : null,
            toolCallCount: Number(best.toolCallCount) || 0,
            lastToolName: best.lastToolName || '',
            totalTokens: (Number(best.inputTokens) || 0) + (Number(best.outputTokens) || 0),
            lastError: best.lastError || '',
            verifyPassed: best.verifyResult ? Boolean(best.verifyResult.passed) : null,
            updatedAt: best.updatedAt || '',
            createdAt: best.createdAt || '',
          };
        }
      }

      let status = 'orphan';
      if (!existsOnDisk) status = 'missing';
      else if (linkedTask?.isStalled) status = 'stalled';
      else if (linkedTask?.status === 'running') status = 'running';
      else if (linkedTask?.status === 'input-required') status = 'input-required';
      else if (linkedTask?.status === 'budget-tripped') status = 'budget-tripped';
      else if (linkedTask?.status === 'error') status = 'error';
      else if (linkedTask?.status === 'cancelled') status = 'cancelled';
      else if (linkedTask) status = 'completed';
      else if (wt?.status && wt.status !== 'orphan') status = wt.status;

      let badge;
      let feedbackText;
      if (status === 'missing') {
        badge = { label: '目录已删除（残留记录）', cls: 'dc-badge dc-badge-muted' };
        feedbackText = wt?.branchExists
          ? '本地工作区目录已不存在，仅剩 git 分支与历史元数据，可点击「清除记录」。'
          : '本地工作区目录与分支均已不存在（可能已合并清理），仅剩历史元数据，可安全点击「清除记录」。';
      } else if (status === 'stalled') {
        const ago = linkedTask?.lastActivityAgoSec;
        badge = { label: `⚠ 疑似卡死${ago ? ` (${formatDuration(ago)})` : ''}`, cls: 'dc-badge dc-badge-err' };
        feedbackText = '关联任务长时间无新活动，建议点开任务「实时日志」排查或手动介入。';
      } else if (status === 'running') {
        badge = { label: '● 正常运行中', cls: 'dc-badge dc-badge-run' };
        if (dirtyCount > 0) feedbackText = `任务正在隔离目录中正常运行，已产生 ${dirtyCount} 个未提交改动；请勿手动清理。`;
        else if (commitsAhead > 0) feedbackText = `任务正在正常运行，已有 ${commitsAhead} 个新提交；请勿手动清理。`;
        else feedbackText = '任务正在正常运行（可能处于读代码/分析阶段，暂未修改文件）；请勿手动清理。';
      } else if (status === 'input-required') {
        badge = { label: '⏳ 等待审批', cls: 'dc-badge dc-badge-warn' };
        feedbackText = '任务暂停等待审批或用户输入，请前往任务卡片处理；请勿手动清理。';
      } else if (status === 'budget-tripped') {
        badge = { label: '预算熔断', cls: 'dc-badge dc-badge-err' };
        feedbackText = '关联任务触发预算熔断已停止，可检查改动后决定合并或清理。';
      } else if (status === 'error') {
        badge = { label: '任务异常', cls: 'dc-badge dc-badge-err' };
        feedbackText = linkedTask?.lastError
          ? `关联任务异常退出：${linkedTask.lastError}`
          : '关联任务异常退出，建议检查改动后决定重试、合并或清理。';
      } else if (status === 'cancelled') {
        badge = { label: '已中止', cls: 'dc-badge dc-badge-warn' };
        feedbackText = (dirtyCount > 0 || commitsAhead > 0)
          ? '关联任务已被中止，但目录内仍有未合并改动/提交，请先预演合并或确认后再清理。'
          : '关联任务已被中止，工作区无新改动/提交，可安全清理或重试。';
      } else if (status === 'completed') {
        badge = { label: '任务已结束', cls: 'dc-badge dc-badge-ok' };
        if (mergedIntoTarget && dirtyCount === 0) {
          feedbackText = `已全部完成并合并至 ${targetBranch}（无未提交改动），系统将在宽限期后自动删除此 Worktree 与分支。`;
        } else if (mergedIntoTarget && dirtyCount > 0) {
          feedbackText = `提交已合并至 ${targetBranch}，但仍有 ${dirtyCount} 个未提交改动，暂不自动删除；请核对后清理。`;
        } else if (cherryMerged) {
          feedbackText = `改动内容疑似已通过 cherry-pick 合并至 ${targetBranch}，请核对后手动清理。`;
        } else if (dirtyCount > 0 || (unmergedCommits ?? commitsAhead ?? 0) > 0) {
          const pending = unmergedCommits !== null ? unmergedCommits : commitsAhead;
          feedbackText = `任务已结束，尚未合并至 ${targetBranch}：${[pending > 0 ? `未合并 ${pending} 个提交` : '', dirtyCount > 0 ? `${dirtyCount} 个未提交改动` : ''].filter(Boolean).join('、')}，建议先「预演合并」。`;
        } else {
          feedbackText = '任务已结束且工作区无新改动/提交，可确认后清理。';
        }
      } else {
        badge = { label: '未关联任务', cls: 'dc-badge dc-badge-muted' };
        if (mergedIntoTarget && dirtyCount === 0) {
          feedbackText = `已完成并合并至 ${targetBranch}（无未提交改动），系统将在宽限期后自动删除此 Worktree 与分支。`;
        } else if (mergedIntoTarget && dirtyCount > 0) {
          feedbackText = `提交已合并至 ${targetBranch}，但仍有 ${dirtyCount} 个未提交改动，暂不自动删除；请核对后清理。`;
        } else if (cherryMerged) {
          feedbackText = `改动内容疑似已通过 cherry-pick 合并至 ${targetBranch}，请核对后手动清理。`;
        } else if (dirtyCount > 0 || (unmergedCommits ?? commitsAhead ?? 0) > 0) {
          const pending = unmergedCommits !== null ? unmergedCommits : commitsAhead;
          feedbackText = `未匹配到当前热列表任务，且尚未合并至 ${targetBranch}：${[pending > 0 ? `未合并 ${pending} 个提交` : '', dirtyCount > 0 ? `${dirtyCount} 个未提交改动` : ''].filter(Boolean).join('、')}，请核对后再合并或清理。`;
        } else {
          feedbackText = '未匹配到当前热列表任务（可能已归档或手动创建），无未提交改动。';
        }
      }

      return {
        status,
        badge,
        feedbackText,
        existsOnDisk,
        branchExists: wt?.branchExists,
        dirtyCount,
        commitsAhead,
        unmergedCommits,
        mergedIntoTarget,
        cherryMerged,
        targetBranch,
        linkedTask,
        isActive: status === 'running' || status === 'input-required' || status === 'stalled',
      };
    }

    function formatWorktreeSummary(worktrees, tasks) {
      if (!Array.isArray(worktrees) || worktrees.length === 0) return '';
      let running = 0;
      let stalled = 0;
      let waiting = 0;
      let missing = 0;
      let finished = 0;
      let orphan = 0;
      for (const wt of worktrees) {
        const info = resolveWorktreeStatus(wt, tasks);
        if (info.status === 'running') running += 1;
        else if (info.status === 'stalled') stalled += 1;
        else if (info.status === 'input-required') waiting += 1;
        else if (info.status === 'missing') missing += 1;
        else if (info.status === 'orphan') orphan += 1;
        else finished += 1;
      }
      const parts = [];
      if (running) parts.push(`运行中 ${running}`);
      if (stalled) parts.push(`疑似卡死 ${stalled}`);
      if (waiting) parts.push(`待审批 ${waiting}`);
      if (finished) parts.push(`已结束/中止 ${finished}`);
      if (missing) parts.push(`残留记录 ${missing}`);
      if (orphan) parts.push(`未关联 ${orphan}`);
      return parts.join(' · ');
    }

    function buildClientSnippet(clientType, mcpPath) {
      const normalized = (mcpPath || '').replace(/\\/g, '/');
      if (clientType === 'codex') {
        return `[mcp_servers.dsh-commander]\ncommand = "node"\nargs = ["${normalized}"]`;
      }
      return JSON.stringify({
        mcpServers: {
          'dsh-commander': {
            command: 'node',
            args: [normalized],
          },
        },
      }, null, 2);
    }

    function SidebarIcon() {
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('circle', { cx: 12, cy: 12, r: 8 }),
        h('circle', { cx: 12, cy: 12, r: 3 }),
        h('path', { d: 'M12 2v3M12 19v3M2 12h3M19 12h3' }),
      );
    }

    function toNumDraft(val, fallback) {
      return val === undefined || val === null ? String(fallback) : String(val);
    }

    function parseNumDraft(str, fallback, min = 0) {
      if (str === '' || str === null || str === undefined) return fallback;
      const n = Number(str);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(min, Math.round(n));
    }

    async function apiRequestOptional(url, options) {
      try {
        return await apiRequest(url, options);
      } catch {
        return null;
      }
    }

    function formatCost(val) {
      if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
      return `$${Number(val).toFixed(4)}`;
    }

    function formatDateTime(iso) {
      if (!iso) return '';
      try { return new Date(iso).toLocaleString(); } catch { return String(iso); }
    }

    function basenamePath(p) {
      if (!p) return '';
      const norm = String(p).replace(/[\\/]+$/, '');
      const idx = Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\'));
      return idx >= 0 ? norm.slice(idx + 1) : norm;
    }

    function getTaskProject(task) {
      if (task?.appliedProfile?.name) return task.appliedProfile.name;
      if (task?.project) return task.project;
      if (task?.cwd) return basenamePath(task.cwd) || task.cwd;
      return '默认/未分组';
    }

    function normalizeRecoveryList(payload) {
      if (!payload) return [];
      if (Array.isArray(payload)) return payload;
      if (Array.isArray(payload.candidates)) return payload.candidates;
      if (Array.isArray(payload.items)) return payload.items;
      if (Array.isArray(payload.sessions)) return payload.sessions;
      return [];
    }

    function normalizeTemplatesList(payload) {
      if (!payload) return [];
      if (Array.isArray(payload)) return payload;
      if (Array.isArray(payload.templates)) return payload.templates;
      if (Array.isArray(payload.items)) return payload.items;
      return [];
    }

    function normalizeQueueState(payload, fallbackConcurrency, fallbackRunningCount = 0) {
      const fb = fallbackConcurrency || {};
      const src = payload?.queue || payload || {};
      const rawActive = src.active ?? src.activeTasks ?? fb.activeTasks ?? 0;
      const active = Math.max(Number(rawActive) || 0, Number(fallbackRunningCount) || 0);
      const queued = src.queued ?? src.queuedTasks ?? fb.queuedTasks ?? 0;
      const maxConcurrent = src.maxConcurrent ?? src.maxConcurrentTasks ?? fb.maxConcurrentTasks ?? 3;
      return {
        paused: Boolean(src.paused),
        active,
        queued: Number(queued) || 0,
        maxConcurrent: Number(maxConcurrent) || 3,
      };
    }

    function circuitStateMeta(item) {
      const st = item?.state || (item?.coolingDown ? 'open' : 'closed');
      if (st === 'open') return { state: 'open', label: '冷却', cls: 'dc-badge dc-badge-err' };
      if (st === 'half-open') return { state: 'half-open', label: '探测中', cls: 'dc-badge dc-badge-warn' };
      return { state: 'closed', label: '正常', cls: 'dc-badge dc-badge-ok' };
    }

    function triggerBlobDownload(content, filename, mimeType) {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function renderBarChart(opts) {
      const { title, rows, metric, metricOptions, onMetricChange, emptyText, valueFormatter, subFormatter, altColor } = opts;
      const maxVal = Math.max(0.0001, ...rows.map((r) => Number(r.value) || 0));
      return h('div', { className: 'dc-card' },
        h('div', { className: 'dc-card-title' },
          h('span', null, title),
          metricOptions && metricOptions.length > 0 ? h('div', { className: 'dc-row' },
            metricOptions.map((mo) => h('button', {
              key: mo.id,
              className: metric === mo.id ? 'dc-btn dc-btn-sm dc-btn-primary' : 'dc-btn dc-btn-sm',
              'aria-pressed': metric === mo.id,
              onClick: () => onMetricChange(mo.id),
            }, mo.label)),
          ) : null,
        ),
        rows.length === 0
          ? h('div', { className: 'dc-sub' }, emptyText)
          : h('div', { className: 'dc-chart', role: 'list', 'aria-label': title },
            rows.map((row) => {
              const rawVal = Math.max(0, Number(row.value) || 0);
              const pct = rawVal > 0 ? Math.max(2, Math.min(100, (rawVal / maxVal) * 100)) : 0;
              return h('div', { key: row.key, className: 'dc-chart-row', role: 'listitem' },
                h('span', { className: 'dc-chart-label', title: row.label }, row.label),
                h('div', { className: 'dc-chart-track', title: `${row.label}: ${valueFormatter(row)}` },
                  h('div', {
                    className: altColor ? 'dc-chart-fill-alt' : 'dc-chart-fill',
                    style: { width: `${pct}%` },
                  }),
                ),
                h('span', { className: 'dc-chart-val' },
                  valueFormatter(row),
                  subFormatter ? h('span', { style: { opacity: 0.72, marginLeft: 5, fontSize: 11 } }, subFormatter(row)) : null,
                ),
              );
            }),
          ),
      );
    }

    function CommanderPanel({ compact }) {
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [activeTab, setActiveTab] = useState('overview');
      const [taskFilter, setTaskFilter] = useState('all');
      const [taskSearch, setTaskSearch] = useState('');
      const [projectFilter, setProjectFilter] = useState('');
      const [selectedTaskIds, setSelectedTaskIds] = useState({});
      const [toast, setToast] = useState(null);
      const [draft, setDraft] = useState(null);
      const [numInputs, setNumInputs] = useState(null);
      const [modelSearch, setModelSearch] = useState('');
      const [providerFilter, setProviderFilter] = useState('');
      const [snippetTab, setSnippetTab] = useState('claude');
      const [expandedDiff, setExpandedDiff] = useState({});
      const [expandedLogs, setExpandedLogs] = useState({});
      const [switchOpen, setSwitchOpen] = useState({});
      const [replyInputs, setReplyInputs] = useState({});
      const [quickPrompt, setQuickPrompt] = useState('');
      const [quickCwd, setQuickCwd] = useState('');
      const [quickVerify, setQuickVerify] = useState('');
      const [quickTemplateId, setQuickTemplateId] = useState('');
      const [quickPriority, setQuickPriority] = useState('0');
      const [dispatching, setDispatching] = useState(false);
      const [previewing, setPreviewing] = useState(false);
      const [previewPlan, setPreviewPlan] = useState(null);
      const [newProfile, setNewProfile] = useState({ name: '', matchCwd: '', workspaceId: '', verifyCommand: '', maxTaskTokens: '' });
      const [newPrice, setNewPrice] = useState({ modelKey: '', inputPerM: '', outputPerM: '' });
      const [sseStatus, setSseStatus] = useState('connecting');
      const [queueInfo, setQueueInfo] = useState(null);
      const [templates, setTemplates] = useState([]);
      const [recoveryItems, setRecoveryItems] = useState([]);
      const [updateStatus, setUpdateStatus] = useState(null);
      const [worktreeResults, setWorktreeResults] = useState({});
      const [worktreeBusy, setWorktreeBusy] = useState({});
      const [modelChartMetric, setModelChartMetric] = useState('tokens');
      const [projectChartMetric, setProjectChartMetric] = useState('tokens');
      const [healthTick, setHealthTick] = useState(0);
      const [healthFetchedAt, setHealthFetchedAt] = useState(Date.now());
      const [tasksFetchedAt, setTasksFetchedAt] = useState(Date.now());
      const [editingTemplateId, setEditingTemplateId] = useState('');
      const [archiveQuery, setArchiveQuery] = useState('');
      const [archiveResults, setArchiveResults] = useState({ total: 0, items: [], loaded: false });
      const [archiveBusy, setArchiveBusy] = useState(false);
      const [webhookBusy, setWebhookBusy] = useState(false);
      const [templateDraft, setTemplateDraft] = useState({
        name: '',
        description: '',
        promptPrefix: '',
        role: '',
        verifyCommand: '',
        priority: '0',
      });
      const dirtyRef = useRef(false);
      const sseRefreshTimerRef = useRef(null);

      const showToast = useCallback((text, isError = false) => {
        setToast({ text, isError });
        setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 3800);
      }, []);

      const syncDraftFromConfig = useCallback((cfg) => {
        if (!cfg) return;
        setDraft({
          enabled: cfg.enabled,
          modelMode: cfg.modelMode || 'custom',
          provider: cfg.provider || '',
          model: cfg.model || '',
          reasoningEffort: cfg.reasoningEffort || '',
          autoFallbackEnabled: cfg.autoFallbackEnabled !== false,
          fallbackModels: Array.isArray(cfg.fallbackModels) ? cfg.fallbackModels : [],
          favoriteModels: Array.isArray(cfg.favoriteModels) ? cfg.favoriteModels : [],
          roleModels: cfg.roleModels || { coding: null, vision: null, reasoning: null },
          autoVisionSwitch: cfg.autoVisionSwitch !== false,
          autoEscalateOnRetry: cfg.autoEscalateOnRetry !== false,
          permissionPreset: cfg.permissionPreset || '',
          defaultWorkspaceId: cfg.defaultWorkspaceId || '',
          unmatchedWorkspacePolicy: cfg.unmatchedWorkspacePolicy || 'auto-create',
          autoTitleEnabled: cfg.autoTitleEnabled !== false,
          autoTitlePrefix: cfg.autoTitlePrefix || '',
          autoCheckpoint: cfg.autoCheckpoint !== false,
          autoContinueEnabled: cfg.autoContinueEnabled !== false,
          autoVerifyEnabled: cfg.autoVerifyEnabled !== false,
          defaultVerifyCommand: cfg.defaultVerifyCommand || '',
          fastVerifyCommand: cfg.fastVerifyCommand || '',
          fullVerifyCommand: cfg.fullVerifyCommand || '',
          safetyGuardEnabled: Boolean(cfg.safetyGuardEnabled),
          safetyMode: cfg.safetyMode === 'block' ? 'block' : 'warn',
          blockedPathGlobs: Array.isArray(cfg.blockedPathGlobs) ? cfg.blockedPathGlobs : [],
          blockedPathGlobsText: Array.isArray(cfg.blockedPathGlobs) ? cfg.blockedPathGlobs.join(', ') : '',
          maxChangedFiles: Number(cfg.maxChangedFiles) || 0,
          budgetGuardEnabled: Boolean(cfg.budgetGuardEnabled),
          workspaceSerialLock: cfg.workspaceSerialLock !== false,
          desktopNotificationsEnabled: cfg.desktopNotificationsEnabled !== false,
          notifySound: Boolean(cfg.notifySound),
          webhookEnabled: Boolean(cfg.webhookEnabled),
          webhookType: cfg.webhookType || 'generic',
          webhookUrl: cfg.webhookUrl || '',
          webhookSecret: cfg.webhookSecret || '',
          webhookTelegramChatId: cfg.webhookTelegramChatId || '',
          modelPricing: cfg.modelPricing || {},
          workspaceProfiles: Array.isArray(cfg.workspaceProfiles) ? cfg.workspaceProfiles : [],
          commanderWorkflowPrompt: cfg.commanderWorkflowPrompt || '',
          workerDeliveryPrompt: cfg.workerDeliveryPrompt || '',
          autoAttachWorkerPrompt: cfg.autoAttachWorkerPrompt !== false,
        });
        setNumInputs({
          checkpointMaxCount: toNumDraft(cfg.checkpointMaxCount, 20),
          checkpointMaxTotalMb: toNumDraft(cfg.checkpointMaxTotalMb, 200),
          maxAutoContinues: toNumDraft(cfg.maxAutoContinues, 5),
          maxVerifyRetries: toNumDraft(cfg.maxVerifyRetries, 2),
          verifyTimeoutSec: toNumDraft(cfg.verifyTimeoutSec, 120),
          maxChangedFiles: toNumDraft(cfg.maxChangedFiles, 0),
          maxTaskTokens: toNumDraft(cfg.maxTaskTokens, 500000),
          maxTaskTurns: toNumDraft(cfg.maxTaskTurns, 12),
          maxTaskDurationMin: toNumDraft(cfg.maxTaskDurationMin, 45),
          modelCooldownSec: toNumDraft(cfg.modelCooldownSec, 240),
          maxConcurrentTasks: toNumDraft(cfg.maxConcurrentTasks, 3),
          stallThresholdSec: toNumDraft(cfg.stallThresholdSec, 180),
        });
      }, []);

      const loadOptionalWave2 = useCallback(async () => {
        const [qRes, tRes, rRes, uRes] = await Promise.all([
          apiRequestOptional(ROUTES.queue),
          apiRequestOptional(ROUTES.templates),
          apiRequestOptional(ROUTES.recovery),
          apiRequestOptional(ROUTES.updateStatus),
        ]);
        if (qRes) setQueueInfo(qRes);
        if (tRes) setTemplates(normalizeTemplatesList(tRes));
        if (rRes) setRecoveryItems(normalizeRecoveryList(rRes));
        if (uRes) setUpdateStatus(uRes.updateStatus || uRes);
      }, []);

      const loadFullState = useCallback(async (forceSyncDraft = false) => {
        try {
          const data = await apiRequest(ROUTES.state);
          setState(data);
          const fetchedNow = Date.now();
          setHealthFetchedAt(fetchedNow);
          setTasksFetchedAt(fetchedNow);
          if (data.queue) setQueueInfo(data.queue);
          if (data.templates) setTemplates(normalizeTemplatesList(data.templates));
          if (data.crashRecovery) setRecoveryItems(normalizeRecoveryList(data.crashRecovery));
          if (data.updateStatus) setUpdateStatus(data.updateStatus);
          if (forceSyncDraft || !dirtyRef.current) {
            syncDraftFromConfig(data.config);
            dirtyRef.current = false;
          }
          void loadOptionalWave2();
        } catch (err) {
          showToast(`读取状态失败：${err.message}`, true);
        } finally {
          setLoading(false);
        }
      }, [showToast, syncDraftFromConfig, loadOptionalWave2]);

      const loadLiveState = useCallback(async () => {
        if (typeof document !== 'undefined' && document.hidden) return;
        try {
          const live = await apiRequest(ROUTES.live);
          setState((prev) => (prev ? { ...prev, ...live } : live));
          const liveNow = Date.now();
          if (live.modelHealth) setHealthFetchedAt(liveNow);
          if (Array.isArray(live.tasks)) setTasksFetchedAt(liveNow);
          if (live.queue) setQueueInfo(live.queue);
          if (live.crashRecovery) setRecoveryItems(normalizeRecoveryList(live.crashRecovery));
          if (live.updateStatus) setUpdateStatus(live.updateStatus);
          if (!dirtyRef.current && live.config) {
            syncDraftFromConfig(live.config);
          }
        } catch {
          // silent transient poll failure
        }
      }, [syncDraftFromConfig]);

      const refreshMeta = useCallback(async () => {
        try {
          const meta = await apiRequest(ROUTES.meta);
          setState((prev) => (prev ? { ...prev, ...meta } : meta));
          void loadOptionalWave2();
          showToast('已刷新模型目录与外部客户端状态');
        } catch (err) {
          showToast(`刷新元数据失败：${err.message}`, true);
        }
      }, [showToast, loadOptionalWave2]);

      useEffect(() => {
        void loadFullState(true);
        let disposed = false;
        let es = null;
        let pollTimer = null;
        let pollIntervalMs = 0;
        let reconnectTimer = null;

        const scheduleLiveRefresh = () => {
          if (sseRefreshTimerRef.current) return;
          sseRefreshTimerRef.current = setTimeout(() => {
            sseRefreshTimerRef.current = null;
            if (!disposed) void loadLiveState();
          }, 220);
        };

        const startPolling = (intervalMs = 5000) => {
          if (pollTimer && pollIntervalMs === intervalMs) return;
          stopPolling();
          if (disposed) return;
          pollIntervalMs = intervalMs;
          pollTimer = setInterval(() => {
            if (!disposed) void loadLiveState();
          }, intervalMs);
        };

        const stopPolling = () => {
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
          pollIntervalMs = 0;
        };

        const handleSsePayload = (ev) => {
          if (!ev || !ev.data) {
            scheduleLiveRefresh();
            return;
          }
          try {
            const payload = JSON.parse(ev.data);
            if (payload && typeof payload === 'object') {
              if (payload.tasks || payload.concurrency || payload.modelHealth || payload.stats || payload.worktrees || payload.checkpoints) {
                setState((prev) => (prev ? { ...prev, ...payload } : payload));
                const evtNow = Date.now();
                if (payload.modelHealth) setHealthFetchedAt(evtNow);
                if (Array.isArray(payload.tasks)) setTasksFetchedAt(evtNow);
              }
              if (payload.queue) setQueueInfo(payload.queue);
              if (payload.crashRecovery) setRecoveryItems(normalizeRecoveryList(payload.crashRecovery));
              if (payload.updateStatus) setUpdateStatus(payload.updateStatus);
              if (payload.templates) setTemplates(normalizeTemplatesList(payload.templates));
              if (payload.type === 'ping' || payload.type === 'heartbeat') return;
              if (!payload.tasks) scheduleLiveRefresh();
              return;
            }
          } catch {
            // non-JSON SSE message triggers refresh
          }
          scheduleLiveRefresh();
        };

        const connectSse = () => {
          if (disposed || typeof EventSource === 'undefined') {
            setSseStatus('fallback');
            startPolling(5000);
            return;
          }
          try {
            es = new EventSource(ROUTES.stream);
            es.onopen = () => {
              if (disposed) return;
              setSseStatus('connected');
              // Keep a low-frequency safety poll so quiet/stuck transitions never freeze the UI
              startPolling(10000);
              void loadLiveState();
            };
            es.onmessage = handleSsePayload;
            ['state', 'live', 'task', 'session', 'activity', 'queue', 'update', 'recovery'].forEach((evtName) => {
              es.addEventListener(evtName, handleSsePayload);
            });
            es.onerror = () => {
              if (disposed) return;
              setSseStatus('fallback');
              try { es.close(); } catch { /* ignore */ }
              es = null;
              startPolling(5000);
              if (!reconnectTimer) {
                reconnectTimer = setTimeout(() => {
                  reconnectTimer = null;
                  if (!disposed) connectSse();
                }, 15000);
              }
            };
          } catch {
            setSseStatus('fallback');
            startPolling(5000);
          }
        };

        connectSse();

        const onVis = () => {
          if (!document.hidden) void loadLiveState();
        };
        document.addEventListener('visibilitychange', onVis);
        return () => {
          disposed = true;
          stopPolling();
          if (reconnectTimer) clearTimeout(reconnectTimer);
          if (sseRefreshTimerRef.current) {
            clearTimeout(sseRefreshTimerRef.current);
            sseRefreshTimerRef.current = null;
          }
          if (es) {
            try { es.close(); } catch { /* ignore */ }
          }
          document.removeEventListener('visibilitychange', onVis);
        };
      }, [loadFullState, loadLiveState]);

      // Live countdown/elapsed tick while any model circuit-breaker is open or any task is running
      useEffect(() => {
        const hasOpen = (state?.modelHealth?.items || []).some((x) => (x.state || (x.coolingDown ? 'open' : 'closed')) === 'open' && (x.remainingSec || 0) > 0);
        const hasRunning = (state?.tasks || []).some((t) => t.status === 'running');
        if (!hasOpen && !hasRunning) return () => {};
        const id = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          setHealthTick((n) => n + 1);
        }, 1000);
        return () => clearInterval(id);
      }, [state?.modelHealth, state?.tasks]);

      // Refresh expanded logs only while the Tasks tab is active
      useEffect(() => {
        if (activeTab !== 'tasks') return;
        const openIds = Object.keys(expandedLogs).filter((id) => expandedLogs[id]?.open);
        if (openIds.length === 0) return;
        let cancelled = false;
        (async () => {
          for (const sid of openIds) {
            try {
              const res = await apiRequest(ROUTES.logs, { method: 'POST', body: JSON.stringify({ sessionId: sid, limit: 40 }) });
              if (!cancelled) {
                setExpandedLogs((prev) => (prev[sid]?.open ? { ...prev, [sid]: { open: true, loading: false, items: res.logs || [] } } : prev));
              }
            } catch { /* ignore */ }
          }
        })();
        return () => { cancelled = true; };
      }, [activeTab, state?.tasks]);

      const updateDraft = (patch) => {
        dirtyRef.current = true;
        setDraft((prev) => ({ ...prev, ...patch }));
      };

      const updateNumInput = (key, rawVal) => {
        dirtyRef.current = true;
        setNumInputs((prev) => ({ ...prev, [key]: rawVal }));
      };

      // Isolated quick patch: NEVER submits unrelated unsaved draft edits!
      const saveExactPatch = async (patch, successMsg = '已更新配置') => {
        setSaving(true);
        try {
          const res = await apiRequest(ROUTES.config, {
            method: 'POST',
            body: JSON.stringify(patch),
          });
          setState((prev) => (prev ? { ...prev, config: res.config, effectiveModel: res.effectiveModel } : prev));
          setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
          showToast(successMsg);
          void loadLiveState();
        } catch (err) {
          showToast(`保存失败：${err.message}`, true);
        } finally {
          setSaving(false);
        }
      };

      const saveFullConfig = async (successMsg = '配置已保存并立即生效') => {
        if (!draft || !numInputs) return;
        setSaving(true);
        try {
          const payload = {
            ...draft,
            blockedPathGlobs: String(draft.blockedPathGlobsText ?? (Array.isArray(draft.blockedPathGlobs) ? draft.blockedPathGlobs.join(',') : ''))
              .split(/[,\r\n]+/)
              .map((s) => s.trim())
              .filter(Boolean),
            checkpointMaxCount: parseNumDraft(numInputs.checkpointMaxCount, 20, 1),
            checkpointMaxTotalMb: parseNumDraft(numInputs.checkpointMaxTotalMb, 200, 20),
            maxAutoContinues: parseNumDraft(numInputs.maxAutoContinues, 5, 0),
            maxVerifyRetries: parseNumDraft(numInputs.maxVerifyRetries, 2, 0),
            verifyTimeoutSec: parseNumDraft(numInputs.verifyTimeoutSec, 120, 10),
            maxChangedFiles: parseNumDraft(numInputs.maxChangedFiles, 0, 0),
            maxTaskTokens: parseNumDraft(numInputs.maxTaskTokens, 500000, 0),
            maxTaskTurns: parseNumDraft(numInputs.maxTaskTurns, 12, 0),
            maxTaskDurationMin: parseNumDraft(numInputs.maxTaskDurationMin, 45, 0),
            modelCooldownSec: parseNumDraft(numInputs.modelCooldownSec, 240, 0),
            maxConcurrentTasks: parseNumDraft(numInputs.maxConcurrentTasks, 3, 1),
            stallThresholdSec: parseNumDraft(numInputs.stallThresholdSec, 180, 30),
          };
          const res = await apiRequest(ROUTES.config, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          dirtyRef.current = false;
          setState((prev) => (prev ? { ...prev, config: res.config, effectiveModel: res.effectiveModel } : prev));
          syncDraftFromConfig(res.config);
          showToast(successMsg);
        } catch (err) {
          showToast(`保存失败：${err.message}`, true);
        } finally {
          setSaving(false);
        }
      };

      const buildQuickDispatchPayload = (promptOverride = '') => {
        const rawPrompt = (promptOverride || quickPrompt).trim();
        const tpl = quickTemplateId ? templates.find((t) => t.id === quickTemplateId) : null;
        const prefix = tpl?.promptPrefix && !promptOverride ? String(tpl.promptPrefix).trim() : '';
        const prompt = prefix ? `${prefix}\n\n${rawPrompt}` : rawPrompt;
        const verifyCmd = quickVerify.trim() || (tpl?.verifyCommand || '').trim();
        const priorityVal = Number(quickPriority);
        return {
          rawPrompt,
          payload: {
            prompt,
            ...(quickCwd.trim() ? { cwd: quickCwd.trim() } : {}),
            ...(verifyCmd ? { verifyCommand: verifyCmd } : {}),
            ...(tpl?.role ? { role: tpl.role } : {}),
            ...(tpl?.id ? { templateId: tpl.id } : {}),
            ...(Number.isFinite(priorityVal) && priorityVal !== 0 ? { priority: priorityVal } : {}),
            wait: false,
          },
        };
      };

      const handlePreviewDispatch = async () => {
        const { rawPrompt, payload } = buildQuickDispatchPayload();
        setPreviewing(true);
        try {
          const res = await apiRequest(ROUTES.preview, {
            method: 'POST',
            body: JSON.stringify({ ...payload, prompt: rawPrompt || '(预览配置)' }),
          });
          setPreviewPlan(res);
        } catch (err) {
          showToast(`预览失败：${err.message}`, true);
        } finally {
          setPreviewing(false);
        }
      };

      const handleQuickDispatch = async (promptOverride = '') => {
        const { rawPrompt, payload } = buildQuickDispatchPayload(promptOverride);
        if (!rawPrompt) {
          showToast('请先输入测试派单内容', true);
          return;
        }
        setDispatching(true);
        try {
          if (previewPlan?.planDigest && !promptOverride) {
            try {
              const latestPlan = await apiRequest(ROUTES.preview, {
                method: 'POST',
                body: JSON.stringify(payload),
              });
              if (latestPlan?.planDigest && latestPlan.planDigest !== previewPlan.planDigest) {
                setPreviewPlan(latestPlan);
                showToast('检测到派单配置已变化，已按最新配置提交');
              }
            } catch { /* non-blocking drift check */ }
          }
          const res = await apiRequest(ROUTES.dispatch, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          if (!promptOverride) {
            setQuickPrompt('');
            setPreviewPlan(null);
          }
          showToast(`已派发任务「${res.title || res.sessionId}」，可切换「任务监控」查看实时日志`);
          setActiveTab('tasks');
          void loadLiveState();
        } catch (err) {
          showToast(`派单失败：${err.message}`, true);
        } finally {
          setDispatching(false);
        }
      };

      const handleToggleDiff = async (sessionId) => {
        if (expandedDiff[sessionId]?.open) {
          setExpandedDiff((p) => ({ ...p, [sessionId]: { open: false } }));
          return;
        }
        setExpandedDiff((p) => ({ ...p, [sessionId]: { open: true, loading: true } }));
        try {
          const [changesRes, diffRes] = await Promise.all([
            apiRequest(ROUTES.changes, { method: 'POST', body: JSON.stringify({ sessionId }) }),
            apiRequest(ROUTES.diff, { method: 'POST', body: JSON.stringify({ sessionId, maxChars: 18000 }) }),
          ]);
          setExpandedDiff((p) => ({ ...p, [sessionId]: { open: true, loading: false, changes: changesRes, diff: diffRes } }));
        } catch (err) {
          setExpandedDiff((p) => ({ ...p, [sessionId]: { open: true, loading: false, error: err.message } }));
        }
      };

      const handleToggleLogs = async (sessionId) => {
        if (expandedLogs[sessionId]?.open) {
          setExpandedLogs((p) => ({ ...p, [sessionId]: { open: false } }));
          return;
        }
        setExpandedLogs((p) => ({ ...p, [sessionId]: { open: true, loading: true, items: [] } }));
        try {
          const res = await apiRequest(ROUTES.logs, { method: 'POST', body: JSON.stringify({ sessionId, limit: 40 }) });
          setExpandedLogs((p) => ({ ...p, [sessionId]: { open: true, loading: false, items: res.logs || [] } }));
        } catch (err) {
          setExpandedLogs((p) => ({ ...p, [sessionId]: { open: true, loading: false, error: err.message, items: [] } }));
        }
      };

      const handleRollback = async (sessionId, files = []) => {
        const msg = files.length > 0
          ? `确认仅回滚这 ${files.length} 个文件（${files.join(', ')}）？`
          : '确认将该任务目录全量回滚到派单前检查点？未备份的新增文件会被删除。';
        if (!window.confirm(msg)) return;
        try {
          const res = await apiRequest(ROUTES.rollback, {
            method: 'POST',
            body: JSON.stringify({ sessionId, files }),
          });
          showToast(files.length > 0
            ? `已按文件回滚 ${res.filesAffected?.length || files.length} 个文件`
            : `已全量回滚（恢复 ${res.revertedFiles ?? res.restoredFiles ?? 0}，删新 ${res.removedNewFiles ?? 0}）`);
          setExpandedDiff((p) => ({ ...p, [sessionId]: { open: false } }));
          void loadLiveState();
        } catch (err) {
          showToast(`回滚失败：${err.message}`, true);
        }
      };

      const handleRespond = async (sessionId, decision, reply = '') => {
        try {
          await apiRequest(ROUTES.respond, {
            method: 'POST',
            body: JSON.stringify({ sessionId, decision, reply }),
          });
          setReplyInputs((p) => ({ ...p, [sessionId]: '' }));
          showToast(`已发送远程批复：${decision || '回复'}`);
          void loadLiveState();
        } catch (err) {
          showToast(`远程批复失败：${err.message}`, true);
        }
      };

      const handleSwitchTaskModel = async (sessionId, provider, model) => {
        try {
          await apiRequest(ROUTES.switchModel, {
            method: 'POST',
            body: JSON.stringify({ sessionId, provider, model }),
          });
          setSwitchOpen((p) => ({ ...p, [sessionId]: false }));
          showToast(`会话模型已切换为 ${provider}/${model}`);
          void loadLiveState();
        } catch (err) {
          showToast(`切模型失败：${err.message}`, true);
        }
      };

      const handleDeleteSession = async (sessionId) => {
        if (!window.confirm('确认彻底删除该会话及其本地检查点快照？')) return;
        try {
          await apiRequest(ROUTES.deleteSession, { method: 'POST', body: JSON.stringify({ sessionId }) });
          showToast('会话及检查点已删除');
          void loadLiveState();
        } catch (err) {
          showToast(`删除失败：${err.message}`, true);
        }
      };

      const handleDeleteCompletedSessions = async () => {
        const inactive = (state?.tasks || []).filter((t) => !['running', 'input-required', 'queued'].includes(t.status));
        if (inactive.length === 0) {
          showToast('当前没有可删除的已完工会话');
          return;
        }
        if (!window.confirm(`确认一键彻底删除全部 ${inactive.length} 个已完工/非活跃远程会话？\n\n这会同步移除它们在 DSH 左侧栏中的会话记录及本地检查点快照（运行中与待审批会话会自动保留）。`)) {
          return;
        }
        try {
          const res = await apiRequest(ROUTES.deleteCompleted, { method: 'POST', body: JSON.stringify({}) });
          showToast(`已彻底删除 ${res.deletedCount} 个已完工会话${res.skippedActiveCount ? `（保留 ${res.skippedActiveCount} 个活跃会话）` : ''}`);
          void loadLiveState();
        } catch (err) {
          showToast(`批量删除失败：${err.message}`, true);
        }
      };

      const handleNudge = async (sessionId) => {
        try {
          const res = await apiRequest(ROUTES.nudge, { method: 'POST', body: JSON.stringify({ sessionId }) });
          showToast(`已发送续推指令（第 ${res.autoContinueCount} 次）`);
          void loadLiveState();
        } catch (err) {
          showToast(`续推失败：${err.message}`, true);
        }
      };

      const handleVerify = async (sessionId) => {
        try {
          const res = await apiRequest(ROUTES.verify, { method: 'POST', body: JSON.stringify({ sessionId }) });
          showToast(res.passed ? `验收通过 (${formatDuration(res.durationMs / 1000)})` : `验收失败（退出码 ${res.exitCode}）`, !res.passed);
          void loadLiveState();
        } catch (err) {
          showToast(`验收失败：${err.message}`, true);
        }
      };

      const handleCancel = async (sessionId) => {
        try {
          await apiRequest(ROUTES.cancel, { method: 'POST', body: JSON.stringify({ sessionId }) });
          showToast('已请求中止该会话');
          void loadLiveState();
        } catch (err) {
          showToast(`中止失败：${err.message}`, true);
        }
      };

      const handleResetHealth = async (modelKey = '') => {
        try {
          const res = await apiRequest(ROUTES.resetModelHealth, { method: 'POST', body: JSON.stringify({ modelKey }) });
          setState((prev) => (prev ? { ...prev, modelHealth: res.modelHealth } : prev));
          showToast(modelKey ? `已复位模型 ${modelKey}` : '已复位全部模型健康状态');
        } catch (err) {
          showToast(`复位失败：${err.message}`, true);
        }
      };

      const handleGcCheckpoints = async (forceAll = false) => {
        try {
          const res = await apiRequest(ROUTES.gcCheckpoints, { method: 'POST', body: JSON.stringify({ forceAll }) });
          setState((prev) => (prev ? { ...prev, checkpoints: res.checkpoints } : prev));
          showToast(`已清理 ${res.removedCount} 份检查点，释放 ${res.freedMb} MB`);
        } catch (err) {
          showToast(`清理失败：${err.message}`, true);
        }
      };

      const handleInstallClient = async (clientId) => {
        try {
          const res = await apiRequest(ROUTES.installClient, { method: 'POST', body: JSON.stringify({ clientId }) });
          setState((prev) => (prev ? { ...prev, clients: res.clients } : prev));
          showToast(`已写入 ${res.name} 配置${res.warning ? `（${res.warning}）` : ''}`);
        } catch (err) {
          showToast(`写入配置失败：${err.message}`, true);
        }
      };

      const handleTestNotify = async () => {
        try {
          const res = await apiRequest(ROUTES.testNotify, { method: 'POST' });
          showToast(res.sent ? '已发送测试横幅通知（请看桌面右下角）' : `通知未发送：${res.reason || '未知'}`, !res.sent);
        } catch (err) {
          showToast(`通知测试失败：${err.message}`, true);
        }
      };

      const handleTestWebhook = async () => {
        if (!draft?.webhookUrl?.trim()) {
          showToast('请先填写 Webhook URL', true);
          return;
        }
        setWebhookBusy(true);
        try {
          const res = await apiRequest(ROUTES.testWebhook, {
            method: 'POST',
            body: JSON.stringify({
              webhookType: draft.webhookType || 'generic',
              webhookUrl: draft.webhookUrl.trim(),
              webhookSecret: draft.webhookSecret || '',
              webhookTelegramChatId: draft.webhookTelegramChatId || '',
            }),
          });
          showToast(res.sent ? `Webhook 测试成功（HTTP ${res.statusCode || 200}）` : `Webhook 测试失败：${res.error || res.reason || '未知'}`, !res.sent);
        } catch (err) {
          showToast(`Webhook 测试失败：${err.message}`, true);
        } finally {
          setWebhookBusy(false);
        }
      };

      const handleSearchArchive = async (qOverride) => {
        const q = qOverride !== undefined ? qOverride : archiveQuery;
        setArchiveBusy(true);
        try {
          const url = `${ROUTES.archive}?query=${encodeURIComponent(q.trim())}&limit=30`;
          const res = await apiRequest(url);
          setArchiveResults({ total: res.total || 0, items: res.items || [], loaded: true });
        } catch (err) {
          showToast(`冷归档查询失败：${err.message}`, true);
        } finally {
          setArchiveBusy(false);
        }
      };

      const handlePromoteTask = async (sessionId, target) => {
        try {
          const res = await apiRequest(ROUTES.promoteTask, {
            method: 'POST',
            body: JSON.stringify({ sessionId, target }),
          });
          if (target === 'template') showToast(`已沉淀为模板：${res.template?.name || ''}`);
          else if (target === 'repo-file') showToast(`已写入项目配置：${res.file || '.dsh-commander.json'}`);
          else showToast(`已保存为项目 Profile：${res.profile?.name || ''}`);
          void loadLiveState();
          void loadOptionalWave2();
        } catch (err) {
          showToast(`沉淀失败：${err.message}`, true);
        }
      };

      const handleExportReport = async (format) => {
        try {
          const url = `${ROUTES.exportReport}?format=${encodeURIComponent(format)}`;
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const text = await res.text();
          const dateTag = state?.stats?.todayDate || new Date().toISOString().slice(0, 10);
          if (format === 'markdown') {
            let md = text;
            try {
              const parsed = JSON.parse(text);
              if (parsed && typeof parsed.content === 'string') md = parsed.content;
              else if (parsed && typeof parsed.markdown === 'string') md = parsed.markdown;
              else if (parsed && typeof parsed.report === 'string') md = parsed.report;
            } catch { /* raw markdown text */ }
            triggerBlobDownload(md, `dsh-commander-report-${dateTag}.md`, 'text/markdown;charset=utf-8');
          } else {
            triggerBlobDownload(text, `dsh-commander-report-${dateTag}.json`, 'application/json;charset=utf-8');
          }
          showToast(`已导出 ${format === 'markdown' ? 'Markdown' : 'JSON'} 报告`);
        } catch (err) {
          showToast(`导出报告失败：${err.message}`, true);
        }
      };

      const handleQueueTogglePause = async (currentlyPaused) => {
        const action = currentlyPaused ? 'resume' : 'pause';
        try {
          const res = await apiRequest(ROUTES.queue, { method: 'POST', body: JSON.stringify({ action }) });
          setQueueInfo(res.queue || res);
          showToast(action === 'pause' ? '已暂停全局派单队列' : '已恢复全局派单队列');
          void loadLiveState();
        } catch (err) {
          showToast(`队列操作失败：${err.message}`, true);
        }
      };

      const handleTaskPriority = async (sessionId, priority) => {
        try {
          const res = await apiRequest(ROUTES.queue, {
            method: 'POST',
            body: JSON.stringify({ action: 'priority', sessionId, priority: Number(priority) || 0 }),
          });
          if (res.queue) setQueueInfo(res.queue);
          showToast(`已调整任务优先级为 ${Number(priority) > 0 ? '高 (+5)' : (Number(priority) < 0 ? '低 (-5)' : '默认 (0)')}`);
          void loadLiveState();
        } catch (err) {
          showToast(`调整优先级失败：${err.message}`, true);
        }
      };

      const handleBulkDeleteSelected = async () => {
        const ids = Object.keys(selectedTaskIds).filter((id) => selectedTaskIds[id]);
        if (ids.length === 0) return;
        if (!window.confirm(`确认批量彻底删除选中的 ${ids.length} 个会话及对应检查点快照？`)) return;
        try {
          const res = await apiRequest(ROUTES.bulkDelete, {
            method: 'POST',
            body: JSON.stringify({ sessionIds: ids }),
          });
          setSelectedTaskIds({});
          const deleted = res.deletedCount ?? res.deleted?.length ?? ids.length;
          const skipped = res.skippedCount ?? res.skipped?.length ?? 0;
          showToast(`已批量删除 ${deleted} 个会话${skipped ? `（跳过 ${skipped} 个）` : ''}`);
          void loadLiveState();
        } catch (err) {
          showToast(`批量删除失败：${err.message}`, true);
        }
      };

      const handleWorktreeMerge = async (wt, opts) => {
        const { dryRun = false, cleanup = false, deleteBranch = false } = opts || {};
        if (!dryRun) {
          const msg = cleanup
            ? `确认将 Worktree「${wt.branchName || wt.id}」合并到目标分支并清理目录及分支？${wt.dirtyCount > 0 ? `\n（存在 ${wt.dirtyCount} 个未提交改动，将自动提交后合并）` : ''}`
            : `确认将 Worktree「${wt.branchName || wt.id}」合并到目标分支？${wt.dirtyCount > 0 ? `\n（存在 ${wt.dirtyCount} 个未提交改动，将自动提交后合并）` : ''}`;
          if (!window.confirm(msg)) return;
        }
        setWorktreeBusy((p) => ({ ...p, [wt.id]: true }));
        try {
          const res = await apiRequest(ROUTES.worktreeMerge, {
            method: 'POST',
            body: JSON.stringify({
              id: wt.id,
              dryRun,
              autoCommit: !dryRun && (wt.dirtyCount || 0) > 0,
              cleanup,
              deleteBranch,
            }),
          });
          setWorktreeResults((p) => ({ ...p, [wt.id]: res }));
          if (res.worktrees) {
            setState((p) => (p ? { ...p, worktrees: res.worktrees } : p));
          } else if (!dryRun && cleanup) {
            void loadLiveState();
          }
          if (dryRun) {
            showToast(res.hasConflicts
              ? `预演检测到 ${res.conflictFiles?.length || 0} 个冲突文件`
              : `预演通过：领先 ${res.commitsAhead ?? 0} 个提交，无冲突`, Boolean(res.hasConflicts));
          } else {
            showToast(cleanup ? `已合并并清理 Worktree ${wt.branchName || wt.id}` : `已合并 Worktree ${wt.branchName || wt.id}`);
          }
        } catch (err) {
          setWorktreeResults((p) => ({ ...p, [wt.id]: { ok: false, message: err.message } }));
          showToast(`${dryRun ? '预演合并' : '合并'}失败：${err.message}`, true);
        } finally {
          setWorktreeBusy((p) => ({ ...p, [wt.id]: false }));
        }
      };

      const handleWorktreeCleanup = async (wt, info = null) => {
        const isMissing = info ? !info.existsOnDisk : wt?.existsOnDisk === false;
        const isActive = Boolean(info?.isActive);
        const promptText = isMissing
          ? `确认清除已删除 Worktree「${wt.branchName || wt.id}」的残留元数据记录？`
          : (isActive
            ? `⚠ 警告：当前仍有任务正在 Worktree「${wt.branchName || wt.id}」中运行！\n强行清理会导致该任务失败，确认继续？`
            : `确认清理 Worktree「${wt.branchName || wt.id}」及其分支？`);
        if (!window.confirm(promptText)) return;
        setWorktreeBusy((p) => ({ ...p, [wt.id]: true }));
        try {
          const res = await apiRequest(ROUTES.worktreeCleanup, {
            method: 'POST',
            body: JSON.stringify({ id: wt.id, deleteBranch: !isMissing }),
          });
          setState((p) => (p ? { ...p, worktrees: res.worktrees } : p));
          setWorktreeResults((p) => {
            const next = { ...p };
            delete next[wt.id];
            return next;
          });
          showToast(isMissing ? `已清除残留记录 ${wt.id}` : `已清理 Worktree ${wt.id}`);
        } catch (err) {
          showToast(`${isMissing ? '清除记录' : '清理'}失败：${err.message}`, true);
        } finally {
          setWorktreeBusy((p) => ({ ...p, [wt.id]: false }));
        }
      };

      const handleRecoveryAction = async (action, sessionId) => {
        try {
          const res = await apiRequest(ROUTES.recovery, {
            method: 'POST',
            body: JSON.stringify({ action, sessionId }),
          });
          if (res.candidates || res.items || res.sessions) {
            setRecoveryItems(normalizeRecoveryList(res));
          } else {
            setRecoveryItems((prev) => prev.filter((item) => item.sessionId !== sessionId));
          }
          showToast(action === 'resume' ? `已发起续跑任务 ${sessionId}` : `已忽略崩溃恢复提示 ${sessionId}`);
          if (action === 'resume') {
            setActiveTab('tasks');
            void loadLiveState();
          }
        } catch (err) {
          showToast(`${action === 'resume' ? '续跑' : '忽略'}失败：${err.message}`, true);
        }
      };

      const resetTemplateForm = () => {
        setEditingTemplateId('');
        setTemplateDraft({ name: '', description: '', promptPrefix: '', role: '', verifyCommand: '', priority: '0' });
      };

      const handleSaveTemplate = async () => {
        const name = templateDraft.name.trim();
        if (!name) {
          showToast('请填写模板名称', true);
          return;
        }
        const tplPayload = {
          name,
          description: templateDraft.description.trim(),
          promptPrefix: templateDraft.promptPrefix,
          role: templateDraft.role,
          verifyCommand: templateDraft.verifyCommand.trim(),
          priority: Number(templateDraft.priority) || 0,
        };
        try {
          const res = await apiRequest(ROUTES.templates, {
            method: 'POST',
            body: JSON.stringify({
              action: 'upsert',
              ...(editingTemplateId ? { id: editingTemplateId } : {}),
              template: tplPayload,
            }),
          });
          if (res.templates || res.items) {
            setTemplates(normalizeTemplatesList(res));
          } else {
            const refreshed = await apiRequestOptional(ROUTES.templates);
            if (refreshed) setTemplates(normalizeTemplatesList(refreshed));
          }
          showToast(editingTemplateId ? `已更新模板「${name}」` : `已创建模板「${name}」`);
          resetTemplateForm();
        } catch (err) {
          showToast(`保存模板失败：${err.message}`, true);
        }
      };

      const handleDeleteTemplate = async (tpl) => {
        if (!window.confirm(`确认删除自定义模板「${tpl.name || tpl.id}」？`)) return;
        try {
          const res = await apiRequest(ROUTES.templates, {
            method: 'POST',
            body: JSON.stringify({ action: 'delete', id: tpl.id }),
          });
          if (res.templates || res.items) {
            setTemplates(normalizeTemplatesList(res));
          } else {
            setTemplates((prev) => prev.filter((x) => x.id !== tpl.id));
          }
          if (editingTemplateId === tpl.id) resetTemplateForm();
          if (quickTemplateId === tpl.id) setQuickTemplateId('');
          showToast(`已删除模板「${tpl.name || tpl.id}」`);
        } catch (err) {
          showToast(`删除模板失败：${err.message}`, true);
        }
      };

      const flatModels = useMemo(() => {
        const groupsList = state?.catalog?.groups || [];
        const out = [];
        for (const g of groupsList) {
          for (const m of (g.models || [])) {
            out.push({
              provider: g.id,
              providerLabel: g.label || g.id,
              model: m.id,
              modelLabel: m.label || m.id,
              supportsImage: m.supportsImage,
              reasoningEfforts: m.reasoningEfforts || [],
              defaultEffort: m.defaultEffort || '',
            });
          }
        }
        return out;
      }, [state?.catalog?.groups]);

      const filteredModels = useMemo(() => {
        const q = modelSearch.trim().toLowerCase();
        return flatModels.filter((item) => {
          if (providerFilter && item.provider !== providerFilter) return false;
          if (!q) return true;
          return item.provider.toLowerCase().includes(q)
            || item.providerLabel.toLowerCase().includes(q)
            || item.model.toLowerCase().includes(q)
            || item.modelLabel.toLowerCase().includes(q);
        });
      }, [flatModels, modelSearch, providerFilter]);

      const currentModelMeta = useMemo(() => (
        flatModels.find((m) => m.provider === draft?.provider && m.model === draft?.model) || null
      ), [flatModels, draft?.provider, draft?.model]);

      const tasks = state?.tasks || [];

      const pendingApprovals = useMemo(() => tasks.filter((t) => t.status === 'input-required'), [tasks]);
      const runningCount = useMemo(() => tasks.filter((t) => t.status === 'running').length, [tasks]);
      const completedDeletableCount = useMemo(
        () => tasks.filter((t) => !['running', 'input-required', 'queued'].includes(t.status)).length,
        [tasks],
      );

      const projectOptions = useMemo(() => {
        const set = new Set();
        for (const t of tasks) {
          const proj = getTaskProject(t);
          if (proj) set.add(proj);
        }
        return [...set].sort();
      }, [tasks]);

      const filteredTasks = useMemo(() => {
        const q = taskSearch.trim().toLowerCase();
        return tasks.filter((t) => {
          if (taskFilter === 'running' && t.status !== 'running') return false;
          if (taskFilter === 'input-required' && t.status !== 'input-required') return false;
          if (taskFilter === 'idle' && !['idle', 'completed', 'done'].includes(t.status)) return false;
          if (taskFilter === 'error' && !(t.status === 'error' || t.isStalled || (t.verifyResult && !t.verifyResult.passed))) return false;
          if (taskFilter === 'budget-tripped' && !(t.status === 'budget-tripped' || t.budgetTripped)) return false;
          if (projectFilter && getTaskProject(t) !== projectFilter) return false;
          if (q) {
            const hay = `${t.title || ''} ${t.cwd || ''} ${t.sessionId || ''} ${getTaskProject(t)}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
      }, [tasks, taskFilter, taskSearch, projectFilter]);

      const modelChartRows = useMemo(() => {
        const raw = state?.stats?.byModel || [];
        return raw.map((item) => {
          const totalTokens = (Number(item.inputTokens) || 0) + (Number(item.outputTokens) || 0);
          const cost = item.estimatedCost === null || item.estimatedCost === undefined ? 0 : Number(item.estimatedCost) || 0;
          const calls = Number(item.dispatches) || 0;
          const value = modelChartMetric === 'cost' ? cost : (modelChartMetric === 'calls' ? calls : totalTokens);
          return {
            key: item.model || String(Math.random()),
            label: item.model || 'unknown',
            value,
            totalTokens,
            cost: item.estimatedCost,
            costEstimated: Boolean(item.costEstimated),
            calls,
            succeeded: item.succeeded,
            failed: item.failed,
          };
        }).sort((a, b) => b.value - a.value).slice(0, 8);
      }, [state?.stats?.byModel, modelChartMetric]);

      const projectChartRows = useMemo(() => {
        const raw = state?.stats?.byProject || [];
        return raw.map((item) => {
          const totalTokens = (Number(item.inputTokens) || 0) + (Number(item.outputTokens) || 0);
          const dispatches = Number(item.dispatches) || 0;
          const value = projectChartMetric === 'tasks' ? dispatches : totalTokens;
          return {
            key: item.project || String(Math.random()),
            label: item.project || '默认',
            value,
            totalTokens,
            dispatches,
            succeeded: Number(item.succeeded) || 0,
            failed: Number(item.failed) || 0,
          };
        }).sort((a, b) => b.value - a.value).slice(0, 8);
      }, [state?.stats?.byProject, projectChartMetric]);

      const healthItemsLive = useMemo(() => {
        const items = state?.modelHealth?.items || [];
        const elapsedSec = Math.max(0, Math.floor((Date.now() - healthFetchedAt) / 1000));
        return items.map((item) => {
          const meta = circuitStateMeta(item);
          if (meta.state === 'open') {
            const rem = Math.max(0, (Number(item.remainingSec) || 0) - elapsedSec);
            return {
              ...item,
              _cbState: rem > 0 ? 'open' : 'half-open',
              _remainingSec: rem,
            };
          }
          return {
            ...item,
            _cbState: meta.state,
            _remainingSec: Number(item.remainingSec) || 0,
          };
        });
      }, [state?.modelHealth?.items, healthFetchedAt, healthTick]);

      if (loading || !state || !draft || !numInputs) {
        return h('div', { className: compact ? 'dc-compact' : 'dc-page' }, '正在加载 DSH 指挥中心 v11...');
      }

      const groups = state.catalog?.groups || [];
      const effortOptions = currentModelMeta?.reasoningEfforts || [];
      const statsToday = state.stats?.today || {};
      const stats7 = state.stats?.last7Days || {};
      const health = state.modelHealth || { coolingCount: 0, items: [] };
      const coolingLiveCount = healthItemsLive.filter((x) => x._cbState === 'open').length;
      const halfOpenLiveCount = healthItemsLive.filter((x) => x._cbState === 'half-open').length;
      const checkpoints = state.checkpoints || { count: 0, totalMb: 0, maxCount: 20, maxTotalMb: 200 };
      const worktrees = state.worktrees || [];
      const autoCleanedWorktrees = Array.isArray(state.autoCleanedWorktrees) ? state.autoCleanedWorktrees : [];
      const queueState = normalizeQueueState(queueInfo, state.concurrency, runningCount);
      const activeUpdate = updateStatus || state.updateStatus || null;
      const activeRecovery = recoveryItems.length > 0 ? recoveryItems : normalizeRecoveryList(state.crashRecovery);

      const rawPresets = state.permissionPresets?.presets || [];
      const hasFullAccessPreset = rawPresets.some((p) => p.id === 'full-access');

      const filteredTaskIds = filteredTasks.map((t) => t.sessionId);
      const selectedCount = filteredTaskIds.filter((id) => selectedTaskIds[id]).length;
      const allFilteredSelected = filteredTaskIds.length > 0 && selectedCount === filteredTaskIds.length;
      const totalSelectedCount = Object.keys(selectedTaskIds).filter((id) => selectedTaskIds[id]).length;

      const worktreeSummary = formatWorktreeSummary(worktrees, state.tasks);
      const renderWorktreeList = () => h('div', { className: 'dc-list' },
        worktrees.map((wt) => {
          const wtRes = worktreeResults[wt.id];
          const busy = Boolean(worktreeBusy[wt.id]);
          const conflicts = Array.isArray(wtRes?.conflictFiles) ? wtRes.conflictFiles : [];
          const info = resolveWorktreeStatus(wt, state.tasks);
          const lt = info.linkedTask;
          const liveElapsed = lt && lt.status === 'running'
            ? Math.max(0, (Number(lt.elapsedSec) || 0) + Math.max(0, Math.floor((Date.now() - tasksFetchedAt) / 1000)))
            : (lt?.elapsedSec || 0);
          return h('div', { key: wt.id, className: 'dc-item' },
            h('div', { className: 'dc-item-top' },
              h('div', { className: 'dc-row' },
                h('span', { className: 'dc-item-title' }, wt.branchName || wt.id),
                h('span', { className: info.badge.cls }, info.badge.label),
                info.existsOnDisk
                  ? h('span', { className: (info.dirtyCount || 0) > 0 ? 'dc-badge dc-badge-warn' : 'dc-badge dc-badge-muted' },
                    (info.dirtyCount || 0) > 0 ? `未提交 ${info.dirtyCount}` : '无未提交改动')
                  : h('span', { className: 'dc-badge dc-badge-muted' },
                    info.branchExists ? '仅剩分支' : '分支已删除'),
                info.existsOnDisk && info.mergedIntoTarget
                  ? h('span', { className: 'dc-badge dc-badge-ok' }, `✓ 已合并至 ${info.targetBranch}`)
                  : (info.existsOnDisk && info.cherryMerged
                    ? h('span', { className: 'dc-badge dc-badge-warn' }, '疑似已合并（待核对）')
                    : (info.existsOnDisk && info.unmergedCommits !== null
                      ? h('span', { className: info.unmergedCommits > 0 ? 'dc-badge dc-badge-warn' : 'dc-badge dc-badge-muted' },
                        info.unmergedCommits > 0 ? `未合并 ${info.unmergedCommits} 提交` : '暂无新提交')
                      : (info.existsOnDisk && info.commitsAhead !== null
                        ? h('span', { className: info.commitsAhead > 0 ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-muted' },
                          info.commitsAhead > 0 ? `领先 ${info.commitsAhead} 提交` : '暂无新提交')
                        : null))),
                h('span', { className: wt.hasMeta ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-muted' },
                  wt.hasMeta ? '有元数据' : '无元数据'),
              ),
              h('div', { className: 'dc-row' },
                info.existsOnDisk ? h(React.Fragment, null,
                  h('button', {
                    className: 'dc-btn dc-btn-sm',
                    disabled: busy,
                    'aria-label': `预演合并 Worktree ${wt.branchName || wt.id}`,
                    onClick: () => void handleWorktreeMerge(wt, { dryRun: true }),
                  }, '预演合并'),
                  h('button', {
                    className: 'dc-btn dc-btn-sm dc-btn-primary',
                    disabled: busy,
                    'aria-label': `合并 Worktree ${wt.branchName || wt.id}`,
                    onClick: () => void handleWorktreeMerge(wt, { dryRun: false, cleanup: false, deleteBranch: false }),
                  }, '合并'),
                  h('button', {
                    className: 'dc-btn dc-btn-sm dc-btn-ok',
                    disabled: busy,
                    'aria-label': `合并并清理 Worktree ${wt.branchName || wt.id}`,
                    onClick: () => void handleWorktreeMerge(wt, { dryRun: false, cleanup: true, deleteBranch: true }),
                  }, '合并并清理'),
                ) : null,
                h('button', {
                  className: 'dc-btn dc-btn-sm dc-btn-danger',
                  disabled: busy,
                  'aria-label': `${info.existsOnDisk ? '清理 Worktree' : '清除残留记录'} ${wt.branchName || wt.id}`,
                  onClick: () => void handleWorktreeCleanup(wt, info),
                }, info.existsOnDisk ? '清理' : '清除记录'),
              ),
            ),
            h('div', { className: 'dc-sub', style: { color: info.status === 'stalled' || info.status === 'error' || info.status === 'budget-tripped' ? '#dc2626' : (info.status === 'running' ? '#2563eb' : undefined) } },
              `状态反馈：${info.feedbackText}`),
            lt ? h('div', { className: 'dc-meta' },
              h('span', null, `关联任务：${lt.title}`),
              h('span', null, `耗时：${formatDuration(liveElapsed)}`),
              h('span', null, `工具：${lt.toolCallCount || 0}${lt.lastToolName ? ` (${lt.lastToolName})` : ''}`),
              h('span', null, `Token：${formatTokens(lt.totalTokens || 0)}`),
              lt.updatedAt ? h('span', null, `最近更新：${formatTime(lt.updatedAt)}`) : null,
            ) : null,
            h('div', { className: 'dc-meta' },
              h('span', null, `ID：${wt.id}`),
              wt.sourceCwd ? h('span', null, `来源：${basenamePath(wt.sourceCwd)}`) : null,
              h('span', { style: { wordBreak: 'break-all' } }, `路径：${wt.worktreeRoot}`),
            ),
            wtRes ? h(React.Fragment, null,
              wtRes.hasConflicts
                ? h('div', { className: 'dc-conflict-list', role: 'status', 'aria-live': 'polite' },
                  h('span', { style: { fontWeight: 600, color: '#dc2626' } },
                    `⚠ 检测到合并冲突（${conflicts.length} 个文件，目标分支 ${wtRes.targetBranch || '当前分支'}）：`),
                  conflicts.map((cf) => h('span', { key: cf, className: 'dc-conflict-file' }, `• ${cf}`)),
                )
                : h('div', { className: wtRes.ok === false ? 'dc-sub' : 'dc-sub', style: { color: wtRes.ok === false ? '#dc2626' : '#16a34a' } },
                  wtRes.ok === false
                    ? `合并结果：${wtRes.message || wtRes.reason || '失败'}`
                    : (wtRes.dryRun
                      ? `预演通过：目标分支 ${wtRes.targetBranch || ''}，领先 ${wtRes.commitsAhead ?? 0} 个提交，无冲突${wtRes.wouldAutoCommit ? '（正式合并将自动提交未提交改动）' : ''}`
                      : `已成功合并到 ${wtRes.targetBranch || ''}${wtRes.commit ? ` (${wtRes.commit.slice(0, 8)})` : ''}`)),
            ) : null,
          );
        }),
      );

      const toggleFavorite = () => {
        if (!draft.provider || !draft.model) return;
        const favs = [...(draft.favoriteModels || [])];
        const idx = favs.findIndex((f) => f.provider === draft.provider && f.model === draft.model && (f.reasoningEffort || '') === (draft.reasoningEffort || ''));
        if (idx >= 0) {
          favs.splice(idx, 1);
          void saveExactPatch({ favoriteModels: favs }, '已从快捷槽位移除');
        } else {
          if (favs.length >= 8) { showToast('快捷槽位最多保存 8 个模型', true); return; }
          favs.push({
            id: `fav_${Date.now()}`,
            label: draft.model,
            provider: draft.provider,
            model: draft.model,
            reasoningEffort: draft.reasoningEffort || '',
          });
          void saveExactPatch({ favoriteModels: favs }, '已加入快捷槽位');
        }
      };

      const isCurrentFav = (draft.favoriteModels || []).some(
        (f) => f.provider === draft.provider && f.model === draft.model && (f.reasoningEffort || '') === (draft.reasoningEffort || ''),
      );

      const addFallback = (val) => {
        if (!val) return;
        const [p, ...rest] = val.split('::');
        const m = rest.join('::');
        if (!p || !m) return;
        const list = [...(draft.fallbackModels || [])];
        if (list.length >= 3) { showToast('最多配置 3 个备用模型', true); return; }
        if (list.some((x) => x.provider === p && x.model === m)) return;
        list.push({ provider: p, model: m, reasoningEffort: '' });
        updateDraft({ fallbackModels: list });
      };

      const setRoleModel = (roleKey, val) => {
        const nextRoles = { ...(draft.roleModels || {}) };
        if (!val) {
          nextRoles[roleKey] = null;
        } else {
          const [p, ...rest] = val.split('::');
          const m = rest.join('::');
          nextRoles[roleKey] = p && m ? { provider: p, model: m, reasoningEffort: '' } : null;
        }
        updateDraft({ roleModels: nextRoles });
      };

      const addProfile = () => {
        if (!newProfile.matchCwd.trim() && !newProfile.workspaceId.trim()) {
          showToast('请至少填写目录路径或选择一个工作区', true);
          return;
        }
        const list = [...(draft.workspaceProfiles || []), {
          id: `prof_${Date.now().toString(36)}`,
          name: newProfile.name.trim() || newProfile.matchCwd.trim() || newProfile.workspaceId,
          matchCwd: newProfile.matchCwd.trim(),
          workspaceId: newProfile.workspaceId.trim(),
          verifyCommand: newProfile.verifyCommand.trim(),
          maxTaskTokens: newProfile.maxTaskTokens ? Number(newProfile.maxTaskTokens) : -1,
        }];
        setNewProfile({ name: '', matchCwd: '', workspaceId: '', verifyCommand: '', maxTaskTokens: '' });
        void saveExactPatch({ workspaceProfiles: list }, '已新增项目 Profile');
      };

      const addPricing = () => {
        const key = newPrice.modelKey.trim();
        if (!key) { showToast('请填写模型名（如 provider/model）', true); return; }
        const nextPricing = {
          ...(draft.modelPricing || {}),
          [key]: {
            inputPerM: Number(newPrice.inputPerM) || 0,
            outputPerM: Number(newPrice.outputPerM) || 0,
          },
        };
        setNewPrice({ modelKey: '', inputPerM: '', outputPerM: '' });
        void saveExactPatch({ modelPricing: nextPricing }, `已保存 ${key} 单价`);
      };

      // Compact card for Plugins settings row
      if (compact) {
        return h('div', { className: 'dc-compact' },
          h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-title' },
              h('span', null, `DSH 指挥中心 ${formatVersionLabel(state.version)}`),
              h('div', { className: 'dc-row' },
                h('span', { className: state.bridge?.running ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-err' },
                  state.bridge?.running ? `在线 127.0.0.1:${state.bridge.port}` : '未运行'),
                h('span', { className: 'dc-badge' }, `当前模型：${formatModel(state.effectiveModel)}`),
              ),
            ),
            h('div', { className: 'dc-sub' }, '请在左侧栏打开「指挥中心」完整面板管理 4-Tab 调度台、项目 Profile、实时日志流与远程审批。'),
          ),
        );
      }

      return h('div', { className: 'dc-page' },
        h('div', { className: 'dc-wrap' },
          // Header
          h('div', { className: 'dc-header' },
            h('div', { className: 'dc-title-group' },
              h('h2', { className: 'dc-title' },
                'DSH 指挥中心',
                h('span', { className: 'dc-badge' }, formatVersionLabel(state.version)),
                h('span', { className: state.bridge?.running ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-err' },
                  state.bridge?.running ? `● 桥接在线 127.0.0.1:${state.bridge.port}` : '● 桥接未运行'),
                h('span', { className: sseStatus === 'connected' ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-muted' },
                  sseStatus === 'connected' ? '● SSE 实时推送' : '● 轮询 5s'),
                pendingApprovals.length > 0
                  ? h('span', { className: 'dc-badge dc-badge-warn' }, `⚠ ${pendingApprovals.length} 个待审批`)
                  : null,
                coolingLiveCount > 0
                  ? h('span', { className: 'dc-badge dc-badge-warn' }, `❄ ${coolingLiveCount} 个模型冷却中`)
                  : null,
                halfOpenLiveCount > 0
                  ? h('span', { className: 'dc-badge dc-badge-warn' }, `↻ ${halfOpenLiveCount} 个模型探测中`)
                  : null,
              ),
              h('div', { className: 'dc-sub' },
                `当前接单模型：${formatModel(state.effectiveModel)} · 并发 ${queueState.active}/${queueState.maxConcurrent} · 排队 ${queueState.queued}${queueState.paused ? '（已暂停）' : ''}`),
            ),
            h('div', { className: 'dc-row' },
              h('label', { className: 'dc-switch' },
                h('input', {
                  type: 'checkbox',
                  'aria-label': '允许外部 AI 指挥开关',
                  checked: Boolean(draft.enabled),
                  onChange: (e) => void saveExactPatch({ enabled: e.target.checked }, e.target.checked ? '已开启接单' : '已暂停接单'),
                }),
                draft.enabled ? '允许外部 AI 指挥' : '已暂停接单',
              ),
              h('button', { className: 'dc-btn', 'aria-label': '刷新模型目录与外部客户端状态', onClick: () => void refreshMeta() }, '刷新模型与客户端'),
              h('button', { className: 'dc-btn dc-btn-primary', disabled: saving, onClick: () => void saveFullConfig() },
                saving ? '保存中...' : '保存全部设置'),
            ),
          ),

          // Accessible banner / toast notification region
          h('div', { className: 'dc-banner-region', role: 'status', 'aria-live': 'polite' },
            toast ? h('div', { className: toast.isError ? 'dc-toast dc-toast-err' : 'dc-toast' }, toast.text) : null,

            // Plugin update banner
            activeUpdate && activeUpdate.updateAvailable ? h('div', { className: 'dc-card dc-card-info' },
              h('div', { className: 'dc-card-title' },
                h('div', { className: 'dc-row' },
                  h('span', null, `🆕 检测到插件新版本：${formatVersionLabel(activeUpdate.runningVersion || state.version)} → ${formatVersionLabel(activeUpdate.diskVersion)}`),
                  h('span', { className: activeUpdate.safeToRestart ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-warn' },
                    activeUpdate.safeToRestart ? '可安全重启' : '存在活跃任务，建议稍后重启'),
                ),
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  'aria-label': '重新检查更新状态',
                  onClick: () => void loadOptionalWave2(),
                }, '重新检查'),
              ),
              activeUpdate.message ? h('div', { className: 'dc-sub' }, activeUpdate.message) : null,
            ) : null,

            // Crash recovery candidates card
            activeRecovery.length > 0 ? h('div', { className: 'dc-card dc-card-warn' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `🛟 发现 ${activeRecovery.length} 个中断任务可恢复续跑`),
              ),
              h('div', { className: 'dc-list' },
                activeRecovery.map((item) => {
                  const sid = item.sessionId || item.id;
                  return h('div', { key: sid, className: 'dc-item' },
                    h('div', { className: 'dc-item-top' },
                      h('div', { className: 'dc-row' },
                        h('span', { className: 'dc-item-title' }, item.title || sid),
                        h('span', { className: 'dc-badge dc-badge-warn' }, item.reason || item.status || '上次中断'),
                      ),
                      h('div', { className: 'dc-row' },
                        h('button', {
                          className: 'dc-btn dc-btn-sm dc-btn-primary',
                          'aria-label': `一键续跑中断任务 ${item.title || sid}`,
                          onClick: () => void handleRecoveryAction('resume', sid),
                        }, '一键续跑'),
                        h('button', {
                          className: 'dc-btn dc-btn-sm',
                          'aria-label': `忽略中断任务 ${item.title || sid}`,
                          onClick: () => void handleRecoveryAction('dismiss', sid),
                        }, '忽略'),
                      ),
                    ),
                    h('div', { className: 'dc-meta' },
                      h('span', null, `会话：${sid}`),
                      item.cwd ? h('span', null, `目录：${item.cwd}`) : null,
                      (item.updatedAt || item.lastActivityAt || item.time)
                        ? h('span', null, `时间：${formatDateTime(item.updatedAt || item.lastActivityAt || item.time)}`)
                        : null,
                    ),
                  );
                }),
              ),
            ) : null,
          ),

          // 4-Tab Navigation
          h('div', { className: 'dc-tabs', role: 'tablist' },
            [
              { id: 'overview', label: '控制台总览' },
              { id: 'tasks', label: `任务监控 (${tasks.length}${runningCount ? ` · ${runningCount} 运行` : ''})` },
              { id: 'models', label: `模型与路由${coolingLiveCount ? ` (❄${coolingLiveCount})` : ''}${halfOpenLiveCount ? ` (↻${halfOpenLiveCount})` : ''}` },
              { id: 'advanced', label: `项目与高级 (${(draft.workspaceProfiles || []).length} Profile)` },
            ].map((tab) => h('button', {
              key: tab.id,
              role: 'tab',
              'aria-selected': activeTab === tab.id,
              className: activeTab === tab.id ? 'dc-tab dc-tab-active' : 'dc-tab',
              onClick: () => setActiveTab(tab.id),
            }, tab.label)),
          ),

          // ================= TAB 1: OVERVIEW =================
          activeTab === 'overview' ? h(React.Fragment, null,
            // Stats strip
            h('div', { className: 'dc-stats' },
              h('div', { className: 'dc-stat-box' },
                h('span', { className: 'dc-stat-label' }, '今日派单 / 7天'),
                h('span', { className: 'dc-stat-value' }, `${statsToday.dispatches || 0} / ${stats7.dispatches || 0}`),
                h('span', { className: 'dc-stat-sub' }, `完成 ${statsToday.succeeded || 0} · 回滚 ${statsToday.rolledBack || 0}`),
              ),
              h('div', { className: 'dc-stat-box' },
                h('span', { className: 'dc-stat-label' }, '今日 Token / 7天'),
                h('span', { className: 'dc-stat-value' }, `${formatTokens((statsToday.inputTokens || 0) + (statsToday.outputTokens || 0))} / ${formatTokens((stats7.inputTokens || 0) + (stats7.outputTokens || 0))}`),
                h('span', { className: 'dc-stat-sub' }, statsToday.estimatedCost !== null && statsToday.estimatedCost !== undefined
                  ? `估算费用 $${statsToday.estimatedCost} / 7天 $${stats7.estimatedCost ?? 0}`
                  : '在「模型与路由」配单价可算费用'),
              ),
              h('div', { className: 'dc-stat-box' },
                h('span', { className: 'dc-stat-label' }, '验收通过率 / 防偷停'),
                h('span', { className: 'dc-stat-value' }, `${statsToday.verifyPassed || 0}/${(statsToday.verifyPassed || 0) + (statsToday.verifyFailed || 0)}`),
                h('span', { className: 'dc-stat-sub' }, `自动续推 ${statsToday.autoContinues || 0} · 熔断 ${statsToday.budgetTripped || 0}`),
              ),
              h('div', { className: 'dc-stat-box' },
                h('span', { className: 'dc-stat-label' }, '检查点与并发'),
                h('span', { className: 'dc-stat-value' }, `${checkpoints.count} 份 (${checkpoints.totalMb} MB)`),
                h('span', { className: 'dc-stat-sub' }, `运行 ${Math.max(state.concurrency?.activeTasks || 0, runningCount)} · 锁目录 ${state.concurrency?.lockedWorkspaces || 0}`),
              ),
            ),

            // Model cooldown banner
            health.coolingCount > 0 ? h('div', { className: 'dc-card dc-card-warn' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `❄ 模型健康度断路器：${health.coolingCount} 个模型正在冷却（新单将自动绕行健康备用）`),
                h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleResetHealth('') }, '一键全部复位'),
              ),
              h('div', { className: 'dc-row' },
                health.items.filter((x) => x.coolingDown).map((item) => h('span', { key: item.modelKey, className: 'dc-badge dc-badge-warn' },
                  `${item.modelKey} · 剩余 ${item.remainingSec}s`,
                  h('button', {
                    className: 'dc-btn dc-btn-sm',
                    style: { padding: '0 5px', marginLeft: 4 },
                    onClick: () => void handleResetHealth(item.modelKey),
                  }, '复位'),
                )),
              ),
            ) : null,

            // Urgent Remote Approval cards
            pendingApprovals.length > 0 ? h('div', { className: 'dc-card dc-card-warn' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `🔔 待远程审批 / 等待输入 (${pendingApprovals.length})`),
              ),
              h('div', { className: 'dc-list' },
                pendingApprovals.map((task) => h('div', { key: task.sessionId, className: 'dc-item' },
                  h('div', { className: 'dc-item-top' },
                    h('span', { className: 'dc-item-title' }, task.title || task.sessionId),
                    h('span', { className: 'dc-badge dc-badge-warn' }, 'input-required'),
                  ),
                  h('div', { className: 'dc-sub' }, task.pendingInput ? JSON.stringify(task.pendingInput).slice(0, 220) : 'DSH 正在等待审批或人工回复'),
                  h('div', { className: 'dc-row' },
                    h('button', { className: 'dc-btn dc-btn-ok dc-btn-sm', onClick: () => void handleRespond(task.sessionId, 'approve') }, '✓ 批准执行'),
                    h('button', { className: 'dc-btn dc-btn-danger dc-btn-sm', onClick: () => void handleRespond(task.sessionId, 'deny') }, '✕ 拒绝'),
                    h('input', {
                      className: 'dc-input',
                      style: { maxWidth: 280 },
                      placeholder: '或输入文字回复继续...',
                      value: replyInputs[task.sessionId] || '',
                      onChange: (e) => setReplyInputs((p) => ({ ...p, [task.sessionId]: e.target.value })),
                    }),
                    h('button', {
                      className: 'dc-btn dc-btn-primary dc-btn-sm',
                      onClick: () => void handleRespond(task.sessionId, 'reply', replyInputs[task.sessionId] || ''),
                    }, '发送回复'),
                  ),
                )),
              ),
            ) : null,

            // Quick favorite model slots
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '⚡ 快捷模型槽位（单击立即切换）'),
                h('button', { className: 'dc-btn dc-btn-sm', onClick: () => setActiveTab('models') }, '管理模型与备用链 →'),
              ),
              (draft.favoriteModels || []).length > 0
                ? h('div', { className: 'dc-row' },
                  draft.favoriteModels.map((fav) => {
                    const active = draft.modelMode === 'custom' && draft.provider === fav.provider && draft.model === fav.model;
                    return h('button', {
                      key: fav.id,
                      className: active ? 'dc-chip dc-chip-active' : 'dc-chip',
                      onClick: () => void saveExactPatch({
                        modelMode: 'custom',
                        provider: fav.provider,
                        model: fav.model,
                        reasoningEffort: fav.reasoningEffort || '',
                      }, `已切换到 ${fav.provider}/${fav.model}`),
                    }, `${fav.label}${fav.reasoningEffort ? ` · ${fav.reasoningEffort}` : ''}`);
                  }),
                )
                : h('div', { className: 'dc-sub' }, '暂无快捷槽位，可前往「模型与路由」将常用模型收藏到此处。'),
            ),

            // Quick Test Dispatch
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '🚀 快速测试派单（直接验证当前模型、归组与验收链路）'),
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  disabled: dispatching,
                  onClick: () => void handleQuickDispatch('请汇报你当前的项目工作目录，列举根目录文件，并在回复末尾附上 [[TASK_DONE]]。'),
                }, '一键健康自测'),
              ),
              h('textarea', {
                className: 'dc-textarea',
                style: { minHeight: 72 },
                placeholder: '输入要派发给 DSH 的开发或排查任务...',
                value: quickPrompt,
                onChange: (e) => setQuickPrompt(e.target.value),
              }),
              h('div', { className: 'dc-grid' },
                h('input', {
                  className: 'dc-input',
                  'aria-label': '快速派单目标目录',
                  placeholder: '可选：目标目录 cwd（留空则走默认工作区）',
                  value: quickCwd,
                  onChange: (e) => setQuickCwd(e.target.value),
                }),
                h('input', {
                  className: 'dc-input',
                  'aria-label': '快速派单验收命令',
                  placeholder: '可选：自动验收命令（如 npm test）',
                  value: quickVerify,
                  onChange: (e) => setQuickVerify(e.target.value),
                }),
                h('select', {
                  className: 'dc-select',
                  'aria-label': '选择任务模板',
                  value: quickTemplateId,
                  onChange: (e) => {
                    const tid = e.target.value;
                    setQuickTemplateId(tid);
                    const tpl = templates.find((t) => t.id === tid);
                    if (tpl) {
                      if (tpl.verifyCommand && !quickVerify.trim()) setQuickVerify(tpl.verifyCommand);
                      if (tpl.priority !== undefined && tpl.priority !== null) setQuickPriority(String(tpl.priority));
                    }
                  },
                },
                  h('option', { value: '' }, '可选：不使用任务模板'),
                  templates.map((tpl) => h('option', { key: tpl.id, value: tpl.id },
                    `${tpl.name || tpl.id}${tpl.builtIn || tpl.builtin ? ' [内置]' : ''}`)),
                ),
                h('select', {
                  className: 'dc-select',
                  'aria-label': '选择任务优先级',
                  value: quickPriority,
                  onChange: (e) => setQuickPriority(e.target.value),
                },
                  h('option', { value: '5' }, '优先级：高 (+5)'),
                  h('option', { value: '0' }, '优先级：默认 (0)'),
                  h('option', { value: '-5' }, '优先级：低 (-5)'),
                ),
              ),
              quickTemplateId ? (() => {
                const tpl = templates.find((t) => t.id === quickTemplateId);
                return tpl ? h('div', { className: 'dc-sub' },
                  `已选模板「${tpl.name}」${tpl.role ? ` · 角色 ${tpl.role}` : ''}${tpl.promptPrefix ? ` · 前缀：${String(tpl.promptPrefix).slice(0, 80)}` : ''}`) : null;
              })() : null,
              h('div', { className: 'dc-row' },
                h('button', {
                  className: 'dc-btn',
                  disabled: previewing,
                  onClick: () => void handlePreviewDispatch(),
                }, previewing ? '预览中...' : '预览'),
                h('button', {
                  className: 'dc-btn dc-btn-primary',
                  disabled: dispatching || !quickPrompt.trim(),
                  onClick: () => void handleQuickDispatch(),
                }, dispatching ? '派单中...' : '立即派发给 DSH'),
              ),
              previewPlan ? h('div', { className: 'dc-card', style: { marginTop: '8px', padding: '10px 12px', fontSize: '12px' } },
                h('div', { className: 'dc-row', style: { justifyContent: 'space-between', marginBottom: '6px' } },
                  h('strong', null, `派单配置预览（只读 · 摘要 ${previewPlan.planDigest || '-'}）`),
                  h('button', { className: 'dc-btn dc-btn-sm', onClick: () => setPreviewPlan(null) }, '收起'),
                ),
                h('div', { className: 'dc-grid-2', style: { gap: '4px 12px' } },
                  h('span', null, `目录：${previewPlan.cwd?.value || '(空)'}（来源：${previewPlan.cwd?.source || 'none'}）`),
                  h('span', null, `模型：${previewPlan.model?.value || '(无)'}（来源：${previewPlan.model?.source || 'none'}）`),
                  h('span', null, `角色：${previewPlan.role?.value || '默认'}（来源：${previewPlan.role?.source || 'default'}）`),
                  h('span', null, `权限：${previewPlan.permissionPreset?.value || '默认'}（来源：${previewPlan.permissionPreset?.source || 'default'}）`),
                  h('span', null, `验收：${previewPlan.verifyCommand?.value || '无'}（来源：${previewPlan.verifyCommand?.source || 'default'}）`),
                  h('span', null, `护栏：${previewPlan.safetyMode?.value || 'warn'}（来源：${previewPlan.safetyMode?.source || 'global'}）`),
                  h('span', null, `优先级：${previewPlan.priority?.value ?? 0}（来源：${previewPlan.priority?.source || 'default'}）`),
                  h('span', null, `预算熔断：${previewPlan.budgetGuard?.enabled?.value ? `开启 (${previewPlan.budgetGuard.maxTaskTokens?.value} tok)` : '关闭'}`),
                ),
                Array.isArray(previewPlan.warnings) && previewPlan.warnings.length > 0
                  ? h('div', { style: { marginTop: '6px', color: '#d97706' } },
                    previewPlan.warnings.map((w, idx) => h('div', { key: `${w.code || 'w'}_${idx}` }, `提示：${w.message}`)))
                  : null,
              ) : null,
            ),

            // Charts & Export Report
            h('div', { className: 'dc-row', style: { justifyContent: 'space-between' } },
              h('span', { className: 'dc-sub' }, '近 7 天用量分布与报告导出'),
              h('div', { className: 'dc-row' },
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  'aria-label': '导出 Markdown 使用报告',
                  onClick: () => void handleExportReport('markdown'),
                }, '导出 Markdown'),
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  'aria-label': '导出 JSON 使用报告',
                  onClick: () => void handleExportReport('json'),
                }, '导出 JSON'),
              ),
            ),
            h('div', { className: 'dc-charts-grid' },
              renderBarChart({
                title: '模型消耗对比（近 7 天）',
                rows: modelChartRows,
                metric: modelChartMetric,
                metricOptions: [
                  { id: 'tokens', label: 'Token' },
                  { id: 'cost', label: '费用' },
                  { id: 'calls', label: '调用' },
                ],
                onMetricChange: setModelChartMetric,
                emptyText: '暂无模型用量统计记录。',
                valueFormatter: (r) => {
                  if (modelChartMetric === 'cost') return r.cost === null || r.cost === undefined ? 'N/A' : `${formatCost(r.cost)}${r.costEstimated ? '*' : ''}`;
                  if (modelChartMetric === 'calls') return `${r.calls} 次`;
                  return formatTokens(r.totalTokens);
                },
                subFormatter: (r) => {
                  if (modelChartMetric === 'cost') return `${r.calls}次`;
                  if (modelChartMetric === 'calls' && (r.succeeded !== undefined || r.failed !== undefined)) {
                    return `✓${r.succeeded || 0}/✕${r.failed || 0}`;
                  }
                  return r.cost !== null && r.cost !== undefined ? formatCost(r.cost) : `${r.calls}次`;
                },
              }),
              renderBarChart({
                title: '项目排行（近 7 天）',
                rows: projectChartRows,
                metric: projectChartMetric,
                metricOptions: [
                  { id: 'tokens', label: 'Token' },
                  { id: 'tasks', label: '任务数' },
                ],
                onMetricChange: setProjectChartMetric,
                emptyText: '暂无项目维度统计记录。',
                altColor: true,
                valueFormatter: (r) => (projectChartMetric === 'tasks' ? `${r.dispatches} 单` : formatTokens(r.totalTokens)),
                subFormatter: (r) => `✓${r.succeeded}/✕${r.failed}`,
              }),
            ),
          ) : null,

          // ================= TAB 2: TASKS =================
          activeTab === 'tasks' ? h(React.Fragment, null,
            // Global Queue Control Bar
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('div', { className: 'dc-row' },
                  h('span', null, '全局队列控制'),
                  h('span', { className: queueState.paused ? 'dc-badge dc-badge-warn' : 'dc-badge dc-badge-ok' },
                    queueState.paused ? '⏸ 已暂停派单' : '▶ 运行中'),
                  h('span', { className: 'dc-badge dc-badge-run' }, `活跃 ${queueState.active}`),
                  h('span', { className: 'dc-badge' }, `排队 ${queueState.queued}`),
                  h('span', { className: 'dc-badge dc-badge-muted' }, `并发上限 ${queueState.maxConcurrent}`),
                ),
                h('button', {
                  className: queueState.paused ? 'dc-btn dc-btn-sm dc-btn-ok' : 'dc-btn dc-btn-sm dc-btn-warn',
                  'aria-label': queueState.paused ? '恢复全局队列派单' : '暂停全局队列派单',
                  onClick: () => void handleQueueTogglePause(queueState.paused),
                }, queueState.paused ? '▶ 恢复队列' : '⏸ 暂停队列'),
              ),
            ),

            h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-title' },
              h('span', null, `任务实时监控 (${filteredTasks.length}/${tasks.length})`),
              h('div', { className: 'dc-row' },
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  disabled: completedDeletableCount === 0,
                  title: '仅从指挥中心列表移除已完成记录（保留 DSH 左侧栏会话）',
                  onClick: async () => {
                    await apiRequest(ROUTES.clear, { method: 'POST' });
                    showToast('已清理指挥中心已完成列表记录');
                    void loadLiveState();
                  },
                }, '仅清列表'),
                h('button', {
                  className: 'dc-btn dc-btn-sm dc-btn-danger',
                  disabled: completedDeletableCount === 0,
                  title: '彻底删除全部已完工的 DSH 远程会话与本地检查点快照（自动跳过运行中/待审批）',
                  onClick: () => void handleDeleteCompletedSessions(),
                }, `一键批量删除已完工远程会话 (${completedDeletableCount})`),
              ),
            ),

            // Search & Filter Toolbar
            h('div', { className: 'dc-toolbar' },
              h('div', { className: 'dc-row' },
                h('input', {
                  className: 'dc-input dc-input-sm',
                  style: { minWidth: 200 },
                  'aria-label': '搜索任务标题、目录或会话 ID',
                  placeholder: '搜索标题 / 目录 / sessionId...',
                  value: taskSearch,
                  onChange: (e) => setTaskSearch(e.target.value),
                }),
                h('select', {
                  className: 'dc-select dc-select-sm',
                  'aria-label': '按项目筛选任务',
                  value: projectFilter,
                  onChange: (e) => setProjectFilter(e.target.value),
                },
                  h('option', { value: '' }, `全部项目 (${projectOptions.length})`),
                  projectOptions.map((proj) => h('option', { key: proj, value: proj }, proj)),
                ),
              ),
              h('div', { className: 'dc-row' },
                [
                  { id: 'all', label: '全部' },
                  { id: 'running', label: '运行中' },
                  { id: 'input-required', label: '待审批' },
                  { id: 'idle', label: '空闲/完成' },
                  { id: 'error', label: '异常' },
                  { id: 'budget-tripped', label: '预算熔断' },
                ].map((f) => h('button', {
                  key: f.id,
                  className: taskFilter === f.id ? 'dc-btn dc-btn-sm dc-btn-primary' : 'dc-btn dc-btn-sm',
                  'aria-pressed': taskFilter === f.id,
                  onClick: () => setTaskFilter(f.id),
                }, f.label)),
              ),
            ),

            // Bulk Selection Bar
            filteredTasks.length > 0 ? h('div', { className: 'dc-row', style: { justifyContent: 'space-between' } },
              h('label', { className: 'dc-switch' },
                h('input', {
                  type: 'checkbox',
                  className: 'dc-checkbox',
                  'aria-label': '全选当前筛选的任务',
                  checked: allFilteredSelected,
                  onChange: (e) => {
                    const checked = e.target.checked;
                    setSelectedTaskIds((prev) => {
                      const next = { ...prev };
                      for (const id of filteredTaskIds) {
                        if (checked) next[id] = true;
                        else delete next[id];
                      }
                      return next;
                    });
                  },
                }),
                `全选当前筛选（已选 ${totalSelectedCount} 项）`,
              ),
              totalSelectedCount > 0 ? h('div', { className: 'dc-row' },
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  onClick: () => setSelectedTaskIds({}),
                }, '取消选择'),
                h('button', {
                  className: 'dc-btn dc-btn-sm dc-btn-danger',
                  'aria-label': `批量删除选中的 ${totalSelectedCount} 个任务`,
                  onClick: () => void handleBulkDeleteSelected(),
                }, `批量删除选中 (${totalSelectedCount})`),
              ) : null,
            ) : null,

            filteredTasks.length === 0
              ? h('div', { className: 'dc-sub' }, '当前筛选下暂无任务记录。')
              : h('div', { className: 'dc-list' },
                filteredTasks.map((task) => {
                  const sm = statusMeta(task);
                  const diffState = expandedDiff[task.sessionId];
                  const logState = expandedLogs[task.sessionId];
                  const swOpen = Boolean(switchOpen[task.sessionId]);
                  const isChecked = Boolean(selectedTaskIds[task.sessionId]);
                  const changedFiles = diffState?.changes?.available
                    ? [
                      ...(diffState.changes.added || []).map((f) => ({ op: '+', file: f })),
                      ...(diffState.changes.modified || []).map((f) => ({ op: '~', file: f })),
                      ...(diffState.changes.deleted || []).map((f) => ({ op: '-', file: f })),
                    ]
                    : [];

                  return h('div', { key: task.sessionId, className: 'dc-item' },
                    h('div', { className: 'dc-item-top' },
                      h('div', { className: 'dc-row' },
                        h('input', {
                          type: 'checkbox',
                          className: 'dc-checkbox',
                          'aria-label': `选中任务 ${task.title || task.sessionId}`,
                          checked: isChecked,
                          onChange: (e) => setSelectedTaskIds((prev) => {
                            const next = { ...prev };
                            if (e.target.checked) next[task.sessionId] = true;
                            else delete next[task.sessionId];
                            return next;
                          }),
                        }),
                        h('span', { className: 'dc-item-title' }, task.title || task.sessionId),
                        h('span', { className: sm.cls }, sm.label),
                        task.escalatedModel ? h('span', { className: 'dc-badge dc-badge-run' }, '已升级深思') : null,
                        task.appliedProfile ? h('span', { className: 'dc-badge' }, `Profile: ${task.appliedProfile.name}`) : null,
                        task.verifyResult
                          ? h('span', { className: task.verifyResult.passed ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-err' },
                            task.verifyResult.passed ? '验收通过' : `验收失败(${task.verifyResult.exitCode})`)
                          : null,
                      ),
                      h('div', { className: 'dc-row' },
                        h('select', {
                          className: 'dc-select dc-select-sm',
                          'aria-label': `调整任务 ${task.title || task.sessionId} 优先级`,
                          value: String(Number(task.priority) > 0 ? 5 : (Number(task.priority) < 0 ? -5 : 0)),
                          onChange: (e) => void handleTaskPriority(task.sessionId, e.target.value),
                        },
                          h('option', { value: '5' }, '高 +5'),
                          h('option', { value: '0' }, '默认 0'),
                          h('option', { value: '-5' }, '低 -5'),
                        ),
                        h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleToggleLogs(task.sessionId) },
                          logState?.open ? '收起日志' : '实时日志'),
                        h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleToggleDiff(task.sessionId) },
                          diffState?.open ? '收起 Diff' : `Diff (${task.changesSummary?.totalChanged ?? '?'})`),
                        h('button', {
                          className: 'dc-btn dc-btn-sm',
                          onClick: () => setSwitchOpen((p) => ({ ...p, [task.sessionId]: !p[task.sessionId] })),
                        }, '切模型'),
                        task.status !== 'running' && task.status !== 'budget-tripped'
                          ? h('button', { className: 'dc-btn dc-btn-sm dc-btn-warn', onClick: () => void handleNudge(task.sessionId) }, '催继续')
                          : null,
                        task.verifyCommand || task.fastVerifyCommand || task.fullVerifyCommand || draft.defaultVerifyCommand
                          ? h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleVerify(task.sessionId) }, '验收')
                          : null,
                        task.status !== 'running'
                          ? h('button', { className: 'dc-btn dc-btn-sm', title: '沉淀为可复用模板', onClick: () => void handlePromoteTask(task.sessionId, 'template') }, '存模板')
                          : null,
                        task.status !== 'running' && task.cwd
                          ? h('button', { className: 'dc-btn dc-btn-sm', title: '保存到项目 Profile', onClick: () => void handlePromoteTask(task.sessionId, 'profile') }, '存Profile')
                          : null,
                        task.checkpoint?.canRollback
                          ? h('button', { className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => void handleRollback(task.sessionId, []) }, '全量回滚')
                          : null,
                        task.status === 'running'
                          ? h('button', { className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => void handleCancel(task.sessionId) }, '中止')
                          : h('button', { className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => void handleDeleteSession(task.sessionId) }, '删除'),
                      ),
                    ),
                    h('div', { className: 'dc-meta' },
                      h('span', null, `模型：${formatModel(task.model)}`),
                      h('span', null, `耗时：${formatDuration(task.status === 'running'
                        ? Math.max(0, (Number(task.elapsedSec) || 0) + Math.max(0, Math.floor((Date.now() - tasksFetchedAt) / 1000)))
                        : task.elapsedSec)}`),
                      h('span', null, `工具：${task.toolCallCount || 0}${task.lastToolName ? ` (${task.lastToolName})` : ''}`),
                      h('span', null, `Token：${formatTokens((task.inputTokens || 0) + (task.outputTokens || 0))}`),
                      task.cwd ? h('span', null, `目录：${task.cwd}`) : null,
                      task.updatedAt ? h('span', null, `更新：${formatTime(task.updatedAt)}`) : null,
                    ),
                    task.lastError ? h('div', { className: 'dc-sub', style: { color: '#dc2626' } }, `报错：${task.lastError}`) : null,
                    task.safetyResult && !task.safetyResult.ok
                      ? h('div', { className: 'dc-sub', style: { color: task.safetyResult.blocked ? '#dc2626' : '#b45309' } },
                        `🛡 安全护栏（${task.safetyResult.blocked ? '已阻断' : '告警'}）：${(task.safetyResult.violations || []).join('；')}`)
                      : null,
                    Array.isArray(task.timelineSummary?.segments) && task.timelineSummary.segments.length > 0
                      ? h('div', { className: 'dc-timeline' },
                        h('div', { className: 'dc-tl-bar', title: task.timelineSummary.segments.map((s) => `${s.label} ${formatDuration(s.durationMs / 1000)}`).join(' → ') },
                          task.timelineSummary.segments.map((s, si) => h('div', {
                            key: `${s.phase}_${si}`,
                            className: `dc-tl-seg dc-tl-${s.phase}`,
                            style: { width: `${s.pct}%` },
                            title: `${s.label}：${formatDuration(s.durationMs / 1000)}${s.note ? ` (${s.note})` : ''}`,
                          })),
                        ),
                        h('div', { className: 'dc-tl-legend' },
                          task.timelineSummary.segments.map((s, si) => h('span', { key: `lg_${si}` }, `${s.label} ${formatDuration(s.durationMs / 1000)}`)),
                        ),
                      )
                      : null,

                    // Inline approval response bar if input-required
                    task.status === 'input-required' ? h('div', { className: 'dc-row' },
                      h('button', { className: 'dc-btn dc-btn-ok dc-btn-sm', onClick: () => void handleRespond(task.sessionId, 'approve') }, '✓ 远程批准'),
                      h('button', { className: 'dc-btn dc-btn-danger dc-btn-sm', onClick: () => void handleRespond(task.sessionId, 'deny') }, '✕ 拒绝'),
                      h('input', {
                        className: 'dc-input',
                        style: { maxWidth: 260 },
                        placeholder: '输入回复...',
                        value: replyInputs[task.sessionId] || '',
                        onChange: (e) => setReplyInputs((p) => ({ ...p, [task.sessionId]: e.target.value })),
                      }),
                      h('button', {
                        className: 'dc-btn dc-btn-primary dc-btn-sm',
                        onClick: () => void handleRespond(task.sessionId, 'reply', replyInputs[task.sessionId] || ''),
                      }, '发送'),
                    ) : null,

                    // Inline switch model bar
                    swOpen ? h('div', { className: 'dc-row' },
                      h('select', {
                        className: 'dc-select',
                        style: { maxWidth: 360 },
                        defaultValue: '',
                        onChange: (e) => {
                          const v = e.target.value;
                          if (!v) return;
                          const [p, ...rest] = v.split('::');
                          void handleSwitchTaskModel(task.sessionId, p, rest.join('::'));
                        },
                      },
                        h('option', { value: '' }, '选择要切换到的新模型...'),
                        flatModels.map((m) => h('option', { key: `${m.provider}::${m.model}`, value: `${m.provider}::${m.model}` }, `${m.providerLabel} / ${m.modelLabel}`)),
                      ),
                    ) : null,

                    // Live logs drawer
                    logState?.open ? h('div', { className: 'dc-diff-box' },
                      h('div', { className: 'dc-label' }, `实时工具与事件日志（最近 ${logState.items?.length || 0} 条）`),
                      logState.loading
                        ? h('span', { className: 'dc-sub' }, '加载日志中...')
                        : (logState.items || []).length === 0
                          ? h('span', { className: 'dc-sub' }, '暂无事件日志')
                          : h('div', { className: 'dc-list', style: { maxHeight: 220, overflowY: 'auto' } },
                            logState.items.map((ev, i) => h('div', { key: i, className: 'dc-log-row' },
                              h('span', { style: { opacity: 0.65 } }, formatTime(ev.time)),
                              h('span', { style: { fontWeight: 600 } }, `[${ev.type}]`),
                              h('span', null, ev.summary || ev.toolName || ev.status || ''),
                            )),
                          ),
                    ) : null,

                    // Unified Diff + Selective per-file rollback drawer
                    diffState?.open ? h('div', { className: 'dc-diff-box' },
                      diffState.loading
                        ? h('span', { className: 'dc-sub' }, '正在计算 Unified Diff...')
                        : diffState.error
                          ? h('span', { className: 'dc-sub', style: { color: '#dc2626' } }, diffState.error)
                          : h(React.Fragment, null,
                            h('div', { className: 'dc-label' },
                              diffState.changes?.available
                                ? `改动文件（${diffState.changes.kind}${diffState.changes.partialRollback ? ' · 部分快照' : ''}）：+${diffState.changes.added?.length || 0} ~${diffState.changes.modified?.length || 0} -${diffState.changes.deleted?.length || 0}`
                                : `无法计算改动：${diffState.changes?.reason || '未知'}`,
                            ),
                            changedFiles.length > 0 ? h('div', { className: 'dc-row' },
                              changedFiles.slice(0, 20).map((cf) => h('span', { key: cf.file, className: 'dc-badge' },
                                `${cf.op} ${cf.file}`,
                                task.checkpoint?.canRollback
                                  ? h('button', {
                                    className: 'dc-btn dc-btn-sm dc-btn-danger',
                                    style: { padding: '0 5px', marginLeft: 4 },
                                    onClick: () => void handleRollback(task.sessionId, [cf.file]),
                                  }, '单文件回滚')
                                  : null,
                              )),
                            ) : null,
                            h('pre', { className: 'dc-code' }, diffState.diff?.diff || diffState.changes?.diffStat || '（无代码补丁差异）'),
                          ),
                    ) : null,
                  );
                }),
              ),
          ),

            // Upgraded Worktree panel inside Tasks tab
            (worktrees.length > 0 || autoCleanedWorktrees.length > 0) ? h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `隔离 Worktree 管理 (${worktrees.length})`),
                worktreeSummary ? h('span', { className: 'dc-sub' }, worktreeSummary) : null,
              ),
              autoCleanedWorktrees.length > 0 ? h('div', { className: 'dc-sub', style: { color: '#16a34a' } },
                `✓ 已自动删除 ${autoCleanedWorktrees.length} 个已合并干净 Worktree：${autoCleanedWorktrees.slice(0, 5).map((x) => `${x.branchName || x.id} → ${x.targetBranch || 'main'}`).join('、')}`,
              ) : null,
              worktrees.length > 0 ? renderWorktreeList() : null,
            ) : null,

            // Cold Archive Search Card
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `历史冷归档检索（超出热列表 50 条的任务自动归档，当前 ${state.archiveStats?.count || 0} 条 · ${state.archiveStats?.sizeKb || 0} KB）`),
                h('button', { className: 'dc-btn dc-btn-sm', disabled: archiveBusy, onClick: () => void handleSearchArchive() }, archiveBusy ? '查询中...' : '检索归档'),
              ),
              h('div', { className: 'dc-row' },
                h('input', {
                  className: 'dc-input',
                  style: { flex: 1 },
                  placeholder: '输入关键词搜索已归档任务标题 / sessionId / 目录...',
                  value: archiveQuery,
                  onChange: (e) => setArchiveQuery(e.target.value),
                  onKeyDown: (e) => { if (e.key === 'Enter') void handleSearchArchive(); },
                }),
              ),
              archiveResults.loaded
                ? (archiveResults.items.length === 0
                  ? h('div', { className: 'dc-sub' }, '未检索到匹配的冷归档任务。')
                  : h('div', { className: 'dc-list' },
                    archiveResults.items.map((row, idx) => h('div', { key: `${row.sessionId}_${idx}`, className: 'dc-item' },
                      h('div', { className: 'dc-item-top' },
                        h('span', { className: 'dc-item-title' }, row.title || row.sessionId),
                        h('span', { className: 'dc-badge dc-badge-muted' }, row.status || 'archived'),
                      ),
                      h('div', { className: 'dc-meta' },
                        h('span', null, `归档：${formatDateTime(row.archivedAt)}`),
                        h('span', null, `Token：${formatTokens((row.inputTokens || 0) + (row.outputTokens || 0))}`),
                        row.cwd ? h('span', null, `目录：${row.cwd}`) : null,
                      ),
                    )),
                  ))
                : null,
            ),
          ) : null,

          // ================= TAB 3: MODELS & ROUTING =================
          activeTab === 'models' ? h(React.Fragment, null,
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '1. 接单主模型与搜索'),
                h('div', { className: 'dc-row' },
                  h('button', {
                    className: isCurrentFav ? 'dc-btn dc-btn-sm dc-btn-primary' : 'dc-btn dc-btn-sm',
                    disabled: draft.modelMode !== 'custom' || !draft.provider || !draft.model,
                    onClick: toggleFavorite,
                  }, isCurrentFav ? '★ 已在快捷槽位' : '☆ 收藏到快捷槽位'),
                  h('span', { className: 'dc-badge' }, `DSH 默认：${formatModel(state.dshDefaultModel)}`),
                ),
              ),
              h('div', { className: 'dc-row' },
                h('label', { className: 'dc-switch' },
                  h('input', { type: 'radio', name: 'dc-mm', checked: draft.modelMode === 'custom', onChange: () => updateDraft({ modelMode: 'custom' }) }),
                  '指定接单模型',
                ),
                h('label', { className: 'dc-switch' },
                  h('input', { type: 'radio', name: 'dc-mm', checked: draft.modelMode === 'dsh-default', onChange: () => updateDraft({ modelMode: 'dsh-default' }) }),
                  '跟随 DSH 当前默认模型',
                ),
              ),
              draft.modelMode === 'custom' ? h(React.Fragment, null,
                h('div', { className: 'dc-grid' },
                  h('div', { className: 'dc-field' },
                    h('label', { className: 'dc-label' }, '筛选提供方'),
                    h('select', { className: 'dc-select', value: providerFilter, onChange: (e) => setProviderFilter(e.target.value) },
                      h('option', { value: '' }, `全部提供方 (${groups.length})`),
                      groups.map((g) => h('option', { key: g.id, value: g.id }, `${g.label || g.id} (${g.models?.length || 0})`)),
                    ),
                  ),
                  h('div', { className: 'dc-field' },
                    h('label', { className: 'dc-label' }, '秒搜模型'),
                    h('input', { className: 'dc-input', placeholder: '例如 deepseek / claude / gpt / gemini', value: modelSearch, onChange: (e) => setModelSearch(e.target.value) }),
                  ),
                ),
                h('div', { className: 'dc-grid' },
                  h('div', { className: 'dc-field' },
                    h('label', { className: 'dc-label' }, `选定模型（匹配 ${filteredModels.length} 个）`),
                    h('select', {
                      className: 'dc-select',
                      value: draft.provider && draft.model ? `${draft.provider}::${draft.model}` : '',
                      onChange: (e) => {
                        const v = e.target.value;
                        if (!v) return updateDraft({ provider: '', model: '', reasoningEffort: '' });
                        const [p, ...rest] = v.split('::');
                        const m = rest.join('::');
                        const found = flatModels.find((x) => x.provider === p && x.model === m);
                        updateDraft({ provider: p, model: m, reasoningEffort: found?.defaultEffort || '' });
                      },
                    },
                      h('option', { value: '' }, '-- 请选择接单模型 --'),
                      filteredModels.map((item) => h('option', { key: `${item.provider}::${item.model}`, value: `${item.provider}::${item.model}` },
                        `${item.providerLabel} / ${item.modelLabel}${item.supportsImage ? ' [图]' : ''}`)),
                    ),
                  ),
                  h('div', { className: 'dc-field' },
                    h('label', { className: 'dc-label' }, '推理强度'),
                    effortOptions.length > 0
                      ? h('select', { className: 'dc-select', value: draft.reasoningEffort || '', onChange: (e) => updateDraft({ reasoningEffort: e.target.value }) },
                        h('option', { value: '' }, '模型默认'),
                        effortOptions.map((ef) => h('option', { key: ef, value: ef }, ef)),
                      )
                      : h('input', { className: 'dc-input', placeholder: '留空默认（如 low/medium/high）', value: draft.reasoningEffort || '', onChange: (e) => updateDraft({ reasoningEffort: e.target.value }) }),
                  ),
                ),
              ) : null,
            ),

            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '2. 角色自动路由 & 主/备故障切换链'),
                h('label', { className: 'dc-switch' },
                  h('input', { type: 'checkbox', checked: Boolean(draft.autoFallbackEnabled), onChange: (e) => updateDraft({ autoFallbackEnabled: e.target.checked }) }),
                  '主模型异常自动切备用',
                ),
              ),
              h('div', { className: 'dc-grid' },
                [
                  { key: 'coding', label: '常规编码模型' },
                  { key: 'vision', label: '视觉识图模型' },
                  { key: 'reasoning', label: '疑难深思模型' },
                ].map((r) => {
                  const cur = draft.roleModels?.[r.key];
                  return h('div', { key: r.key, className: 'dc-field' },
                    h('label', { className: 'dc-label' }, r.label),
                    h('select', {
                      className: 'dc-select',
                      value: cur ? `${cur.provider}::${cur.model}` : '',
                      onChange: (e) => setRoleModel(r.key, e.target.value),
                    },
                      h('option', { value: '' }, '未绑定（跟随主模型）'),
                      flatModels.map((m) => h('option', { key: `${r.key}_${m.provider}_${m.model}`, value: `${m.provider}::${m.model}` },
                        `${m.providerLabel} / ${m.modelLabel}${m.supportsImage ? ' [图]' : ''}`)),
                    ),
                  );
                }),
              ),
              h('div', { className: 'dc-row' },
                h('label', { className: 'dc-switch' },
                  h('input', { type: 'checkbox', checked: Boolean(draft.autoVisionSwitch), onChange: (e) => updateDraft({ autoVisionSwitch: e.target.checked }) }),
                  '带截图自动切视觉模型',
                ),
                h('label', { className: 'dc-switch' },
                  h('input', { type: 'checkbox', checked: Boolean(draft.autoEscalateOnRetry), onChange: (e) => updateDraft({ autoEscalateOnRetry: e.target.checked }) }),
                  '返工/验收失败自动升级深思模型',
                ),
              ),
              h('div', { className: 'dc-row' },
                (draft.fallbackModels || []).map((fb, idx) => h('span', { key: `${fb.provider}/${fb.model}`, className: 'dc-badge' },
                  `备用 #${idx + 1}: ${fb.provider}/${fb.model}`,
                  h('button', {
                    className: 'dc-btn dc-btn-sm',
                    style: { padding: '0 5px', marginLeft: 4 },
                    'aria-label': `移除备用模型 ${fb.provider}/${fb.model}`,
                    onClick: () => updateDraft({ fallbackModels: draft.fallbackModels.filter((_, i) => i !== idx) }),
                  }, '×'),
                )),
                (draft.fallbackModels || []).length < 3 ? h('select', {
                  className: 'dc-select',
                  style: { maxWidth: 280 },
                  value: '',
                  onChange: (e) => addFallback(e.target.value),
                },
                  h('option', { value: '' }, '+ 添加备用模型（最多 3 个）'),
                  flatModels.map((m) => h('option', { key: `fb_${m.provider}_${m.model}`, value: `${m.provider}::${m.model}` }, `${m.providerLabel} / ${m.modelLabel}`)),
                ) : null,
              ),
            ),

            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '3. 模型健康度断路器 & 单价费用表'),
                h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleResetHealth('') }, '重置全部健康状态'),
              ),
              h('div', { className: 'dc-grid' },
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '异常自动冷却时长（秒，0=关闭断路器）'),
                  h('input', { className: 'dc-input', type: 'number', value: numInputs.modelCooldownSec, onChange: (e) => updateNumInput('modelCooldownSec', e.target.value) }),
                ),
              ),
              healthItemsLive.length > 0 ? h('div', { className: 'dc-list' },
                healthItemsLive.map((item) => {
                  const cb = circuitStateMeta({ ...item, state: item._cbState, coolingDown: item._cbState === 'open' });
                  return h('div', { key: item.modelKey, className: 'dc-item-top' },
                    h('span', { className: 'dc-sub' }, `${item.modelKey} · 连续失败 ${item.failures} 次${item.lastError ? ` · ${item.lastError.slice(0, 70)}` : ''}`),
                    h('div', { className: 'dc-row' },
                      item.probeInFlight
                        ? h('span', { className: 'dc-badge dc-badge-run' }, '探测请求进行中')
                        : null,
                      h('span', { className: cb.cls },
                        cb.state === 'open' ? `冷却 (${item._remainingSec}s)` : cb.label),
                      h('button', {
                        className: 'dc-btn dc-btn-sm',
                        'aria-label': `复位模型 ${item.modelKey} 健康状态`,
                        onClick: () => void handleResetHealth(item.modelKey),
                      }, '复位'),
                    ),
                  );
                }),
              ) : h('div', { className: 'dc-sub' }, '所有模型均健康，暂无触发熔断冷却记录。'),

              h('div', { className: 'dc-label', style: { marginTop: 6 } }, '自定义模型单价（每百万 Token 美元，用于统计看板费用估算）'),
              h('div', { className: 'dc-row' },
                h('input', { className: 'dc-input', style: { maxWidth: 260 }, placeholder: 'provider/model（如 deepseek/deepseek-chat）', value: newPrice.modelKey, onChange: (e) => setNewPrice((p) => ({ ...p, modelKey: e.target.value })) }),
                h('input', { className: 'dc-input', style: { maxWidth: 130 }, placeholder: '输入 $/1M', value: newPrice.inputPerM, onChange: (e) => setNewPrice((p) => ({ ...p, inputPerM: e.target.value })) }),
                h('input', { className: 'dc-input', style: { maxWidth: 130 }, placeholder: '输出 $/1M', value: newPrice.outputPerM, onChange: (e) => setNewPrice((p) => ({ ...p, outputPerM: e.target.value })) }),
                h('button', { className: 'dc-btn dc-btn-sm', onClick: addPricing }, '+ 保存单价'),
              ),
              Object.keys(draft.modelPricing || {}).length > 0 ? h('div', { className: 'dc-row' },
                Object.entries(draft.modelPricing).map(([mk, pv]) => h('span', { key: mk, className: 'dc-badge' },
                  `${mk}: in $${pv.inputPerM} / out $${pv.outputPerM}`,
                  h('button', {
                    className: 'dc-btn dc-btn-sm',
                    style: { padding: '0 5px', marginLeft: 4 },
                    'aria-label': `删除单价 ${mk}`,
                    onClick: () => {
                      const next = { ...(draft.modelPricing || {}) };
                      delete next[mk];
                      void saveExactPatch({ modelPricing: next }, `已删除 ${mk} 单价`);
                    },
                  }, '×'),
                )),
              ) : null,
            ),
          ) : null,

          // ================= TAB 4: PROJECTS & ADVANCED =================
          activeTab === 'advanced' ? h(React.Fragment, null,
            // Workspace / Project Profiles
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '1. 项目 / 工作区级 Profile（支持按目录独立配验收命令与预算，也可在项目根目录放 .dsh-commander.json）'),
              ),
              h('div', { className: 'dc-grid' },
                h('input', { className: 'dc-input', placeholder: 'Profile 名称（如 前端项目）', value: newProfile.name, onChange: (e) => setNewProfile((p) => ({ ...p, name: e.target.value })) }),
                h('input', { className: 'dc-input', placeholder: '匹配目录路径（如 F:\\源码\\my-app）', value: newProfile.matchCwd, onChange: (e) => setNewProfile((p) => ({ ...p, matchCwd: e.target.value })) }),
                h('input', { className: 'dc-input', placeholder: '独立验收命令（如 npm run build && npm test）', value: newProfile.verifyCommand, onChange: (e) => setNewProfile((p) => ({ ...p, verifyCommand: e.target.value })) }),
                h('input', { className: 'dc-input', type: 'number', placeholder: '独立 Token 预算（留空用全局）', value: newProfile.maxTaskTokens, onChange: (e) => setNewProfile((p) => ({ ...p, maxTaskTokens: e.target.value })) }),
              ),
              h('div', { className: 'dc-row' },
                h('button', { className: 'dc-btn dc-btn-sm dc-btn-primary', onClick: addProfile }, '+ 新增项目 Profile'),
              ),
              (draft.workspaceProfiles || []).length > 0
                ? h('div', { className: 'dc-list' },
                  draft.workspaceProfiles.map((prof) => h('div', { key: prof.id, className: 'dc-item-top' },
                    h('span', { className: 'dc-sub' }, `${prof.name} · ${prof.matchCwd || prof.workspaceId}${prof.verifyCommand ? ` · 验收: ${prof.verifyCommand}` : ''}`),
                    h('button', {
                      className: 'dc-btn dc-btn-sm dc-btn-danger',
                      onClick: () => void saveExactPatch({ workspaceProfiles: draft.workspaceProfiles.filter((x) => x.id !== prof.id) }, '已删除 Profile'),
                    }, '删除'),
                  )),
                )
                : h('div', { className: 'dc-sub' }, '暂无项目 Profile，派单时自动使用下方全局默认值。'),
            ),

            // Verify Gate + Budget + Concurrency + Workspace Grouping
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' }, h('span', null, '2. 自动验收门禁、防烧额度熔断与归组策略')),
              h('div', { className: 'dc-row' },
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.autoVerifyEnabled), onChange: (e) => updateDraft({ autoVerifyEnabled: e.target.checked }) }), '自动验收门禁'),
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.autoContinueEnabled), onChange: (e) => updateDraft({ autoContinueEnabled: e.target.checked }) }), '防偷停自动续推'),
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.budgetGuardEnabled), onChange: (e) => updateDraft({ budgetGuardEnabled: e.target.checked }) }), '单任务防烧额度熔断'),
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.workspaceSerialLock), onChange: (e) => updateDraft({ workspaceSerialLock: e.target.checked }) }), '同目录串行防冲突锁'),
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.desktopNotificationsEnabled), onChange: (e) => updateDraft({ desktopNotificationsEnabled: e.target.checked }) }), '桌面不抢焦点通知'),
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.notifySound), onChange: (e) => updateDraft({ notifySound: e.target.checked }) }), '通知提示音'),
                h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleTestNotify() }, '测试通知'),
              ),
              h('div', { className: 'dc-grid' },
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '默认验收命令（Windows 已原生兼容 &&）'),
                  h('input', { className: 'dc-input', placeholder: '例如 npm run build && npm test', value: draft.defaultVerifyCommand || '', onChange: (e) => updateDraft({ defaultVerifyCommand: e.target.value }) }),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '分层验收：快速命令（fast） / 完整命令（full）'),
                  h('div', { className: 'dc-row' },
                    h('input', { className: 'dc-input', placeholder: 'fast: 如 npm run lint', value: draft.fastVerifyCommand || '', onChange: (e) => updateDraft({ fastVerifyCommand: e.target.value }) }),
                    h('input', { className: 'dc-input', placeholder: 'full: 如 npm test', value: draft.fullVerifyCommand || '', onChange: (e) => updateDraft({ fullVerifyCommand: e.target.value }) }),
                  ),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '验收失败自动打回次数 / 超时(秒)'),
                  h('div', { className: 'dc-row' },
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.maxVerifyRetries, onChange: (e) => updateNumInput('maxVerifyRetries', e.target.value) }),
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.verifyTimeoutSec, onChange: (e) => updateNumInput('verifyTimeoutSec', e.target.value) }),
                  ),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '单任务最大 Token（0=不限）'),
                  h('input', { className: 'dc-input', type: 'number', value: numInputs.maxTaskTokens, onChange: (e) => updateNumInput('maxTaskTokens', e.target.value) }),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '最大轮次 / 最长耗时(分) / 最大并发'),
                  h('div', { className: 'dc-row' },
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.maxTaskTurns, onChange: (e) => updateNumInput('maxTaskTurns', e.target.value) }),
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.maxTaskDurationMin, onChange: (e) => updateNumInput('maxTaskDurationMin', e.target.value) }),
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.maxConcurrentTasks, onChange: (e) => updateNumInput('maxConcurrentTasks', e.target.value) }),
                  ),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '默认权限预设'),
                  h('select', { className: 'dc-select', value: draft.permissionPreset || '', onChange: (e) => updateDraft({ permissionPreset: e.target.value }) },
                    !hasFullAccessPreset ? h('option', { value: 'full-access' }, '自动匹配最高免审批权限 (full-access)') : null,
                    rawPresets.map((p) => h('option', { key: p.id, value: p.id }, `${p.label}${p.sandbox ? ` · ${p.sandbox}` : ''}`)),
                  ),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '未匹配工作区归组策略 / 任务标题前缀'),
                  h('div', { className: 'dc-row' },
                    h('select', { className: 'dc-select', value: draft.unmatchedWorkspacePolicy, onChange: (e) => updateDraft({ unmatchedWorkspacePolicy: e.target.value }) },
                      h('option', { value: 'auto-create' }, '自动建工作区'),
                      h('option', { value: 'use-default' }, '归默认工作区'),
                      h('option', { value: 'ungrouped' }, '保持未分组'),
                    ),
                    h('input', { className: 'dc-input', placeholder: '标题前缀(如 [AGY])', value: draft.autoTitlePrefix || '', onChange: (e) => updateDraft({ autoTitlePrefix: e.target.value }) }),
                  ),
                ),
              ),
            ),

            // Safety Guard & Remote Webhook Card
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '2b. 变更安全护栏 & 远程 Webhook 推送'),
                h('button', { className: 'dc-btn dc-btn-sm', disabled: webhookBusy, onClick: () => void handleTestWebhook() }, webhookBusy ? '测试中...' : '发送测试 Webhook'),
              ),
              h('div', { className: 'dc-row' },
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.safetyGuardEnabled), onChange: (e) => updateDraft({ safetyGuardEnabled: e.target.checked }) }), '启用变更安全护栏'),
                h('select', { className: 'dc-select', style: { maxWidth: 160 }, value: draft.safetyMode || 'warn', onChange: (e) => updateDraft({ safetyMode: e.target.value }) },
                  h('option', { value: 'warn' }, '策略：仅告警 (warn)'),
                  h('option', { value: 'block' }, '策略：阻断打回 (block)'),
                ),
                h('label', { className: 'dc-switch' }, h('input', { type: 'checkbox', checked: Boolean(draft.webhookEnabled), onChange: (e) => updateDraft({ webhookEnabled: e.target.checked }) }), '启用远程 Webhook 推送'),
              ),
              h('div', { className: 'dc-grid' },
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '禁改路径 Glob（逗号分隔，如 .env*,**/*.pem）'),
                  h('input', {
                    className: 'dc-input',
                    placeholder: '.env*,**/*.pem,secrets/**',
                    value: draft.blockedPathGlobsText ?? (Array.isArray(draft.blockedPathGlobs) ? draft.blockedPathGlobs.join(', ') : ''),
                    onChange: (e) => updateDraft({ blockedPathGlobsText: e.target.value }),
                  }),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '单任务最大改动文件数（0=不限）'),
                  h('input', { className: 'dc-input', type: 'number', value: numInputs.maxChangedFiles, onChange: (e) => updateNumInput('maxChangedFiles', e.target.value) }),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, 'Webhook 渠道与地址'),
                  h('div', { className: 'dc-row' },
                    h('select', { className: 'dc-select', style: { maxWidth: 130 }, value: draft.webhookType || 'generic', onChange: (e) => updateDraft({ webhookType: e.target.value }) },
                      h('option', { value: 'generic' }, '通用 JSON'),
                      h('option', { value: 'feishu' }, '飞书'),
                      h('option', { value: 'dingtalk' }, '钉钉'),
                      h('option', { value: 'wecom' }, '企业微信'),
                      h('option', { value: 'telegram' }, 'Telegram'),
                    ),
                    h('input', { className: 'dc-input', placeholder: 'https://...', value: draft.webhookUrl || '', onChange: (e) => updateDraft({ webhookUrl: e.target.value }) }),
                  ),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, 'Webhook 签名密钥 / Telegram Chat ID（可选）'),
                  h('div', { className: 'dc-row' },
                    h('input', { className: 'dc-input', type: 'password', placeholder: 'Secret / 加签密钥', value: draft.webhookSecret || '', onChange: (e) => updateDraft({ webhookSecret: e.target.value }) }),
                    draft.webhookType === 'telegram'
                      ? h('input', { className: 'dc-input', placeholder: 'chat_id', value: draft.webhookTelegramChatId || '', onChange: (e) => updateDraft({ webhookTelegramChatId: e.target.value }) })
                      : null,
                  ),
                ),
              ),
            ),

            // Checkpoints GC & Worktrees
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `3. 检查点磁盘治理（当前 ${checkpoints.count} 份 · ${checkpoints.totalMb} MB）与隔离 Worktree`),
                h('div', { className: 'dc-row' },
                  h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleGcCheckpoints(false) }, '按配额清理旧快照'),
                  h('button', { className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => void handleGcCheckpoints(true) }, '清空非活跃快照'),
                ),
              ),
              h('div', { className: 'dc-grid' },
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '最多保留检查点份数'),
                  h('input', { className: 'dc-input', type: 'number', value: numInputs.checkpointMaxCount, onChange: (e) => updateNumInput('checkpointMaxCount', e.target.value) }),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '检查点总容量上限（MB）'),
                  h('input', { className: 'dc-input', type: 'number', value: numInputs.checkpointMaxTotalMb, onChange: (e) => updateNumInput('checkpointMaxTotalMb', e.target.value) }),
                ),
                h('div', { className: 'dc-field' },
                  h('label', { className: 'dc-label' }, '卡死告警阈值（秒） / 最多自动续推次数'),
                  h('div', { className: 'dc-row' },
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.stallThresholdSec, onChange: (e) => updateNumInput('stallThresholdSec', e.target.value) }),
                    h('input', { className: 'dc-input', type: 'number', value: numInputs.maxAutoContinues, onChange: (e) => updateNumInput('maxAutoContinues', e.target.value) }),
                  ),
                ),
              ),
              worktrees.length > 0 ? renderWorktreeList() : null,
            ),

            // Task Templates CRUD Card
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, `3.5. 任务模板管理（内置与自定义，共 ${templates.length} 个）`),
                editingTemplateId ? h('button', {
                  className: 'dc-btn dc-btn-sm',
                  onClick: resetTemplateForm,
                }, '取消编辑') : null,
              ),
              h('div', { className: 'dc-grid' },
                h('input', {
                  className: 'dc-input',
                  'aria-label': '模板名称',
                  placeholder: '模板名称（如 修复单测）',
                  value: templateDraft.name,
                  onChange: (e) => setTemplateDraft((p) => ({ ...p, name: e.target.value })),
                }),
                h('input', {
                  className: 'dc-input',
                  'aria-label': '模板描述',
                  placeholder: '描述（可选）',
                  value: templateDraft.description,
                  onChange: (e) => setTemplateDraft((p) => ({ ...p, description: e.target.value })),
                }),
                h('select', {
                  className: 'dc-select',
                  'aria-label': '模板默认角色',
                  value: templateDraft.role,
                  onChange: (e) => setTemplateDraft((p) => ({ ...p, role: e.target.value })),
                },
                  h('option', { value: '' }, '默认角色（跟随主模型）'),
                  h('option', { value: 'coding' }, '常规编码 (coding)'),
                  h('option', { value: 'vision' }, '视觉识图 (vision)'),
                  h('option', { value: 'reasoning' }, '疑难深思 (reasoning)'),
                ),
                h('select', {
                  className: 'dc-select',
                  'aria-label': '模板默认优先级',
                  value: templateDraft.priority,
                  onChange: (e) => setTemplateDraft((p) => ({ ...p, priority: e.target.value })),
                },
                  h('option', { value: '5' }, '优先级：高 (+5)'),
                  h('option', { value: '0' }, '优先级：默认 (0)'),
                  h('option', { value: '-5' }, '优先级：低 (-5)'),
                ),
                h('input', {
                  className: 'dc-input',
                  'aria-label': '模板验收命令',
                  placeholder: '默认验收命令（如 npm test）',
                  value: templateDraft.verifyCommand,
                  onChange: (e) => setTemplateDraft((p) => ({ ...p, verifyCommand: e.target.value })),
                }),
              ),
              h('textarea', {
                className: 'dc-textarea',
                style: { minHeight: 68 },
                'aria-label': '模板提示词前缀',
                placeholder: '提示词前缀（promptPrefix，派单时自动前置）',
                value: templateDraft.promptPrefix,
                onChange: (e) => setTemplateDraft((p) => ({ ...p, promptPrefix: e.target.value })),
              }),
              h('div', { className: 'dc-row' },
                h('button', {
                  className: 'dc-btn dc-btn-sm dc-btn-primary',
                  onClick: () => void handleSaveTemplate(),
                }, editingTemplateId ? '保存模板修改' : '+ 新增自定义模板'),
              ),
              templates.length > 0 ? h('div', { className: 'dc-list' },
                templates.map((tpl) => {
                  const isBuiltIn = Boolean(tpl.builtIn || tpl.builtin || tpl.readonly);
                  return h('div', { key: tpl.id, className: 'dc-item' },
                    h('div', { className: 'dc-item-top' },
                      h('div', { className: 'dc-row' },
                        h('span', { className: 'dc-item-title' }, tpl.name || tpl.id),
                        h('span', { className: isBuiltIn ? 'dc-badge dc-badge-muted' : 'dc-badge dc-badge-ok' },
                          isBuiltIn ? '内置' : '自定义'),
                        tpl.role ? h('span', { className: 'dc-badge' }, `角色: ${tpl.role}`) : null,
                        Number(tpl.priority) ? h('span', { className: 'dc-badge' }, `优先级: ${tpl.priority}`) : null,
                      ),
                      !isBuiltIn ? h('div', { className: 'dc-row' },
                        h('button', {
                          className: 'dc-btn dc-btn-sm',
                          'aria-label': `编辑模板 ${tpl.name || tpl.id}`,
                          onClick: () => {
                            setEditingTemplateId(tpl.id);
                            setTemplateDraft({
                              name: tpl.name || '',
                              description: tpl.description || '',
                              promptPrefix: tpl.promptPrefix || '',
                              role: tpl.role || '',
                              verifyCommand: tpl.verifyCommand || '',
                              priority: String(tpl.priority ?? 0),
                            });
                          },
                        }, '编辑'),
                        h('button', {
                          className: 'dc-btn dc-btn-sm dc-btn-danger',
                          'aria-label': `删除模板 ${tpl.name || tpl.id}`,
                          onClick: () => void handleDeleteTemplate(tpl),
                        }, '删除'),
                      ) : null,
                    ),
                    tpl.description ? h('div', { className: 'dc-sub' }, tpl.description) : null,
                    h('div', { className: 'dc-meta' },
                      tpl.verifyCommand ? h('span', null, `验收：${tpl.verifyCommand}`) : null,
                      tpl.promptPrefix ? h('span', null, `前缀：${String(tpl.promptPrefix).slice(0, 90)}`) : null,
                    ),
                  );
                }),
              ) : h('div', { className: 'dc-sub' }, '暂无任务模板（若后端为旧版则自动隐藏）。'),
            ),

            // External Clients & Prompts
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '4. 外部 AI 客户端一键接入 & 工作流提示词'),
                h('span', { className: 'dc-badge dc-badge-ok' }, 'MCP 握手与 /v1/health 自动下发'),
              ),
              h('div', { className: 'dc-list' },
                (state.clients || []).map((c) => h('div', { key: c.id, className: 'dc-item-top' },
                  h('span', { className: 'dc-sub', style: { wordBreak: 'break-all', flex: '1 1 280px' } }, `${c.name} · ${c.configPath}${c.statusWarning ? ` (${c.statusWarning})` : (c.serverExists === false ? ' (警告：MCP 脚本缺失)' : '')}`),
                  h('div', { className: 'dc-row' },
                    h('span', {
                      className: c.configured
                        ? ((c.configuredScriptExists !== false && c.hashMatches !== false) ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-warn')
                        : 'dc-badge',
                    }, c.configured
                      ? (c.configuredScriptExists === false ? '脚本缺失' : (c.hashMatches === false ? '版本漂移' : '已对齐'))
                      : (c.detected ? '已检测到未配置' : '未检测到')),
                    c.writable ? h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleInstallClient(c.id) }, c.configured ? '重新写入' : '一键写入') : null,
                  ),
                )),
              ),
              h('div', { className: 'dc-item-top' },
                h('div', { className: 'dc-row' },
                  h('button', { className: snippetTab === 'claude' ? 'dc-btn dc-btn-sm dc-btn-primary' : 'dc-btn dc-btn-sm', onClick: () => setSnippetTab('claude') }, 'Claude / Cursor JSON'),
                  h('button', { className: snippetTab === 'codex' ? 'dc-btn dc-btn-sm dc-btn-primary' : 'dc-btn dc-btn-sm', onClick: () => setSnippetTab('codex') }, 'Codex TOML'),
                ),
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  onClick: async () => {
                    try {
                      await navigator.clipboard.writeText(buildClientSnippet(snippetTab, state.bridge?.mcpServerPath || ''));
                      showToast('已复制配置片段到剪贴板');
                    } catch {
                      showToast('复制失败，请手动选中复制', true);
                    }
                  },
                }, '一键复制'),
              ),
              h('pre', { className: 'dc-code' }, buildClientSnippet(snippetTab, state.bridge?.mcpServerPath || '')),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '指挥端工作流提示词（外部 AI 接入时自动读取）'),
                h('textarea', { className: 'dc-textarea', value: draft.commanderWorkflowPrompt, onChange: (e) => updateDraft({ commanderWorkflowPrompt: e.target.value }) }),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, 'DSH 接单交付与无打扰实测提示词'),
                h('textarea', { className: 'dc-textarea', value: draft.workerDeliveryPrompt, onChange: (e) => updateDraft({ workerDeliveryPrompt: e.target.value }) }),
              ),
              h('div', { className: 'dc-row' },
                h('label', { className: 'dc-switch' },
                  h('input', { type: 'checkbox', checked: Boolean(draft.autoAttachWorkerPrompt), onChange: (e) => updateDraft({ autoAttachWorkerPrompt: e.target.checked }) }),
                  '新派单时自动附加交付与防偷停/防抢鼠键提示词',
                ),
                h('button', {
                  className: 'dc-btn dc-btn-sm',
                  onClick: () => {
                    if (!state.defaultPrompts) return;
                    updateDraft({
                      commanderWorkflowPrompt: state.defaultPrompts.commanderWorkflowPrompt,
                      workerDeliveryPrompt: state.defaultPrompts.workerDeliveryPrompt,
                    });
                    showToast('已恢复默认提示词模板（记得点「保存全部设置」）');
                  },
                }, '恢复默认模板'),
              ),
            ),
          ) : null,
        ),
      );
    }

    function apply(ctx) {
      ctx.effect(() => ensureStyles(), 'dsh-commander: styles');
      const FullPage = () => h(CommanderPanel, { ctx, compact: false });
      const CompactCard = () => h(CommanderPanel, { ctx, compact: true });

      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_KEY }, FullPage));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_KEY, order: 45, label: () => '指挥中心' }, SidebarIcon));
      ctx.slots.inject(CARD_SLOT, () => ctx.slots.register({ name: CARD_SLOT, key: CARD_KEY }, CompactCard));
    }

    exports.name = NS;
    exports.inject = ['slots'];
    exports.apply = apply;
    exports.CommanderPanel = CommanderPanel;
    return module.exports;
  },
});

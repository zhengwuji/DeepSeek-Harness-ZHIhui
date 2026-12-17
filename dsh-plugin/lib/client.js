/**
 * DSH Commander v2.2 浏览器端 UI（零构建产物）。
 * - 左侧栏「指挥中心」（sidebar.panellist + main）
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
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'dsh-commander';
    const PANEL_KEY = 'dsh-commander';
    const CARD_SLOT = 'plugins.row.config';
    const CARD_KEY = 'dsh-commander#dsh-commander';

    const ROUTES = Object.freeze({
      state: '/api/dsh-commander.state',
      config: '/api/dsh-commander.config',
      cancel: '/api/dsh-commander.cancel',
      clear: '/api/dsh-commander.clear',
      changes: '/api/dsh-commander.changes',
      rollback: '/api/dsh-commander.rollback',
      nudge: '/api/dsh-commander.nudge',
      verify: '/api/dsh-commander.verify',
      installClient: '/api/dsh-commander.install-client',
      testNotify: '/api/dsh-commander.test-notify',
    });

    const STYLE_ID = 'dsh-commander-styles-v22';
    const CSS_TEXT = `
.dc-page {
  height: 100%;
  overflow-y: auto;
  padding: 20px 24px 48px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary, #1f2329);
  background: var(--dsw-alias-bg-page, transparent);
  font-family: inherit;
}
.dc-compact { padding: 12px 0; color: var(--dsw-alias-label-primary, #1f2329); }
.dc-wrap { max-width: 1060px; margin: 0 auto; display: flex; flex-direction: column; gap: 15px; }
.dc-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dc-title-group { display: flex; flex-direction: column; gap: 4px; }
.dc-title { margin: 0; font-size: 20px; font-weight: 650; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dc-sub { font-size: 12.5px; color: var(--dsw-alias-label-secondary, #646a73); }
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
.dc-stat-val { font-size: 18px; font-weight: 700; }
.dc-stat-lbl { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #646a73); }
.dc-pill {
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px;
  font-size: 12px; font-weight: 500;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
}
.dc-pill-ok { color: #16a34a; border-color: rgba(22, 163, 74, 0.35); background: rgba(22, 163, 74, 0.08); }
.dc-pill-warn { color: #d97706; border-color: rgba(217, 119, 6, 0.35); background: rgba(217, 119, 6, 0.08); }
.dc-pill-run { color: #2563eb; border-color: rgba(37, 99, 235, 0.35); background: rgba(37, 99, 235, 0.08); }
.dc-pill-err { color: #dc2626; border-color: rgba(220, 38, 38, 0.35); background: rgba(220, 38, 38, 0.08); }
.dc-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.dc-card {
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04));
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.dc-subcard {
  border-radius: 10px;
  border: 1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--dsw-alias-bg-page, rgba(255,255,255,0.4));
}
.dc-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dc-card-title { margin: 0; font-size: 14.5px; font-weight: 600; }
.dc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.dc-grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.dc-field { display: flex; flex-direction: column; gap: 6px; }
.dc-label { font-size: 12.5px; font-weight: 500; color: var(--dsw-alias-label-secondary, #646a73); }
.dc-select, .dc-input {
  width: 100%; height: 35px; padding: 0 10px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-page, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px; box-sizing: border-box;
}
.dc-textarea {
  width: 100%; min-height: 100px; padding: 10px 12px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-page, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 12.5px; line-height: 1.55; font-family: inherit; resize: vertical; box-sizing: border-box;
}
.dc-code {
  width: 100%; margin: 0; padding: 10px 12px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
  color: var(--dsw-alias-label-primary, #1f2329);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-all;
  max-height: 220px; overflow-y: auto; box-sizing: border-box;
}
.dc-check { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--dsw-alias-label-primary, #1f2329); cursor: pointer; }
.dc-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dc-btn {
  height: 32px; padding: 0 12px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 12.5px; font-weight: 500; cursor: pointer;
}
.dc-btn-sm { height: 26px; padding: 0 8px; font-size: 12px; border-radius: 6px; }
.dc-btn:hover:not(:disabled) { filter: brightness(0.96); }
.dc-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.dc-btn-primary { background: #2563eb; border-color: #2563eb; color: #fff; }
.dc-btn-danger { color: #dc2626; border-color: rgba(220, 38, 38, 0.35); background: rgba(220, 38, 38, 0.06); }
.dc-chip {
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
  font-size: 12px; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-page, #fff); color: var(--dsw-alias-label-primary, #1f2329); cursor: pointer;
}
.dc-chip-active { border-color: #2563eb; background: rgba(37, 99, 235, 0.1); color: #1d4ed8; font-weight: 600; }
.dc-chip-x { border: none; background: transparent; color: inherit; opacity: 0.65; cursor: pointer; padding: 0 2px; font-size: 13px; line-height: 1; }
.dc-chip-x:hover { opacity: 1; color: #dc2626; }
.dc-seg {
  display: inline-flex; border-radius: 8px; padding: 2px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08)); flex-wrap: wrap;
}
.dc-seg-btn { border: none; background: transparent; color: var(--dsw-alias-label-secondary, #646a73); padding: 5px 11px; border-radius: 6px; font-size: 12px; cursor: pointer; }
.dc-seg-btn-active { background: var(--dsw-alias-bg-page, #fff); color: var(--dsw-alias-label-primary, #1f2329); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
.dc-banner {
  padding: 10px 12px; border-radius: 8px; font-size: 12.5px;
  border: 1px solid rgba(37, 99, 235, 0.25); background: rgba(37, 99, 235, 0.06);
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
}
.dc-banner-err { border-color: rgba(220, 38, 38, 0.3); background: rgba(220, 38, 38, 0.08); color: #dc2626; }
.dc-fb-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 6px 10px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.05)); font-size: 12.5px;
}
.dc-task-list { display: flex; flex-direction: column; gap: 10px; }
.dc-task {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
  border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 7px;
  background: var(--dsw-alias-bg-page, rgba(255,255,255,0.5));
}
.dc-task-stalled { border-color: rgba(220, 38, 38, 0.45); background: rgba(220, 38, 38, 0.03); }
.dc-task-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dc-task-title { font-size: 13.5px; font-weight: 600; word-break: break-word; }
.dc-task-meta { font-size: 12px; color: var(--dsw-alias-label-secondary, #646a73); display: flex; gap: 12px; flex-wrap: wrap; }
.dc-task-prompt { font-size: 12.5px; color: var(--dsw-alias-label-secondary, #646a73); white-space: pre-wrap; word-break: break-word; max-height: 54px; overflow: hidden; }
.dc-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
`;

    function ensureStyles() {
      if (typeof document === 'undefined') return () => {};
      if (!document.getElementById(STYLE_ID)) {
        const el = document.createElement('style');
        el.id = STYLE_ID;
        el.textContent = CSS_TEXT;
        document.head.appendChild(el);
      }
      return () => {
        const el = document.getElementById(STYLE_ID);
        if (el) el.remove();
      };
    }

    async function apiRequest(url, options) {
      const resp = await fetch(url, {
        credentials: 'same-origin',
        headers: options?.body ? { 'content-type': 'application/json' } : undefined,
        ...options,
      });
      const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (!resp.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      return data;
    }

    function formatModel(m) {
      if (!m || !m.model) return '未设置';
      const effort = m.reasoningEffort ? ` (${m.reasoningEffort})` : '';
      return m.provider ? `${m.provider} / ${m.model}${effort}` : `${m.model}${effort}`;
    }

    function formatTokens(n) {
      const v = Number(n) || 0;
      if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
      if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
      return String(v);
    }

    function formatDuration(sec) {
      const s = Number(sec) || 0;
      if (s < 60) return `${s}s`;
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${m}m${r}s`;
    }

    function statusMeta(task) {
      if (task.isStalled) {
        return { text: `疑似卡死 (${formatDuration(task.lastActivityAgoSec)} 无响应)`, cls: 'dc-pill dc-pill-err' };
      }
      switch (task.status) {
        case 'running': return { text: '执行中', cls: 'dc-pill dc-pill-run' };
        case 'input-required': return { text: '待确认', cls: 'dc-pill dc-pill-warn' };
        case 'budget-tripped': return { text: '预算熔断', cls: 'dc-pill dc-pill-err' };
        case 'error': return { text: '出错', cls: 'dc-pill dc-pill-err' };
        case 'cancelled': return { text: '已停止', cls: 'dc-pill' };
        case 'rolled-back': return { text: '已回滚', cls: 'dc-pill dc-pill-warn' };
        default: return { text: '已完成', cls: 'dc-pill dc-pill-ok' };
      }
    }

    function formatTime(iso) {
      if (!iso) return '';
      try { return new Date(iso).toLocaleString(); } catch { return iso; }
    }

    function buildClientSnippet(tab, state, draft) {
      const mcpPath = (state?.bridge?.mcpServerPath || '<USER_HOME>/.gemini/config/plugins/dsh-commander/server/mcp-server.mjs')
        .replace(/\\/g, '/');
      if (tab === 'claude') {
        return `# 在终端一键添加到 Claude Code：\nclaude mcp add dsh-commander -- node "${mcpPath}"\n\n# 或写入 ~/.claude.json：\n${JSON.stringify({
          mcpServers: { 'dsh-commander': { command: 'node', args: [mcpPath] } },
        }, null, 2)}`;
      }
      if (tab === 'cursor') {
        return JSON.stringify({
          mcpServers: { 'dsh-commander': { command: 'node', args: [mcpPath] } },
        }, null, 2);
      }
      if (tab === 'codex') {
        return `[mcp_servers.dsh-commander]\ncommand = "node"\nargs = ["${mcpPath}"]`;
      }
      return [
        `请通过本机 DSH Commander MCP（服务脚本：${mcpPath}，或桥接文件：${state?.bridge?.bridgeFile || ''}）指挥我的 DSH Desktop 干活。`,
        '',
        `当前我在 DSH 指挥中心锁定的模型：${formatModel(state?.effectiveModel)}（派单时请不要覆盖 provider/model）。`,
        '',
        draft?.commanderWorkflowPrompt || state?.config?.commanderWorkflowPrompt || '',
      ].join('\n');
    }

    function SidebarIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('rect', { x: 3, y: 4, width: 18, height: 14, rx: 3 }),
        h('path', { d: 'M8 21h8' }),
        h('path', { d: 'M12 18v3' }),
        h('path', { d: 'M8 10l2.5 2L8 14' }),
        h('path', { d: 'M13 14h3.5' }),
      );
    }

    function CommanderPanel({ ctx, compact }) {
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [draft, setDraft] = useState(null);
      const [providerFilter, setProviderFilter] = useState('');
      const [modelSearch, setModelSearch] = useState('');
      const [favLabel, setFavLabel] = useState('');
      const [snippetTab, setSnippetTab] = useState('claude');
      const [expandedDiff, setExpandedDiff] = useState({});
      const [confirmRollback, setConfirmRollback] = useState(null);
      const dirtyRef = useRef(false);

      const load = useCallback(async (silent = false) => {
        if (!silent) setLoading(true);
        try {
          const data = await apiRequest(ROUTES.state, { method: 'GET' });
          setState(data);
          setError('');
          if (!dirtyRef.current && data.config) {
            const initProvider = data.config.provider || data.dshDefaultModel?.provider || '';
            const initModel = data.config.model || data.dshDefaultModel?.model || '';
            const initEffort = data.config.reasoningEffort || data.dshDefaultModel?.reasoningEffort || '';
            setDraft({
              enabled: Boolean(data.config.enabled),
              modelMode: data.config.modelMode === 'dsh-default' ? 'dsh-default' : 'custom',
              provider: initProvider,
              model: initModel,
              reasoningEffort: initEffort,
              autoFallbackEnabled: data.config.autoFallbackEnabled !== false,
              fallbackModels: Array.isArray(data.config.fallbackModels) ? data.config.fallbackModels : [],
              favoriteModels: Array.isArray(data.config.favoriteModels) ? data.config.favoriteModels : [],
              roleModels: data.config.roleModels || { coding: null, vision: null, reasoning: null },
              autoVisionSwitch: data.config.autoVisionSwitch !== false,
              autoEscalateOnRetry: data.config.autoEscalateOnRetry !== false,
              permissionPreset: data.config.permissionPreset || '',
              defaultWorkspaceId: data.config.defaultWorkspaceId || '',
              autoCheckpoint: data.config.autoCheckpoint !== false,
              autoContinueEnabled: data.config.autoContinueEnabled !== false,
              maxAutoContinues: Number(data.config.maxAutoContinues ?? 5),
              autoVerifyEnabled: data.config.autoVerifyEnabled !== false,
              defaultVerifyCommand: data.config.defaultVerifyCommand || '',
              maxVerifyRetries: Number(data.config.maxVerifyRetries ?? 2),
              budgetGuardEnabled: data.config.budgetGuardEnabled !== false,
              maxTaskTokens: Number(data.config.maxTaskTokens ?? 500000),
              maxTaskTurns: Number(data.config.maxTaskTurns ?? 12),
              maxTaskDurationMin: Number(data.config.maxTaskDurationMin ?? 45),
              maxConcurrentTasks: Number(data.config.maxConcurrentTasks ?? 3),
              workspaceSerialLock: data.config.workspaceSerialLock !== false,
              desktopNotificationsEnabled: data.config.desktopNotificationsEnabled !== false,
              notifySound: Boolean(data.config.notifySound),
              stallThresholdSec: Number(data.config.stallThresholdSec) || 180,
              commanderWorkflowPrompt: data.config.commanderWorkflowPrompt || '',
              workerDeliveryPrompt: data.config.workerDeliveryPrompt || '',
              autoAttachWorkerPrompt: data.config.autoAttachWorkerPrompt !== false,
            });
            setProviderFilter((prev) => (prev === '' && initProvider ? initProvider : prev));
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          if (!silent) setLoading(false);
        }
      }, []);

      useEffect(() => {
        void load(false);
        const timer = setInterval(() => { void load(true); }, 4000);
        return () => clearInterval(timer);
      }, [load]);

      const patchDraft = (partial) => {
        dirtyRef.current = true;
        setNotice('');
        setDraft((prev) => ({ ...(prev || {}), ...partial }));
      };

      const saveConfig = async (overridePatch, successMsg) => {
        const payload = overridePatch ? { ...(draft || {}), ...overridePatch } : (draft || {});
        setSaving(true);
        setError('');
        setNotice('');
        try {
          await apiRequest(ROUTES.config, { method: 'POST', body: JSON.stringify(payload) });
          dirtyRef.current = false;
          setNotice(successMsg || '配置已保存并立即生效。');
          await load(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setSaving(false);
        }
      };

      const copyText = (text, okMsg) => {
        if (navigator?.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).then(
            () => setNotice(okMsg),
            () => setError('自动复制失败，请手动选中下方文本框复制。'),
          );
        } else {
          setNotice('当前环境不支持自动剪贴板，请直接选中下方文本复制。');
        }
      };

      const openSession = (sessionId) => {
        try {
          const ws = typeof ctx?.get === 'function' ? ctx.get('uiWorkspace') : null;
          if (ws && typeof ws.openSession === 'function') {
            ws.openSession(sessionId);
            return;
          }
        } catch { /* ignore */ }
        setNotice(`会话 ID：${sessionId}（请在左侧工作区列表中打开）`);
      };

      const cancelTask = async (sessionId) => {
        try {
          await apiRequest(ROUTES.cancel, { method: 'POST', body: JSON.stringify({ sessionId }) });
          setNotice('已发送停止指令。');
          await load(true);
        } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      };

      const nudgeTask = async (sessionId) => {
        try {
          const res = await apiRequest(ROUTES.nudge, { method: 'POST', body: JSON.stringify({ sessionId }) });
          setNotice(`已催促 DSH 继续干活（累计续推 #${res.autoContinueCount || 1}）。`);
          await load(true);
        } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      };

      const runVerify = async (sessionId) => {
        try {
          const res = await apiRequest(ROUTES.verify, { method: 'POST', body: JSON.stringify({ sessionId }) });
          setNotice(res.passed ? `验收命令通过（耗时 ${res.durationMs}ms）。` : `验收命令未通过（退出码 ${res.exitCode}）。`);
          await load(true);
        } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      };

      const toggleDiff = async (sessionId) => {
        if (expandedDiff[sessionId] && !expandedDiff[sessionId].loading) {
          setExpandedDiff((prev) => { const c = { ...prev }; delete c[sessionId]; return c; });
          return;
        }
        setExpandedDiff((prev) => ({ ...prev, [sessionId]: { loading: true } }));
        try {
          const data = await apiRequest(ROUTES.changes, { method: 'POST', body: JSON.stringify({ sessionId }) });
          setExpandedDiff((prev) => ({ ...prev, [sessionId]: { loading: false, data } }));
        } catch (err) {
          setExpandedDiff((prev) => ({ ...prev, [sessionId]: { loading: false, error: err instanceof Error ? err.message : String(err) } }));
        }
      };

      const triggerRollback = async (sessionId) => {
        if (confirmRollback !== sessionId) {
          setConfirmRollback(sessionId);
          return;
        }
        setConfirmRollback(null);
        try {
          const res = await apiRequest(ROUTES.rollback, { method: 'POST', body: JSON.stringify({ sessionId }) });
          setNotice(`回滚成功（${res.kind}）：已恢复 ${res.revertedFiles ?? res.restoredFiles ?? 0} 个文件，清理 ${res.removedNewFiles ?? 0} 个新增文件。`);
          setExpandedDiff((prev) => { const c = { ...prev }; delete c[sessionId]; return c; });
          await load(true);
        } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      };

      const installClient = async (clientId, name) => {
        setSaving(true);
        setError('');
        try {
          const res = await apiRequest(ROUTES.installClient, { method: 'POST', body: JSON.stringify({ clientId }) });
          setNotice(`已一键写入 ${name} 配置（${res.configPath}${res.backupPath ? '，旧配置已自动备份' : ''}）。`);
          await load(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setSaving(false);
        }
      };

      const testNotify = async () => {
        try {
          const res = await apiRequest(ROUTES.testNotify, { method: 'POST', body: '{}' });
          setNotice(res.sent ? '已发送不抢焦点的 Windows 桌面横幅通知，请查看右下角。' : `通知发送未成功：${res.reason || '未知'}`);
        } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      };

      const clearDone = async () => {
        try {
          await apiRequest(ROUTES.clear, { method: 'POST', body: '{}' });
          await load(true);
        } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      };

      if (loading && !state) {
        return h('div', { className: compact ? 'dc-compact' : 'dc-page' }, '正在加载 DSH 指挥中心...');
      }

      const groups = state?.catalog?.groups || [];
      const workspaces = state?.workspaces || [];
      const presets = state?.permissionPresets?.presets || [];
      const tasks = state?.tasks || [];
      const clients = state?.clients || [];
      const stats = state?.stats;
      const conc = state?.concurrency;
      const favorites = draft?.favoriteModels || [];
      const fallbacks = draft?.fallbackModels || [];
      const roleModels = draft?.roleModels || { coding: null, vision: null, reasoning: null };

      const searchLower = modelSearch.trim().toLowerCase();
      const filteredGroups = groups
        .filter((g) => !providerFilter || g.id === providerFilter)
        .map((g) => {
          const models = (g.models || []).filter((m) => {
            if (!searchLower) return true;
            return `${g.id} ${g.label || ''} ${m.id} ${m.label || ''}`.toLowerCase().includes(searchLower);
          });
          return { ...g, models };
        })
        .filter((g) => g.models.length > 0);

      const totalFilteredModels = filteredGroups.reduce((acc, g) => acc + g.models.length, 0);
      const selectedKey = draft?.provider && draft?.model ? `${draft.provider}::${draft.model}` : '';

      let selectedModelMeta = null;
      for (const g of groups) {
        for (const m of (g.models || [])) {
          if (g.id === draft?.provider && m.id === draft?.model) { selectedModelMeta = m; break; }
        }
      }
      const efforts = selectedModelMeta?.reasoningEfforts || [];

      const onChangeProviderFilter = (nextProvider) => {
        setProviderFilter(nextProvider);
        if (!nextProvider) return;
        const g = groups.find((item) => item.id === nextProvider);
        if (!g || !g.models || g.models.length === 0) return;
        if (draft?.provider !== nextProvider) {
          const first = g.models[0];
          patchDraft({ modelMode: 'custom', provider: nextProvider, model: first.id, reasoningEffort: first.defaultEffort || '' });
        }
      };

      const onSelectModel = (val) => {
        if (!val) { patchDraft({ modelMode: 'custom', provider: '', model: '', reasoningEffort: '' }); return; }
        const sep = val.indexOf('::');
        const provider = sep >= 0 ? val.slice(0, sep) : '';
        const model = sep >= 0 ? val.slice(sep + 2) : val;
        let defEffort = '';
        for (const g of groups) {
          if (g.id !== provider) continue;
          const found = (g.models || []).find((m) => m.id === model);
          if (found?.defaultEffort) defEffort = found.defaultEffort;
        }
        if (provider && providerFilter && providerFilter !== provider) setProviderFilter(provider);
        patchDraft({ modelMode: 'custom', provider, model, reasoningEffort: defEffort });
      };

      const bindRoleModel = (roleKey, roleTitle) => {
        if (!draft?.provider || !draft?.model) { setError('请先在上方下拉框选择一个模型。'); return; }
        const nextRoles = {
          ...roleModels,
          [roleKey]: { provider: draft.provider, model: draft.model, reasoningEffort: draft.reasoningEffort || '' },
        };
        void saveConfig({ roleModels: nextRoles }, `已将「${roleTitle}」绑定为 ${draft.provider} / ${draft.model}。`);
      };

      const clearRoleModel = (roleKey, roleTitle) => {
        const nextRoles = { ...roleModels, [roleKey]: null };
        void saveConfig({ roleModels: nextRoles }, `已清除「${roleTitle}」绑定。`);
      };

      const applyManualModel = () => {
        if (!draft?.provider || !draft?.model) { setError('请先在下拉框中选择一个具体的 AI 模型。'); return; }
        void saveConfig(
          { modelMode: 'custom', provider: draft.provider, model: draft.model, reasoningEffort: draft.reasoningEffort || '' },
          `已锁定接单主模型：${draft.provider} / ${draft.model}${draft.reasoningEffort ? ` (${draft.reasoningEffort})` : ''}。`,
        );
      };

      const addFavorite = () => {
        if (!draft?.provider || !draft?.model) { setError('请先选择一个模型再加入收藏。'); return; }
        if (favorites.length >= 8) { setError('最多可收藏 8 个常用模型。'); return; }
        if (favorites.some((f) => f.provider === draft.provider && f.model === draft.model && (f.reasoningEffort || '') === (draft.reasoningEffort || ''))) {
          setNotice('该模型已在常用收藏中。'); return;
        }
        const nextFavs = [...favorites, { id: `fav_${Date.now()}`, label: favLabel.trim() || draft.model, provider: draft.provider, model: draft.model, reasoningEffort: draft.reasoningEffort || '' }];
        setFavLabel('');
        void saveConfig({ favoriteModels: nextFavs }, `已收藏常用模型「${nextFavs[nextFavs.length - 1].label}」。`);
      };

      const removeFavorite = (id) => void saveConfig({ favoriteModels: favorites.filter((f) => f.id !== id) }, '已移除收藏模型。');

      const activateFavorite = (fav) => {
        setProviderFilter(fav.provider);
        patchDraft({ modelMode: 'custom', provider: fav.provider, model: fav.model, reasoningEffort: fav.reasoningEffort || '' });
        void saveConfig(
          { modelMode: 'custom', provider: fav.provider, model: fav.model, reasoningEffort: fav.reasoningEffort || '' },
          `已一键切换主模型为「${fav.label}」(${fav.provider} / ${fav.model})。`,
        );
      };

      const addFallback = () => {
        if (!draft?.provider || !draft?.model) { setError('请先选择模型再加入备用。'); return; }
        if (fallbacks.length >= 3) { setError('最多可配置 3 个备用模型。'); return; }
        if (fallbacks.some((f) => f.provider === draft.provider && f.model === draft.model)) { setNotice('该模型已在备用列表中。'); return; }
        const next = [...fallbacks, { provider: draft.provider, model: draft.model, reasoningEffort: draft.reasoningEffort || '' }];
        void saveConfig({ fallbackModels: next }, `已加入备用模型 #${next.length}：${draft.provider} / ${draft.model}。`);
      };

      const removeFallback = (idx) => void saveConfig({ fallbackModels: fallbacks.filter((_, i) => i !== idx) }, '已移除备用模型。');
      const moveFallback = (idx, delta) => {
        const target = idx + delta;
        if (target < 0 || target >= fallbacks.length) return;
        const next = [...fallbacks];
        const [item] = next.splice(idx, 1);
        next.splice(target, 0, item);
        void saveConfig({ fallbackModels: next }, '已调整备用模型优先级。');
      };

      const syncWithDshDefault = () => {
        const def = state?.dshDefaultModel;
        if (def?.provider && def?.model) {
          setProviderFilter(def.provider);
          setModelSearch('');
          patchDraft({ modelMode: 'dsh-default', provider: def.provider, model: def.model, reasoningEffort: def.reasoningEffort || '' });
          void saveConfig(
            { modelMode: 'dsh-default', provider: def.provider, model: def.model, reasoningEffort: def.reasoningEffort || '' },
            `已切换为跟随 DSH 默认模型（${def.provider} / ${def.model}）。`,
          );
        }
      };

      const selectedInFiltered = filteredGroups.some((g) => g.id === draft?.provider && g.models.some((m) => m.id === draft?.model));
      const isCustomActive = state?.effectiveModel?.source === 'commander-custom';
      const hasUnsavedModelChange = Boolean(
        draft?.provider && draft?.model && (
          state?.effectiveModel?.provider !== draft.provider
          || state?.effectiveModel?.model !== draft.model
          || (state?.effectiveModel?.reasoningEffort || '') !== (draft.reasoningEffort || '')
          || !isCustomActive
        ),
      );
      const bridgeRunning = Boolean(state?.bridge?.running);
      const enabled = Boolean(draft?.enabled);
      const activeSnippet = buildClientSnippet(snippetTab, state, draft);

      const t7 = stats?.last7Days || {};
      const tToday = stats?.today || {};

      return h('div', { className: compact ? 'dc-compact' : 'dc-page' },
        h('div', { className: 'dc-wrap' },
          h('div', { className: 'dc-header' },
            h('div', { className: 'dc-title-group' },
              h('h2', { className: 'dc-title' },
                `DSH 远程指挥中心 v${state?.version || '2.2.0'}`,
                h('span', { className: bridgeRunning && enabled ? 'dc-pill dc-pill-ok' : 'dc-pill dc-pill-warn' },
                  h('span', { className: 'dc-dot' }),
                  !bridgeRunning ? '桥接未启动' : (enabled ? `127.0.0.1:${state.bridge.port} · 待命接单` : '已暂停接单'),
                ),
                conc ? h('span', { className: 'dc-pill' }, `并发 ${conc.active}/${conc.maxConcurrent}${conc.queued ? ` · 排队 ${conc.queued}` : ''}`) : null,
              ),
              h('div', { className: 'dc-sub' },
                '手动选定主模型/角色模型/备用池，内置自动验收门禁、防偷停续推、防烧额度熔断、检查点回滚与多 AI 客户端一键接入。',
              ),
            ),
            h('div', { className: 'dc-row' },
              h('button', {
                type: 'button',
                className: enabled ? 'dc-btn' : 'dc-btn dc-btn-primary',
                disabled: saving,
                onClick: () => void saveConfig({ enabled: !enabled }),
              }, enabled ? '暂停远程接单' : '开启远程接单'),
              h('button', { type: 'button', className: 'dc-btn', onClick: () => void load(false) }, '刷新'),
            ),
          ),

          error ? h('div', { className: 'dc-banner dc-banner-err' }, `错误：${error}`) : null,
          notice ? h('div', { className: 'dc-banner' }, notice) : null,

          // Stats overview bar (Today / Last 7 Days)
          !compact && stats ? h('div', { className: 'dc-stats' },
            h('div', { className: 'dc-stat-box' },
              h('div', { className: 'dc-stat-val' }, `${tToday.dispatches || 0} / ${t7.dispatches || 0}`),
              h('div', { className: 'dc-stat-lbl' }, '今日 / 近7天派单数'),
            ),
            h('div', { className: 'dc-stat-box' },
              h('div', { className: 'dc-stat-val' }, `${formatTokens((tToday.inputTokens || 0) + (tToday.outputTokens || 0))}`),
              h('div', { className: 'dc-stat-lbl' }, `今日 Token（7天 ${formatTokens((t7.inputTokens || 0) + (t7.outputTokens || 0))}）`),
            ),
            h('div', { className: 'dc-stat-box' },
              h('div', { className: 'dc-stat-val' }, `${t7.verifyPassed || 0} 过 / ${t7.verifyFailed || 0} 败`),
              h('div', { className: 'dc-stat-lbl' }, '近7天自动验收门禁'),
            ),
            h('div', { className: 'dc-stat-box' },
              h('div', { className: 'dc-stat-val' }, `${t7.autoContinues || 0} 次`),
              h('div', { className: 'dc-stat-lbl' }, `防偷停续推 · 熔断 ${t7.budgetTripped || 0}`),
            ),
          ) : null,

          // Card 1: Models + Favorites + Role Routing + Fallback Chain
          h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-head' },
              h('h3', { className: 'dc-card-title' }, '1. 手动选择 AI 模型 · 常用槽位 · 角色路由 · 备用切换'),
              h('span', { className: isCustomActive ? 'dc-pill dc-pill-ok' : 'dc-pill' },
                isCustomActive ? `已锁定主模型：${formatModel(state?.effectiveModel)}` : `跟随默认：${formatModel(state?.effectiveModel)}`,
              ),
            ),

            favorites.length > 0 ? h('div', { className: 'dc-row' },
              h('span', { className: 'dc-label' }, '常用快捷切换：'),
              favorites.map((fav) => {
                const active = isCustomActive && state?.effectiveModel?.provider === fav.provider && state?.effectiveModel?.model === fav.model;
                return h('span', {
                  key: fav.id, className: `dc-chip ${active ? 'dc-chip-active' : ''}`,
                  title: `${fav.provider} / ${fav.model}`, onClick: () => activateFavorite(fav),
                },
                  `★ ${fav.label}`,
                  h('button', { type: 'button', className: 'dc-chip-x', title: '移除收藏', onClick: (e) => { e.stopPropagation(); removeFavorite(fav.id); } }, '×'),
                );
              }),
            ) : null,

            h('div', { className: 'dc-grid' },
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, `提供方（共 ${groups.length} 个）`),
                h('select', { className: 'dc-select', value: providerFilter, onChange: (e) => onChangeProviderFilter(e.target.value) },
                  h('option', { value: '' }, '全部提供方'),
                  groups.map((g) => h('option', { key: g.id, value: g.id }, `${g.label || g.id} (${(g.models || []).length})`)),
                ),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '关键词快速筛选模型'),
                h('input', { type: 'text', className: 'dc-input', placeholder: '输入如 deepseek / claude / gpt / gemini ...', value: modelSearch, onChange: (e) => setModelSearch(e.target.value) }),
              ),
            ),
            h('div', { className: 'dc-grid' },
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' },
                  `选择 AI 模型（匹配 ${totalFilteredModels} 个${selectedModelMeta?.supportsImage === true ? ' · 支持看图' : (selectedModelMeta?.supportsImage === false ? ' · 纯文本' : '')}）`,
                ),
                h('select', { className: 'dc-select', value: selectedKey, onChange: (e) => onSelectModel(e.target.value) },
                  h('option', { value: '' }, '-- 请选择 AI 模型 --'),
                  (!selectedInFiltered && selectedKey) ? h('option', { value: selectedKey }, `${draft.model} (${draft.provider}) [当前已选]`) : null,
                  filteredGroups.map((g) => h('optgroup', { key: g.id, label: g.label || g.id },
                    (g.models || []).map((m) => h('option', { key: `${g.id}::${m.id}`, value: `${g.id}::${m.id}` }, `${m.label || m.id} (${g.id})${m.supportsImage === true ? ' [图]' : ''}`)),
                  )),
                ),
              ),
              efforts.length > 0 ? h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '推理强度（Reasoning Effort）'),
                h('select', { className: 'dc-select', value: draft?.reasoningEffort || '', onChange: (e) => patchDraft({ modelMode: 'custom', reasoningEffort: e.target.value }) },
                  h('option', { value: '' }, '默认'),
                  efforts.map((ef) => h('option', { key: ef, value: ef }, ef)),
                ),
              ) : null,
            ),
            h('div', { className: 'dc-row' },
              h('button', { type: 'button', className: 'dc-btn dc-btn-primary', disabled: saving || !draft?.provider || !draft?.model, onClick: applyManualModel },
                saving ? '应用中...' : (hasUnsavedModelChange ? '保存并使用此模型干活 *' : '保存并使用此模型干活'),
              ),
              h('input', { type: 'text', className: 'dc-input', style: { width: '140px', height: '32px' }, placeholder: '收藏备注', value: favLabel, onChange: (e) => setFavLabel(e.target.value) }),
              h('button', { type: 'button', className: 'dc-btn', disabled: saving || !draft?.provider || !draft?.model, onClick: addFavorite }, '★ 收藏'),
              h('button', { type: 'button', className: 'dc-btn', disabled: saving || !state?.dshDefaultModel?.model, onClick: syncWithDshDefault }, '改回跟随默认'),
            ),

            // Role-based model routing
            !compact ? h('div', { className: 'dc-subcard' },
              h('div', { className: 'dc-card-head' },
                h('strong', { style: { fontSize: '12.5px' } }, '按任务角色自动路由模型（可选：用上方下拉框选好模型后点对应绑定按钮）'),
              ),
              h('div', { className: 'dc-grid-3' },
                [
                  ['coding', '常规编码模型'],
                  ['vision', '视觉识图模型'],
                  ['reasoning', '疑难深思模型'],
                ].map(([rk, rl]) => h('div', { key: rk, className: 'dc-fb-row' },
                  h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                    h('span', { className: 'dc-label' }, rl),
                    h('strong', { style: { fontSize: '12px' } }, roleModels[rk] ? formatModel(roleModels[rk]) : '未绑定（跟随主模型）'),
                  ),
                  h('div', { className: 'dc-row' },
                    h('button', { type: 'button', className: 'dc-btn dc-btn-sm', disabled: saving || !draft?.model, onClick: () => bindRoleModel(rk, rl) }, '绑定'),
                    roleModels[rk] ? h('button', { type: 'button', className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => clearRoleModel(rk, rl) }, '×') : null,
                  ),
                )),
              ),
              h('div', { className: 'dc-row' },
                h('label', { className: 'dc-check' },
                  h('input', { type: 'checkbox', checked: draft?.autoVisionSwitch !== false, onChange: (e) => void saveConfig({ autoVisionSwitch: e.target.checked }, '已更新视觉自动切换开关。') }),
                  '派单带截图且主模型不支持看图时，自动切到「视觉识图模型」',
                ),
                h('label', { className: 'dc-check' },
                  h('input', { type: 'checkbox', checked: draft?.autoEscalateOnRetry !== false, onChange: (e) => void saveConfig({ autoEscalateOnRetry: e.target.checked }, '已更新返工自动升级开关。') }),
                  '返工/自动验收失败时，自动升级到「疑难深思模型」攻坚',
                ),
              ),
            ) : null,

            // Fallback chain
            !compact ? h('div', { className: 'dc-subcard' },
              h('div', { className: 'dc-card-head' },
                h('label', { className: 'dc-check' },
                  h('input', { type: 'checkbox', checked: draft?.autoFallbackEnabled !== false, onChange: (e) => void saveConfig({ autoFallbackEnabled: e.target.checked }, '已更新主/备自动切换开关。') }),
                  '主模型遇 403 / 限流 / 超时 / 5xx 报错时，自动切换备用模型续跑（最多 3 个）',
                ),
                h('button', { type: 'button', className: 'dc-btn dc-btn-sm', disabled: saving || !draft?.provider || !draft?.model || fallbacks.length >= 3, onClick: addFallback }, '+ 将上方所选模型加入备用'),
              ),
              fallbacks.length === 0
                ? h('div', { className: 'dc-sub' }, '暂未配置备用模型。')
                : fallbacks.map((fb, idx) => h('div', { key: `${fb.provider}::${fb.model}`, className: 'dc-fb-row' },
                  h('span', null, `备用 #${idx + 1}：`, h('strong', null, formatModel(fb))),
                  h('div', { className: 'dc-row' },
                    h('button', { type: 'button', className: 'dc-btn dc-btn-sm', disabled: idx === 0, onClick: () => moveFallback(idx, -1) }, '↑'),
                    h('button', { type: 'button', className: 'dc-btn dc-btn-sm', disabled: idx === fallbacks.length - 1, onClick: () => moveFallback(idx, 1) }, '↓'),
                    h('button', { type: 'button', className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => removeFallback(idx) }, '删除'),
                  ),
                )),
            ) : null,
          ),

          // Card 2: Permissions, Auto-Verify Gate, Budget Guard, Concurrency, Anti-Stop & Desktop Notify
          h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-head' },
              h('h3', { className: 'dc-card-title' }, '2. 权限、自动验收门禁、防烧额度熔断、并行排队与桌面通知'),
              h('button', { type: 'button', className: 'dc-btn dc-btn-sm', onClick: () => void testNotify() }, '测试桌面通知'),
            ),
            h('div', { className: 'dc-grid' },
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '接单会话权限档位'),
                h('select', { className: 'dc-select', value: draft?.permissionPreset || '', onChange: (e) => patchDraft({ permissionPreset: e.target.value }) },
                  h('option', { value: 'full-access' }, '自动选择完全权限（免中途卡审批）'),
                  presets.map((p) => h('option', { key: p.id, value: p.id }, `${p.label || p.id}${p.sandbox ? ` · ${p.sandbox}` : ''}${p.approval ? ` / ${p.approval}` : ''}`)),
                ),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '默认工作区（未指定目录时使用）'),
                h('select', { className: 'dc-select', value: draft?.defaultWorkspaceId || '', onChange: (e) => patchDraft({ defaultWorkspaceId: e.target.value }) },
                  h('option', { value: '' }, '自动按任务路径匹配'),
                  workspaces.map((w) => h('option', { key: w.id, value: w.id }, `${w.title} — ${w.path}`)),
                ),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '默认自动验收命令（可留空，派单时单独指定）'),
                h('input', { type: 'text', className: 'dc-input', placeholder: '如 npm run build && npm test', value: draft?.defaultVerifyCommand || '', onChange: (e) => patchDraft({ defaultVerifyCommand: e.target.value }) }),
              ),
            ),
            h('div', { className: 'dc-grid-3' },
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '验收失败自动打回次数'),
                h('input', { type: 'number', min: 0, max: 5, className: 'dc-input', value: draft?.maxVerifyRetries ?? 2, onChange: (e) => patchDraft({ maxVerifyRetries: Number(e.target.value) }) }),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '防偷停最多自动续推'),
                h('input', { type: 'number', min: 0, max: 20, className: 'dc-input', value: draft?.maxAutoContinues ?? 5, onChange: (e) => patchDraft({ maxAutoContinues: Number(e.target.value) }) }),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '防卡死无响应阈值(秒)'),
                h('input', { type: 'number', min: 30, max: 3600, className: 'dc-input', value: draft?.stallThresholdSec ?? 180, onChange: (e) => patchDraft({ stallThresholdSec: Number(e.target.value) }) }),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '最大跨项目并发任务数'),
                h('input', { type: 'number', min: 1, max: 6, className: 'dc-input', value: draft?.maxConcurrentTasks ?? 3, onChange: (e) => patchDraft({ maxConcurrentTasks: Number(e.target.value) }) }),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '单任务 Token 熔断上限 (0=不限)'),
                h('input', { type: 'number', min: 0, step: 50000, className: 'dc-input', value: draft?.maxTaskTokens ?? 500000, onChange: (e) => patchDraft({ maxTaskTokens: Number(e.target.value) }) }),
              ),
              h('div', { className: 'dc-field' },
                h('label', { className: 'dc-label' }, '单任务轮次 / 耗时(分)上限'),
                h('div', { className: 'dc-row', style: { flexWrap: 'nowrap' } },
                  h('input', { type: 'number', min: 0, max: 100, className: 'dc-input', value: draft?.maxTaskTurns ?? 12, onChange: (e) => patchDraft({ maxTaskTurns: Number(e.target.value) }), title: '最大轮次' }),
                  h('input', { type: 'number', min: 0, max: 480, className: 'dc-input', value: draft?.maxTaskDurationMin ?? 45, onChange: (e) => patchDraft({ maxTaskDurationMin: Number(e.target.value) }), title: '最长耗时(分钟)' }),
                ),
              ),
            ),
            h('div', { className: 'dc-row' },
              h('label', { className: 'dc-check' },
                h('input', { type: 'checkbox', checked: draft?.autoVerifyEnabled !== false, onChange: (e) => patchDraft({ autoVerifyEnabled: e.target.checked }) }),
                '自动验收门禁（失败自动把报错打回给 DSH 修）',
              ),
              h('label', { className: 'dc-check' },
                h('input', { type: 'checkbox', checked: draft?.autoContinueEnabled !== false, onChange: (e) => patchDraft({ autoContinueEnabled: e.target.checked }) }),
                '防中途偷停自动续推监工',
              ),
              h('label', { className: 'dc-check' },
                h('input', { type: 'checkbox', checked: draft?.budgetGuardEnabled !== false, onChange: (e) => patchDraft({ budgetGuardEnabled: e.target.checked }) }),
                '单任务防烧额度自动熔断',
              ),
              h('label', { className: 'dc-check' },
                h('input', { type: 'checkbox', checked: draft?.autoCheckpoint !== false, onChange: (e) => patchDraft({ autoCheckpoint: e.target.checked }) }),
                '派单前自动建立检查点与回滚',
              ),
              h('label', { className: 'dc-check' },
                h('input', { type: 'checkbox', checked: draft?.workspaceSerialLock !== false, onChange: (e) => patchDraft({ workspaceSerialLock: e.target.checked }) }),
                '同目录防冲突串行排队',
              ),
              h('label', { className: 'dc-check' },
                h('input', { type: 'checkbox', checked: draft?.desktopNotificationsEnabled !== false, onChange: (e) => patchDraft({ desktopNotificationsEnabled: e.target.checked }) }),
                '不抢焦点 Windows 桌面横幅通知',
              ),
            ),
            h('div', { className: 'dc-row' },
              h('button', { type: 'button', className: 'dc-btn dc-btn-primary', disabled: saving, onClick: () => void saveConfig() }, saving ? '保存中...' : '保存全部配置'),
              h('span', { className: 'dc-sub dc-mono' }, state?.bridge?.bridgeFile ? `桥接：${state.bridge.bridgeFile}` : ''),
            ),
          ),

          // Card 3: Workflow prompts & One-click external AI client detection + auto-install
          !compact ? h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-head' },
              h('h3', { className: 'dc-card-title' }, '3. 协同规范提示词 & 外部 AI 客户端一键接入'),
              h('span', { className: 'dc-pill dc-pill-ok' }, 'MCP 握手与 /v1/health 自动下发'),
            ),

            // Auto-detected clients list with one-click install
            clients.length > 0 ? h('div', { className: 'dc-subcard' },
              h('strong', { style: { fontSize: '12.5px' } }, '本机 AI 客户端 MCP 接入状态（自动备份旧配置后安全写入）：'),
              h('div', { className: 'dc-grid' },
                clients.map((c) => h('div', { key: c.id, className: 'dc-fb-row' },
                  h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                    h('div', { className: 'dc-row' },
                      h('strong', null, c.name),
                      h('span', { className: c.configured ? 'dc-pill dc-pill-ok' : (c.detected ? 'dc-pill dc-pill-warn' : 'dc-pill') },
                        c.configured ? '已接入' : (c.detected ? '已检测到 · 未接入' : '未检测到目录'),
                      ),
                    ),
                    h('span', { className: 'dc-sub dc-mono', style: { fontSize: '11px' } }, c.configPath),
                  ),
                  c.writable ? h('button', {
                    type: 'button',
                    className: c.configured ? 'dc-btn dc-btn-sm' : 'dc-btn dc-btn-sm dc-btn-primary',
                    disabled: saving,
                    onClick: () => void installClient(c.id, c.name),
                  }, c.configured ? '重新写入' : '一键写入配置') : null,
                )),
              ),
            ) : null,

            h('div', { className: 'dc-field' },
              h('label', { className: 'dc-label' }, '给外部指挥 AI 的协同工作流提示词'),
              h('textarea', { className: 'dc-textarea', rows: 5, value: draft?.commanderWorkflowPrompt || '', onChange: (e) => patchDraft({ commanderWorkflowPrompt: e.target.value }) }),
            ),
            h('div', { className: 'dc-field' },
              h('label', { className: 'dc-label' }, '给 DSH 干活模型的通用交付、防偷停与无打扰实测要求'),
              h('textarea', { className: 'dc-textarea', style: { minHeight: '88px' }, rows: 4, value: draft?.workerDeliveryPrompt || '', onChange: (e) => patchDraft({ workerDeliveryPrompt: e.target.value }) }),
            ),
            h('label', { className: 'dc-check' },
              h('input', { type: 'checkbox', checked: draft?.autoAttachWorkerPrompt !== false, onChange: (e) => patchDraft({ autoAttachWorkerPrompt: e.target.checked }) }),
              '新派单时自动将「给 DSH 的通用交付与防偷停/防抢鼠键窗口要求」附加到任务指令开头',
            ),
            h('div', { className: 'dc-row' },
              h('button', {
                type: 'button', className: 'dc-btn dc-btn-primary', disabled: saving,
                onClick: () => void saveConfig({
                  commanderWorkflowPrompt: draft?.commanderWorkflowPrompt || '',
                  workerDeliveryPrompt: draft?.workerDeliveryPrompt || '',
                  autoAttachWorkerPrompt: draft?.autoAttachWorkerPrompt !== false,
                }, '协同提示词已保存并生效。'),
              }, saving ? '保存中...' : '保存提示词'),
              h('button', {
                type: 'button', className: 'dc-btn', disabled: saving || !state?.defaultPrompts,
                onClick: () => {
                  const dp = state?.defaultPrompts;
                  if (!dp) return;
                  patchDraft({ commanderWorkflowPrompt: dp.commanderWorkflowPrompt, workerDeliveryPrompt: dp.workerDeliveryPrompt, autoAttachWorkerPrompt: true });
                  void saveConfig({ commanderWorkflowPrompt: dp.commanderWorkflowPrompt, workerDeliveryPrompt: dp.workerDeliveryPrompt, autoAttachWorkerPrompt: true }, '已恢复默认提示词模板。');
                },
              }, '恢复默认模板'),
            ),

            h('div', { className: 'dc-subcard' },
              h('div', { className: 'dc-card-head' },
                h('div', { className: 'dc-seg' },
                  [['claude', 'Claude Code'], ['cursor', 'Cursor / Windsurf'], ['codex', 'Codex'], ['prompt', '通用 AI 提示词']].map(([k, lbl]) =>
                    h('button', { key: k, type: 'button', className: `dc-seg-btn ${snippetTab === k ? 'dc-seg-btn-active' : ''}`, onClick: () => setSnippetTab(k) }, lbl),
                  ),
                ),
                h('button', { type: 'button', className: 'dc-btn dc-btn-sm dc-btn-primary', onClick: () => copyText(activeSnippet, '已复制到剪贴板。') }, '一键复制'),
              ),
              h('pre', { className: 'dc-code' }, activeSnippet),
            ),
          ) : null,

          // Card 4: Live Task Monitor
          !compact ? h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-head' },
              h('h3', { className: 'dc-card-title' }, `4. 远程派单实时监控 (${tasks.length})`),
              tasks.length > 0 ? h('button', { type: 'button', className: 'dc-btn', onClick: () => void clearDone() }, '清理已完成') : null,
            ),
            tasks.length === 0
              ? h('div', { className: 'dc-sub' }, '暂无远程派单记录。直接在 Antigravity 或其他接入的 AI 中提出开发需求即可自动派单到这里。')
              : h('div', { className: 'dc-task-list' },
                tasks.map((task) => {
                  const st = statusMeta(task);
                  const diffState = expandedDiff[task.sessionId];
                  const cs = task.changesSummary;
                  const canRollback = Boolean(task.checkpoint?.canRollback || cs?.canRollback);
                  const isConfirmingRb = confirmRollback === task.sessionId;
                  const vr = task.verifyResult;
                  return h('div', { key: task.sessionId, className: `dc-task ${task.isStalled ? 'dc-task-stalled' : ''}` },
                    h('div', { className: 'dc-task-top' },
                      h('div', { className: 'dc-row' },
                        h('span', { className: 'dc-task-title' }, task.title || task.sessionId),
                        h('span', { className: st.cls }, h('span', { className: 'dc-dot' }), st.text),
                        vr ? h('span', { className: vr.passed ? 'dc-pill dc-pill-ok' : 'dc-pill dc-pill-err' },
                          vr.passed ? `验收通过 (${vr.attempts || 1}次)` : `验收失败 (码${vr.exitCode})`,
                        ) : null,
                        cs && cs.totalChanged > 0 ? h('span', { className: 'dc-pill' }, `改动 +${cs.addedCount} ~${cs.modifiedCount} -${cs.deletedCount}`) : null,
                        Array.isArray(task.fallbackHistory) && task.fallbackHistory.length > 0 ? h('span', { className: 'dc-pill dc-pill-warn' }, `切备用×${task.fallbackHistory.length}`) : null,
                        task.escalatedModel ? h('span', { className: 'dc-pill dc-pill-run' }, '已升级深思') : null,
                        (task.autoContinueCount || 0) > 0 ? h('span', { className: 'dc-pill dc-pill-run' }, `续推×${task.autoContinueCount}`) : null,
                        task.stoppedEarly ? h('span', { className: 'dc-pill dc-pill-warn' }, '疑似提前停步') : null,
                      ),
                      h('div', { className: 'dc-row' },
                        h('button', { type: 'button', className: 'dc-btn dc-btn-sm', onClick: () => openSession(task.sessionId) }, '打开会话'),
                        task.status !== 'running' ? h('button', { type: 'button', className: 'dc-btn dc-btn-sm dc-btn-primary', onClick: () => void nudgeTask(task.sessionId) }, '催继续干活') : null,
                        (task.verifyCommand || draft?.defaultVerifyCommand) ? h('button', { type: 'button', className: 'dc-btn dc-btn-sm', onClick: () => void runVerify(task.sessionId) }, '运行验收') : null,
                        h('button', { type: 'button', className: 'dc-btn dc-btn-sm', onClick: () => void toggleDiff(task.sessionId) }, diffState ? '收起改动' : '查看改动'),
                        canRollback ? h('button', { type: 'button', className: `dc-btn dc-btn-sm ${isConfirmingRb ? 'dc-btn-danger' : ''}`, onClick: () => void triggerRollback(task.sessionId) }, isConfirmingRb ? '确认回滚?' : '回滚') : null,
                        task.status === 'running' ? h('button', { type: 'button', className: 'dc-btn dc-btn-sm dc-btn-danger', onClick: () => void cancelTask(task.sessionId) }, '停止') : null,
                      ),
                    ),
                    h('div', { className: 'dc-task-meta' },
                      h('span', null, `模型：${formatModel(task.model)}`),
                      h('span', null, `耗时：${formatDuration(task.elapsedSec)}`),
                      task.lastToolName ? h('span', null, `最近工具：${task.lastToolName} (${task.toolCallCount || 0}次)`) : null,
                      (task.inputTokens || task.outputTokens) ? h('span', null, `Token：入 ${formatTokens(task.inputTokens)} / 出 ${formatTokens(task.outputTokens)}`) : null,
                      task.imageCount ? h('span', null, `附图：${task.imageCount}张`) : null,
                      h('span', null, `轮次：${task.turns || 1}`),
                      h('span', null, `更新：${formatTime(task.updatedAt)}`),
                    ),
                    task.cwd ? h('div', { className: 'dc-task-meta dc-mono' }, `目录：${task.cwd}`) : null,
                    task.lastPrompt ? h('div', { className: 'dc-task-prompt' }, `指令：${task.lastPrompt}`) : null,
                    task.lastError ? h('div', { className: 'dc-banner dc-banner-err' }, `错误：${task.lastError}`) : null,
                    diffState ? h('div', { className: 'dc-subcard' },
                      diffState.loading ? '正在扫描文件改动...' : (diffState.error
                        ? h('div', { className: 'dc-banner dc-banner-err' }, diffState.error)
                        : h('div', { className: 'dc-field' },
                          h('div', { className: 'dc-label' },
                            diffState.data?.available
                              ? `改动统计（${diffState.data.kind}）：新增 ${diffState.data.added?.length || 0}，修改 ${diffState.data.modified?.length || 0}，删除 ${diffState.data.deleted?.length || 0}`
                              : `无法获取改动：${diffState.data?.reason || '未知'}`,
                          ),
                          h('pre', { className: 'dc-code' },
                            diffState.data?.diffStat
                            || [...(diffState.data?.added || []).map((f) => `+ ${f}`), ...(diffState.data?.modified || []).map((f) => `~ ${f}`), ...(diffState.data?.deleted || []).map((f) => `- ${f}`)].join('\n')
                            || '（无文件改动）',
                          ),
                        )),
                    ) : null,
                  );
                }),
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
    return module.exports;
  },
});

/**
 * DSH Commander v2.4.0 浏览器端 UI（零构建产物）。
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
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'dsh-commander';
    const PANEL_KEY = 'dsh-commander';
    const CARD_SLOT = 'plugins.row.config';
    const CARD_KEY = 'dsh-commander#dsh-commander';

    const ROUTES = Object.freeze({
      state: '/api/dsh-commander.state',
      meta: '/api/dsh-commander.meta',
      live: '/api/dsh-commander.live',
      config: '/api/dsh-commander.config',
      dispatch: '/api/dsh-commander.dispatch',
      cancel: '/api/dsh-commander.cancel',
      deleteSession: '/api/dsh-commander.delete',
      deleteCompleted: '/api/dsh-commander.delete-completed',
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
      worktreeCleanup: '/api/dsh-commander.worktree-cleanup',
      installClient: '/api/dsh-commander.install-client',
      testNotify: '/api/dsh-commander.test-notify',
    });

    const STYLE_ID = 'dsh-commander-styles-v24';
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

    function formatModel(m) {
      if (!m || !m.provider || !m.model) return '未设置';
      return `${m.provider} / ${m.model}${m.reasoningEffort ? ` (${m.reasoningEffort})` : ''}`;
    }

    function formatTokens(n) {
      const v = Number(n) || 0;
      if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
      if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
      return String(v);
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

    function CommanderPanel({ compact }) {
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [activeTab, setActiveTab] = useState('overview');
      const [taskFilter, setTaskFilter] = useState('all');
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
      const [dispatching, setDispatching] = useState(false);
      const [newProfile, setNewProfile] = useState({ name: '', matchCwd: '', workspaceId: '', verifyCommand: '', maxTaskTokens: '' });
      const [newPrice, setNewPrice] = useState({ modelKey: '', inputPerM: '', outputPerM: '' });
      const dirtyRef = useRef(false);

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
          budgetGuardEnabled: cfg.budgetGuardEnabled !== false,
          workspaceSerialLock: cfg.workspaceSerialLock !== false,
          desktopNotificationsEnabled: cfg.desktopNotificationsEnabled !== false,
          notifySound: Boolean(cfg.notifySound),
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
          maxTaskTokens: toNumDraft(cfg.maxTaskTokens, 500000),
          maxTaskTurns: toNumDraft(cfg.maxTaskTurns, 12),
          maxTaskDurationMin: toNumDraft(cfg.maxTaskDurationMin, 45),
          modelCooldownSec: toNumDraft(cfg.modelCooldownSec, 240),
          maxConcurrentTasks: toNumDraft(cfg.maxConcurrentTasks, 3),
          stallThresholdSec: toNumDraft(cfg.stallThresholdSec, 180),
        });
      }, []);

      const loadFullState = useCallback(async (forceSyncDraft = false) => {
        try {
          const data = await apiRequest(ROUTES.state);
          setState(data);
          if (forceSyncDraft || !dirtyRef.current) {
            syncDraftFromConfig(data.config);
            dirtyRef.current = false;
          }
        } catch (err) {
          showToast(`读取状态失败：${err.message}`, true);
        } finally {
          setLoading(false);
        }
      }, [showToast, syncDraftFromConfig]);

      const loadLiveState = useCallback(async () => {
        if (typeof document !== 'undefined' && document.hidden) return;
        try {
          const live = await apiRequest(ROUTES.live);
          setState((prev) => (prev ? { ...prev, ...live } : live));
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
          showToast('已刷新模型目录与外部客户端状态');
        } catch (err) {
          showToast(`刷新元数据失败：${err.message}`, true);
        }
      }, [showToast]);

      useEffect(() => {
        void loadFullState(true);
        const timer = setInterval(() => { void loadLiveState(); }, 4000);
        const onVis = () => {
          if (!document.hidden) void loadLiveState();
        };
        document.addEventListener('visibilitychange', onVis);
        return () => {
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVis);
        };
      }, [loadFullState, loadLiveState]);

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
            checkpointMaxCount: parseNumDraft(numInputs.checkpointMaxCount, 20, 1),
            checkpointMaxTotalMb: parseNumDraft(numInputs.checkpointMaxTotalMb, 200, 20),
            maxAutoContinues: parseNumDraft(numInputs.maxAutoContinues, 5, 0),
            maxVerifyRetries: parseNumDraft(numInputs.maxVerifyRetries, 2, 0),
            verifyTimeoutSec: parseNumDraft(numInputs.verifyTimeoutSec, 120, 10),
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

      const handleQuickDispatch = async (promptOverride = '') => {
        const prompt = (promptOverride || quickPrompt).trim();
        if (!prompt) {
          showToast('请先输入测试派单内容', true);
          return;
        }
        setDispatching(true);
        try {
          const res = await apiRequest(ROUTES.dispatch, {
            method: 'POST',
            body: JSON.stringify({
              prompt,
              ...(quickCwd.trim() ? { cwd: quickCwd.trim() } : {}),
              ...(quickVerify.trim() ? { verifyCommand: quickVerify.trim() } : {}),
              wait: false,
            }),
          });
          if (!promptOverride) setQuickPrompt('');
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

      if (loading || !state || !draft || !numInputs) {
        return h('div', { className: compact ? 'dc-compact' : 'dc-page' }, '正在加载 DSH 指挥中心 v2.4.0...');
      }

      const groups = state.catalog?.groups || [];
      const flatModels = [];
      for (const g of groups) {
        for (const m of (g.models || [])) {
          flatModels.push({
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
      const q = modelSearch.trim().toLowerCase();
      const filteredModels = flatModels.filter((item) => {
        if (providerFilter && item.provider !== providerFilter) return false;
        if (!q) return true;
        return item.provider.toLowerCase().includes(q)
          || item.providerLabel.toLowerCase().includes(q)
          || item.model.toLowerCase().includes(q)
          || item.modelLabel.toLowerCase().includes(q);
      });

      const currentModelMeta = flatModels.find((m) => m.provider === draft.provider && m.model === draft.model);
      const effortOptions = currentModelMeta?.reasoningEfforts || [];
      const tasks = state.tasks || [];
      const pendingApprovals = tasks.filter((t) => t.status === 'input-required');
      const runningCount = tasks.filter((t) => t.status === 'running').length;
      const completedDeletableCount = tasks.filter((t) => !['running', 'input-required', 'queued'].includes(t.status)).length;
      const statsToday = state.stats?.today || {};
      const stats7 = state.stats?.last7Days || {};
      const health = state.modelHealth || { coolingCount: 0, items: [] };
      const checkpoints = state.checkpoints || { count: 0, totalMb: 0, maxCount: 20, maxTotalMb: 200 };
      const worktrees = state.worktrees || [];

      const rawPresets = state.permissionPresets?.presets || [];
      const hasFullAccessPreset = rawPresets.some((p) => p.id === 'full-access');

      const filteredTasks = tasks.filter((t) => {
        if (taskFilter === 'running') return t.status === 'running';
        if (taskFilter === 'approval') return t.status === 'input-required';
        if (taskFilter === 'attention') return t.isStalled || t.stoppedEarly || t.budgetTripped || t.status === 'error' || (t.verifyResult && !t.verifyResult.passed);
        return true;
      });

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
              h('span', null, 'DSH 指挥中心 v2.4.0'),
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
                h('span', { className: 'dc-badge' }, `v${state.version || '2.4.0'}`),
                h('span', { className: state.bridge?.running ? 'dc-badge dc-badge-ok' : 'dc-badge dc-badge-err' },
                  state.bridge?.running ? `● 桥接在线 127.0.0.1:${state.bridge.port}` : '● 桥接未运行'),
                pendingApprovals.length > 0
                  ? h('span', { className: 'dc-badge dc-badge-warn' }, `⚠ ${pendingApprovals.length} 个待审批`)
                  : null,
                health.coolingCount > 0
                  ? h('span', { className: 'dc-badge dc-badge-warn' }, `❄ ${health.coolingCount} 个模型冷却中`)
                  : null,
              ),
              h('div', { className: 'dc-sub' },
                `当前接单模型：${formatModel(state.effectiveModel)} · 并发 ${state.concurrency?.activeTasks || 0}/${state.concurrency?.maxConcurrentTasks || 3} · 排队 ${state.concurrency?.queuedTasks || 0}`),
            ),
            h('div', { className: 'dc-row' },
              h('label', { className: 'dc-switch' },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(draft.enabled),
                  onChange: (e) => void saveExactPatch({ enabled: e.target.checked }, e.target.checked ? '已开启接单' : '已暂停接单'),
                }),
                draft.enabled ? '允许外部 AI 指挥' : '已暂停接单',
              ),
              h('button', { className: 'dc-btn', onClick: () => void refreshMeta() }, '刷新模型与客户端'),
              h('button', { className: 'dc-btn dc-btn-primary', disabled: saving, onClick: () => void saveFullConfig() },
                saving ? '保存中...' : '保存全部设置'),
            ),
          ),

          toast ? h('div', { className: toast.isError ? 'dc-toast dc-toast-err' : 'dc-toast' }, toast.text) : null,

          // 4-Tab Navigation
          h('div', { className: 'dc-tabs', role: 'tablist' },
            [
              { id: 'overview', label: '控制台总览' },
              { id: 'tasks', label: `任务监控 (${tasks.length}${runningCount ? ` · ${runningCount} 运行` : ''})` },
              { id: 'models', label: `模型与路由${health.coolingCount ? ` (❄${health.coolingCount})` : ''}` },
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
                h('span', { className: 'dc-stat-sub' }, `运行 ${state.concurrency?.activeTasks || 0} · 锁目录 ${state.concurrency?.lockedWorkspaces || 0}`),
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
                  placeholder: '可选：目标目录 cwd（留空则走默认工作区）',
                  value: quickCwd,
                  onChange: (e) => setQuickCwd(e.target.value),
                }),
                h('input', {
                  className: 'dc-input',
                  placeholder: '可选：自动验收命令（如 npm test）',
                  value: quickVerify,
                  onChange: (e) => setQuickVerify(e.target.value),
                }),
              ),
              h('div', { className: 'dc-row' },
                h('button', {
                  className: 'dc-btn dc-btn-primary',
                  disabled: dispatching || !quickPrompt.trim(),
                  onClick: () => void handleQuickDispatch(),
                }, dispatching ? '派单中...' : '立即派发给 DSH'),
              ),
            ),
          ) : null,

          // ================= TAB 2: TASKS =================
          activeTab === 'tasks' ? h('div', { className: 'dc-card' },
            h('div', { className: 'dc-card-title' },
              h('span', null, `任务实时监控 (${filteredTasks.length}/${tasks.length})`),
              h('div', { className: 'dc-row' },
                [
                  { id: 'all', label: '全部' },
                  { id: 'running', label: '运行中' },
                  { id: 'approval', label: '待审批' },
                  { id: 'attention', label: '需关注' },
                ].map((f) => h('button', {
                  key: f.id,
                  className: taskFilter === f.id ? 'dc-btn dc-btn-sm dc-btn-primary' : 'dc-btn dc-btn-sm',
                  onClick: () => setTaskFilter(f.id),
                }, f.label)),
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

            filteredTasks.length === 0
              ? h('div', { className: 'dc-sub' }, '当前筛选下暂无任务记录。')
              : h('div', { className: 'dc-list' },
                filteredTasks.map((task) => {
                  const sm = statusMeta(task);
                  const diffState = expandedDiff[task.sessionId];
                  const logState = expandedLogs[task.sessionId];
                  const swOpen = Boolean(switchOpen[task.sessionId]);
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
                        task.verifyCommand || draft.defaultVerifyCommand
                          ? h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleVerify(task.sessionId) }, '验收')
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
                      h('span', null, `耗时：${formatDuration(task.elapsedSec)}`),
                      h('span', null, `工具：${task.toolCallCount || 0}${task.lastToolName ? ` (${task.lastToolName})` : ''}`),
                      h('span', null, `Token：${formatTokens((task.inputTokens || 0) + (task.outputTokens || 0))}`),
                      task.cwd ? h('span', null, `目录：${task.cwd}`) : null,
                      task.updatedAt ? h('span', null, `更新：${formatTime(task.updatedAt)}`) : null,
                    ),
                    task.lastError ? h('div', { className: 'dc-sub', style: { color: '#dc2626' } }, `报错：${task.lastError}`) : null,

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
              (health.items || []).length > 0 ? h('div', { className: 'dc-list' },
                health.items.map((item) => h('div', { key: item.modelKey, className: 'dc-item-top' },
                  h('span', { className: 'dc-sub' }, `${item.modelKey} · 连续失败 ${item.failures} 次${item.lastError ? ` · ${item.lastError.slice(0, 70)}` : ''}`),
                  h('div', { className: 'dc-row' },
                    h('span', { className: item.coolingDown ? 'dc-badge dc-badge-warn' : 'dc-badge dc-badge-ok' },
                      item.coolingDown ? `冷却中 (${item.remainingSec}s)` : '健康'),
                    h('button', { className: 'dc-btn dc-btn-sm', onClick: () => void handleResetHealth(item.modelKey) }, '复位'),
                  ),
                )),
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
              worktrees.length > 0 ? h('div', { className: 'dc-list' },
                worktrees.map((wt) => h('div', { key: wt.id, className: 'dc-item-top' },
                  h('span', { className: 'dc-sub' }, `Worktree: ${wt.branchName || wt.id} (${wt.worktreeRoot})`),
                  h('button', {
                    className: 'dc-btn dc-btn-sm dc-btn-danger',
                    onClick: async () => {
                      try {
                        const res = await apiRequest(ROUTES.worktreeCleanup, { method: 'POST', body: JSON.stringify({ id: wt.id, deleteBranch: true }) });
                        setState((p) => (p ? { ...p, worktrees: res.worktrees } : p));
                        showToast(`已清理 Worktree ${wt.id}`);
                      } catch (err) { showToast(`清理失败：${err.message}`, true); }
                    },
                  }, '清理'),
                )),
              ) : null,
            ),

            // External Clients & Prompts
            h('div', { className: 'dc-card' },
              h('div', { className: 'dc-card-title' },
                h('span', null, '4. 外部 AI 客户端一键接入 & 工作流提示词'),
                h('span', { className: 'dc-badge dc-badge-ok' }, 'MCP 握手与 /v1/health 自动下发'),
              ),
              h('div', { className: 'dc-list' },
                (state.clients || []).map((c) => h('div', { key: c.id, className: 'dc-item-top' },
                  h('span', { className: 'dc-sub', style: { wordBreak: 'break-all', flex: '1 1 280px' } }, `${c.name} · ${c.configPath}${c.serverExists === false ? ' (警告：MCP 脚本缺失)' : ''}`),
                  h('div', { className: 'dc-row' },
                    h('span', { className: c.configured ? 'dc-badge dc-badge-ok' : 'dc-badge' }, c.configured ? '已接入' : (c.detected ? '已检测到未配置' : '未检测到')),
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

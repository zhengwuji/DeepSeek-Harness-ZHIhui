import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeChanges,
  computeUnifiedDiff,
  createCheckpoint,
  deleteCheckpoint,
  gcCheckpoints,
  getCheckpointsDiskUsage,
  rollbackCheckpoint,
} from './checkpoint.js';
import { ModelCircuitBreaker, toModelKey } from './circuit-breaker.js';
import { sendDesktopNotification } from './notifier.js';
import { buildVerifyFailureFollowup, runVerifyCommand } from './verify-gate.js';
import {
  createIsolatedWorktree,
  isGitWorkingTree,
  listIsolatedWorktrees,
  removeIsolatedWorktree,
} from './worktree-manager.js';

function isTempPath(targetPath) {
  const norm = normalizeWinPath(targetPath);
  const tmpNorm = normalizeWinPath(os.tmpdir());
  if (tmpNorm && (norm === tmpNorm || norm.startsWith(`${tmpNorm}\\`) || norm.startsWith(`${tmpNorm}/`))) return true;
  return /[/\\](temp|tmp|__tmp__)[/\\]?/i.test(targetPath);
}

/**
 * Derive a clean, concise session title from explicit title or prompt text.
 * Preserves leading numbers that are part of real titles (e.g. "3D 贪吃蛇", "2048 小游戏")
 * while stripping Markdown headings / bullet markers / numbered list prefixes ("1. ", "2) ").
 */
export function deriveTaskTitle(explicitTitle, promptText, prefix = '') {
  const trimmedPrefix = typeof prefix === 'string' ? prefix.trim() : '';
  const cleanPrefix = trimmedPrefix ? `${trimmedPrefix} ` : '';
  const maxTotal = 60;

  const rawExplicit = typeof explicitTitle === 'string' ? explicitTitle.replace(/\s+/g, ' ').trim() : '';
  if (rawExplicit) {
    const alreadyPrefixed = trimmedPrefix && rawExplicit.startsWith(trimmedPrefix);
    const avail = alreadyPrefixed ? maxTotal : Math.max(12, maxTotal - cleanPrefix.length);
    const base = rawExplicit.length > Math.min(42, avail)
      ? `${rawExplicit.slice(0, Math.min(41, avail - 1))}…`
      : rawExplicit;
    return alreadyPrefixed ? base : `${cleanPrefix}${base}`;
  }

  const text = typeof promptText === 'string' ? promptText : '';
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^(?:\s*(?:[#>*\-]+\s+|\d+[.)、]\s+))+/, '').trim())
    .filter((l) => l && !l.startsWith('```') && !l.startsWith('【DSH 接单'));
  let candidate = lines[0] || text.replace(/\s+/g, ' ').trim();
  candidate = candidate
    .replace(/\[\[TASK_DONE\]\]/gi, '')
    .replace(/^(请帮我|帮我|请你|请先|请直接|请把|请在当前(?:工作)?目录(?:下|中|里)?|请|现在|麻烦|需要你|我希望你|指挥\s*DSH\s*|让\s*DSH\s*)+/i, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let clause = candidate.split(/[。！？!?\n；;]/)[0]?.trim() || candidate;
  const commaParts = clause.split(/[，,]/);
  if (commaParts.length > 1 && commaParts[0].trim().length >= 10) {
    clause = commaParts[0].trim();
  }
  const avail = Math.max(12, Math.min(32, maxTotal - cleanPrefix.length));
  const rawBase = clause || '远程开发任务';
  const clipped = rawBase.length > avail ? `${rawBase.slice(0, avail - 1)}…` : rawBase;
  return `${cleanPrefix}${clipped}`;
}

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_SESSION_LOGS = 80;
const DEFERRED_LOCK_MAX_MS = 10 * 60 * 1000;

const EXT_TO_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
});

const RECOVERABLE_ERROR_RE =
  /403|429|500|502|503|504|forbidden|ip_not_allowed|rate[_ -]?limit|quota|insufficient|overloaded|unavailable|timeout|timed out|econnrefused|econnreset|etimedout|fetch failed|permission_error|service_unavailable/i;

const TASK_DONE_MARKER = '[[TASK_DONE]]';

const PREMATURE_STOP_RE =
  /是否需要我继续|需要我继续吗|要不要我继续|请确认是否继续|请告知是否继续|确认后我再|等你确认|等待你的确认|回复[“"「]?继续[”"」]?|请输入继续|接下来我可以帮你|下一步我可以|下一阶段我可以|第一阶段已完成|已完成第一步|等待你的指令|等待进一步指令|请指示下一步|需要继续执行吗|是否继续执行|would you like me to continue|shall i proceed|shall i continue|should i continue|let me know if you want me to|please confirm if you want|waiting for your confirmation|ready to proceed\?/i;

export function detectPrematureStop(assistantText, pendingInput = null) {
  if (pendingInput && Object.keys(pendingInput).length > 0) {
    return { premature: true, doneMarker: false, reason: 'input-required' };
  }
  const text = typeof assistantText === 'string' ? assistantText.trim() : '';
  if (text.includes(TASK_DONE_MARKER)) {
    return { premature: false, doneMarker: true, reason: 'done-marker' };
  }
  if (!text) {
    return { premature: true, doneMarker: false, reason: 'empty-reply' };
  }
  const m = text.match(PREMATURE_STOP_RE);
  if (m) {
    return { premature: true, doneMarker: false, reason: `asked-to-continue:${m[0]}` };
  }
  return { premature: false, doneMarker: false, reason: 'settled' };
}

const AUTO_CONTINUE_NUDGE =
  '【指挥中心自动续推监工】检测到你在任务尚未彻底完成时就提前停下或反问确认。请不要等待确认、不要分阶段停步，立刻继续把剩余全部开发、修复和无打扰自测（严禁抢占用户鼠标、键盘与正常窗口）一次性做完；只有全部完成并实测通过后，才在最终回复末尾附上 [[TASK_DONE]]。';

function readService(ctx, name) {
  try {
    if (typeof ctx.get === 'function') {
      const svc = ctx.get(name);
      if (svc !== undefined) return svc;
    }
  } catch {
    // ignore Cordis strict inject warning when optional
  }
  try {
    return ctx[name];
  } catch {
    return undefined;
  }
}

function normalizeWinPath(p) {
  if (!p || typeof p !== 'string') return '';
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if ((block.type === 'text' || block.type === 'output_text' || block.type === 'input_text') && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'tool_use' || block.type === 'tool-call') {
      parts.push(`[ToolCall:${block.name || block.toolName || 'tool'}]`);
    } else if (block.type === 'tool_result' || block.type === 'tool-result') {
      const isErr = block.isError || block.is_error;
      if (isErr) {
        parts.push(`[ToolError:${typeof block.content === 'string' ? block.content.slice(0, 200) : 'error'}]`);
      }
    }
  }
  return parts.join('\n').trim();
}

function isOnlyToolErrorText(text) {
  const clean = String(text || '').trim();
  if (!clean) return true;
  const stripped = clean.replace(/\[Tool(?:Call|Error):[^\]]*\]/g, '').trim();
  return !stripped;
}

function summarizeAssistantRecords(records) {
  if (!Array.isArray(records)) return '';
  const items = [];
  for (const rec of records) {
    if (!rec || typeof rec !== 'object') continue;
    const msg = rec.data?.message ?? rec.message ?? rec;
    const rawContent = msg?.content ?? msg?.parts ?? msg?.text ?? rec.text ?? rec.outputText;
    const text = extractTextFromContent(rawContent);
    if (text) {
      items.push({ seq: rec.seq ?? rec.data?.seq ?? 0, text });
    }
  }
  if (items.length >= 2 && Number.isFinite(items[0].seq) && Number.isFinite(items[items.length - 1].seq)) {
    if (items[0].seq > items[items.length - 1].seq) {
      items.reverse();
    }
  }
  return items.map((x) => x.text).join('\n\n').trim();
}

function loadImagesFromParam(rawImages) {
  if (!Array.isArray(rawImages) || rawImages.length === 0) return [];
  const loaded = [];
  for (const item of rawImages.slice(0, MAX_IMAGES)) {
    if (typeof item === 'string' && item.trim()) {
      const filePath = path.resolve(item.trim());
      if (!fs.existsSync(filePath)) {
        throw Object.assign(new Error(`Image file not found: ${filePath}`), { statusCode: 400 });
      }
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size === 0) {
        throw Object.assign(new Error(`Invalid image file: ${filePath}`), { statusCode: 400 });
      }
      if (stat.size > MAX_IMAGE_BYTES) {
        throw Object.assign(new Error(`Image too large (>8MB): ${filePath}`), { statusCode: 400 });
      }
      const ext = path.extname(filePath).toLowerCase();
      const mediaType = EXT_TO_MIME[ext];
      if (!mediaType) {
        throw Object.assign(new Error(`Unsupported image format "${ext}" (use png/jpg/webp/gif)`), { statusCode: 400 });
      }
      loaded.push({
        data: fs.readFileSync(filePath).toString('base64'),
        mediaType,
        name: path.basename(filePath),
        sourcePath: filePath,
      });
    } else if (item && typeof item === 'object' && typeof item.base64 === 'string' && item.base64.trim()) {
      const mediaType = typeof item.mediaType === 'string' && item.mediaType.startsWith('image/')
        ? item.mediaType
        : 'image/png';
      loaded.push({
        data: item.base64.trim(),
        mediaType,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'image.png',
        sourcePath: '',
      });
    }
  }
  return loaded;
}

function dedupeFallbackHistory(existingList = [], newList = []) {
  const merged = [];
  const seen = new Set();
  for (const item of [...existingList, ...newList]) {
    if (!item || typeof item !== 'object') continue;
    const key = `${item.attempt}|${item.model}|${item.at}|${item.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged.slice(-12);
}

export class DshAdapter {
  constructor(ctx, store, logger) {
    this.ctx = ctx;
    this.store = store;
    this.logger = logger;
    this.recentSessionErrors = new Map();
    this.activeWaitSessions = new Set();
    this.cancelledSessions = new Set();
    this.stalledNotified = new Set();

    // Model health circuit breaker
    this.circuitBreaker = new ModelCircuitBreaker();

    // Concurrency & per-workspace serial queue
    this.workspaceLocks = new Map(); // cwdKey -> Promise
    this.deferredLockReleasers = new Map(); // sessionId -> { release, timer }
    this.activeExecCount = 0;
    this.queuedCount = 0;
    this.globalWaitQueue = [];

    // SSE real-time session event bus & ring-buffer logs
    this.sessionSubscribers = new Map(); // sessionId -> Set<(event) => void>
    this.globalSubscribers = new Set();
    this.sessionLogs = new Map(); // sessionId -> Array<event>

    // Worktree tracking
    this.worktrees = new Map(); // worktreeId -> info

    // Auto-delete checkpoints when tasks are evicted or cleared
    this.store.onTasksEvicted = (evictedTasks) => {
      for (const t of evictedTasks || []) {
        if (t?.sessionId) {
          deleteCheckpoint(t.sessionId, this.store.checkpointsDir);
          this.cleanupSessionMemory(t.sessionId);
        }
      }
    };

    // Lightweight periodic watchdog (only checks when running tasks exist)
    this._watchdogTimer = setInterval(() => {
      void this.runPeriodicWatchdog();
    }, 15000);
    this._watchdogTimer.unref?.();
  }

  dispose() {
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
    for (const [sid] of this.deferredLockReleasers.entries()) {
      this.releaseDeferredLock(sid);
    }
    this.store.flush();
  }

  cleanupSessionMemory(sessionId) {
    if (!sessionId) return;
    this.recentSessionErrors.delete(sessionId);
    this.cancelledSessions.delete(sessionId);
    this.stalledNotified.delete(sessionId);
    this.sessionLogs.delete(sessionId);
    this.releaseDeferredLock(sessionId);
  }

  emitSessionEvent(sessionId, event) {
    if (!sessionId || !event) return;
    const payload = {
      sessionId,
      time: event.time || new Date().toISOString(),
      type: event.type || 'info',
      ...event,
    };

    // Store in ring buffer
    let buf = this.sessionLogs.get(sessionId);
    if (!buf) {
      buf = [];
      this.sessionLogs.set(sessionId, buf);
    }
    buf.push(payload);
    if (buf.length > MAX_SESSION_LOGS) {
      buf.splice(0, buf.length - MAX_SESSION_LOGS);
    }
    // Bound total tracked sessions in log memory
    if (this.sessionLogs.size > 60) {
      const oldestKey = this.sessionLogs.keys().next().value;
      if (oldestKey && oldestKey !== sessionId) this.sessionLogs.delete(oldestKey);
    }

    // Clear stalled notification when fresh activity arrives
    if (payload.type === 'assistant' || payload.type === 'tool' || payload.type === 'status') {
      this.stalledNotified.delete(sessionId);
    }

    const subs = this.sessionSubscribers.get(sessionId);
    if (subs) {
      for (const fn of subs) {
        try { fn(payload); } catch { /* ignore */ }
      }
    }
    for (const fn of this.globalSubscribers) {
      try { fn(payload); } catch { /* ignore */ }
    }
  }

  subscribeSessionEvents(sessionId, listener, { replay = 20 } = {}) {
    if (typeof listener !== 'function') return () => {};
    if (sessionId === '*') {
      this.globalSubscribers.add(listener);
      return () => { this.globalSubscribers.delete(listener); };
    }
    if (!this.sessionSubscribers.has(sessionId)) {
      this.sessionSubscribers.set(sessionId, new Set());
    }
    this.sessionSubscribers.get(sessionId).add(listener);

    if (replay > 0) {
      const recent = (this.sessionLogs.get(sessionId) || []).slice(-replay);
      for (const ev of recent) {
        try { listener({ ...ev, replayed: true }); } catch { /* ignore */ }
      }
    }

    return () => {
      const set = this.sessionSubscribers.get(sessionId);
      if (set) {
        set.delete(listener);
        if (set.size === 0) this.sessionSubscribers.delete(sessionId);
      }
    };
  }

  getSessionLogs(sessionId, limit = 40) {
    const buf = this.sessionLogs.get(sessionId) || [];
    const n = Math.min(Math.max(Number(limit) || 40, 1), MAX_SESSION_LOGS);
    return buf.slice(-n);
  }

  onSessionStatusChanged(sessionId, nextStatus) {
    if (!sessionId) return;
    this.emitSessionEvent(sessionId, { type: 'status', status: nextStatus });
    if (nextStatus !== 'running') {
      this.releaseDeferredLock(sessionId);
    }
  }

  async runPeriodicWatchdog() {
    const runningTasks = this.store.tasks.filter((t) => t.status === 'running');
    if (runningTasks.length === 0) return;
    const now = Date.now();
    const stallMs = (this.store.config.stallThresholdSec || 180) * 1000;

    for (const t of runningTasks) {
      if (this.store.config.budgetGuardEnabled && !t.budgetTripped) {
        const check = this.evaluateBudget(t.sessionId);
        if (check.tripped) {
          await this.enforceBudgetIfNeeded(t.sessionId).catch(() => {});
          continue;
        }
      }
      const lastActMs = t.lastActivityAt ? Date.parse(t.lastActivityAt) : Date.parse(t.startedAt || t.createdAt || now);
      const agoSec = Math.max(0, Math.round((now - lastActMs) / 1000));
      if ((now - lastActMs) >= stallMs && !this.stalledNotified.has(t.sessionId)) {
        this.stalledNotified.add(t.sessionId);
        this.emitSessionEvent(t.sessionId, {
          type: 'stall',
          summary: `已无响应 ${agoSec} 秒`,
          lastActivityAgoSec: agoSec,
        });
        this.notify('DSH 指挥中心 · 疑似卡死提醒', `任务「${t.title || t.sessionId}」已无响应 ${agoSec} 秒，建议查看或介入。`, `stall:${t.sessionId}`);
      }
    }
  }

  recordSessionError(sessionId, message) {
    if (!sessionId) return;
    const msg = String(message || 'error');
    this.recentSessionErrors.set(sessionId, {
      message: msg,
      time: Date.now(),
    });
    if (this.recentSessionErrors.size > 100) {
      const oldestKey = this.recentSessionErrors.keys().next().value;
      if (oldestKey) this.recentSessionErrors.delete(oldestKey);
    }
    this.emitSessionEvent(sessionId, { type: 'error', summary: msg.slice(0, 300) });
  }

  notify(title, body, dedupeKey = '') {
    const cfg = this.store.config;
    if (!cfg.desktopNotificationsEnabled) return;
    void sendDesktopNotification({
      title,
      body,
      silent: !cfg.notifySound,
      enabled: true,
      dedupeKey,
      logger: this.logger,
    });
  }

  async testNotification() {
    return await sendDesktopNotification({
      title: 'DSH 指挥中心 · 通知测试',
      body: '桌面静默横幅通知已就绪，不会抢占你的鼠标与窗口焦点。',
      silent: !this.store.config.notifySound,
      enabled: true,
      force: true,
      logger: this.logger,
    });
  }

  getConcurrencyStatus() {
    return {
      activeTasks: this.activeExecCount,
      queuedTasks: this.queuedCount,
      maxConcurrentTasks: this.store.config.maxConcurrentTasks || 3,
      workspaceSerialLock: this.store.config.workspaceSerialLock !== false,
      lockedWorkspaces: this.workspaceLocks.size,
      heldBackgroundLocks: this.deferredLockReleasers.size,
    };
  }

  holdDeferredLock(sessionId, releaseFn) {
    if (!sessionId || typeof releaseFn !== 'function') return;
    this.releaseDeferredLock(sessionId);
    const timer = setTimeout(() => {
      this.releaseDeferredLock(sessionId);
    }, DEFERRED_LOCK_MAX_MS);
    timer.unref?.();
    this.deferredLockReleasers.set(sessionId, { release: releaseFn, timer });
  }

  releaseDeferredLock(sessionId) {
    const entry = this.deferredLockReleasers.get(sessionId);
    if (!entry) return;
    this.deferredLockReleasers.delete(sessionId);
    clearTimeout(entry.timer);
    try { entry.release(); } catch { /* ignore */ }
  }

  /**
   * Acquires global concurrency slot + per-workspace serial lock (when enabled).
   * If `fn` returns a running session without waiting (`wait: false` or `wait-timeout`),
   * the per-workspace lock stays held until the session goes idle (or safety timeout)
   * so another dispatch to the same directory cannot overwrite files mid-turn.
   */
  async withExecutionSlot(cwdKey, fn) {
    const maxConc = Math.max(1, Math.min(6, Number(this.store.config.maxConcurrentTasks) || 3));
    const useWsLock = this.store.config.workspaceSerialLock !== false && Boolean(cwdKey);

    const runWithGlobal = async () => {
      if (this.activeExecCount >= maxConc) {
        this.queuedCount += 1;
        await new Promise((resolve) => this.globalWaitQueue.push(resolve));
        this.queuedCount = Math.max(0, this.queuedCount - 1);
      }
      this.activeExecCount += 1;
      try {
        return await fn();
      } finally {
        this.activeExecCount = Math.max(0, this.activeExecCount - 1);
        const next = this.globalWaitQueue.shift();
        if (next) next();
      }
    };

    if (!useWsLock) {
      return await runWithGlobal();
    }

    const hadPrior = this.workspaceLocks.has(cwdKey);
    const prevTail = hadPrior ? this.workspaceLocks.get(cwdKey) : null;
    let releaseWs;
    let released = false;
    const myGate = new Promise((resolve) => {
      releaseWs = () => {
        if (released) return;
        released = true;
        resolve();
        if (this.workspaceLocks.get(cwdKey) === nextTail) {
          this.workspaceLocks.delete(cwdKey);
        }
      };
    });
    const nextTail = prevTail ? prevTail.catch(() => {}).then(() => myGate) : myGate;
    this.workspaceLocks.set(cwdKey, nextTail);

    if (hadPrior && prevTail) {
      this.queuedCount += 1;
      try {
        await prevTail.catch(() => {});
      } finally {
        this.queuedCount = Math.max(0, this.queuedCount - 1);
      }
    }

    let keepLockedSessionId = '';
    try {
      const result = await runWithGlobal();
      if (result && result.status === 'running' && result.sessionId) {
        keepLockedSessionId = result.sessionId;
      }
      return result;
    } finally {
      if (keepLockedSessionId) {
        this.holdDeferredLock(keepLockedSessionId, releaseWs);
      } else {
        releaseWs();
      }
    }
  }

  getServices() {
    return {
      sessionController: readService(this.ctx, 'sessionController'),
      modelController: readService(this.ctx, 'modelController'),
      agentDefaultModel: readService(this.ctx, 'agentDefaultModel'),
      workspaceRegistry: readService(this.ctx, 'workspaceRegistry'),
      permissionPresets: readService(this.ctx, 'permissionPresets'),
      agents: readService(this.ctx, 'agents'),
      sessions: readService(this.ctx, 'sessions'),
      sessionQuery: readService(this.ctx, 'sessionQuery'),
      llm: readService(this.ctx, 'llm'),
      approval: readService(this.ctx, 'approval'),
      connection: readService(this.ctx, 'connection'),
    };
  }

  capabilities() {
    const s = this.getServices();
    return {
      sessionController: Boolean(s.sessionController),
      modelController: Boolean(s.modelController),
      agentDefaultModel: Boolean(s.agentDefaultModel),
      workspaceRegistry: Boolean(s.workspaceRegistry),
      permissionPresets: Boolean(s.permissionPresets),
      agents: Boolean(s.agents),
      sessionQuery: Boolean(s.sessionQuery),
      approval: Boolean(s.approval),
      connection: Boolean(s.connection?.fetch?.register),
    };
  }

  getDshDefaultModel() {
    const { agentDefaultModel } = this.getServices();
    try {
      const sel = agentDefaultModel?.currentSelection?.();
      if (sel && sel.provider && sel.model) {
        return {
          provider: String(sel.provider),
          model: String(sel.model),
          reasoningEffort: sel.reasoningEffort ? String(sel.reasoningEffort) : '',
        };
      }
    } catch {
      // ignore
    }
    return null;
  }

  resolveEffectiveModel(override = null, options = {}) {
    if (override && override.provider && override.model) {
      return {
        source: 'override',
        provider: String(override.provider),
        model: String(override.model),
        reasoningEffort: override.reasoningEffort ? String(override.reasoningEffort) : '',
      };
    }
    const cfg = this.store.config;
    const profile = options.profile || null;
    const role = typeof options.role === 'string' ? options.role.trim().toLowerCase() : '';

    if (role && profile?.roleModels?.[role]) {
      return {
        source: `profile-role-${role}`,
        ...profile.roleModels[role],
      };
    }
    if (role && cfg.roleModels?.[role]) {
      return {
        source: `role-${role}`,
        ...cfg.roleModels[role],
      };
    }
    if (profile && profile.provider && profile.model) {
      return {
        source: 'workspace-profile',
        provider: profile.provider,
        model: profile.model,
        reasoningEffort: profile.reasoningEffort || '',
      };
    }
    if (cfg.modelMode === 'custom' && cfg.provider && cfg.model) {
      return {
        source: 'commander-custom',
        provider: cfg.provider,
        model: cfg.model,
        reasoningEffort: cfg.reasoningEffort || '',
      };
    }
    const dshDef = this.getDshDefaultModel();
    if (dshDef) {
      return {
        source: 'dsh-default',
        ...dshDef,
      };
    }
    return null;
  }

  async resolveModelChainAsync(override = null, options = {}) {
    let primary = this.resolveEffectiveModel(override, options);
    const profile = options.profile || null;
    const visionModel = profile?.roleModels?.vision || this.store.config.roleModels?.vision;

    if (
      !override
      && options.hasImages
      && this.store.config.autoVisionSwitch !== false
      && visionModel
      && primary
    ) {
      const primaryVision = await this.modelSupportsImages(primary);
      if (!primaryVision) {
        primary = {
          source: 'role-vision-auto',
          ...visionModel,
        };
      }
    }

    const chain = [];
    const seen = new Set();
    const pushUnique = (entry) => {
      if (!entry || !entry.provider || !entry.model) return;
      const key = `${entry.provider}::${entry.model}::${entry.reasoningEffort || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      chain.push(entry);
    };
    pushUnique(primary);
    if (!override && this.store.config.autoFallbackEnabled) {
      for (const fb of (this.store.config.fallbackModels || [])) {
        pushUnique({ source: 'fallback', ...fb });
      }
    }

    // Apply circuit breaker reordering when cooldown is active and not explicitly overridden
    if (!override && chain.length > 1 && (this.store.config.modelCooldownSec || 0) > 0) {
      const { ordered, skippedCooling } = this.circuitBreaker.orderCandidates(chain);
      if (skippedCooling.length > 0) {
        this.logger?.info?.(`[dsh-commander] circuit breaker deprioritized cooling models: ${skippedCooling.map((s) => `${s.modelKey}(${s.remainingSec}s)`).join(', ')}`);
      }
      return ordered;
    }

    return chain;
  }

  getModelHealth() {
    return {
      cooldownSec: this.store.config.modelCooldownSec ?? 240,
      ...this.circuitBreaker.getSnapshot(),
    };
  }

  resetModelHealth(modelKey = '') {
    return this.circuitBreaker.reset(modelKey);
  }

  async modelSupportsImages(selection) {
    if (!selection?.provider || !selection?.model) return true;
    const { llm } = this.getServices();
    if (!llm || typeof llm.resolveModelInfo !== 'function') return true;
    try {
      const info = await llm.resolveModelInfo(selection.provider, selection.model);
      if (Array.isArray(info?.inputModalities)) {
        return info.inputModalities.includes('image');
      }
    } catch {
      // ignore
    }
    return true;
  }

  async listModels() {
    const { modelController } = this.getServices();
    const dshDefault = this.getDshDefaultModel();
    const effective = this.resolveEffectiveModel();
    let catalog = { groups: [], defaultModel: dshDefault, failures: [] };

    if (modelController && typeof modelController.catalog === 'function') {
      try {
        const raw = await modelController.catalog();
        if (raw && typeof raw === 'object') {
          catalog = {
            groups: Array.isArray(raw.groups)
              ? raw.groups.map((g) => ({
                id: String(g.id ?? g.provider ?? ''),
                label: String(g.label ?? g.name ?? g.id ?? ''),
                models: Array.isArray(g.models)
                  ? g.models.map((m) => ({
                    id: String(m.id ?? ''),
                    label: String(m.label ?? m.name ?? m.id ?? ''),
                    supportsImage: Array.isArray(m.inputModalities) ? m.inputModalities.includes('image') : undefined,
                    reasoningEfforts: Array.isArray(m.reasoning?.efforts)
                      ? m.reasoning.efforts.map(String)
                      : Array.isArray(m.reasoning?.supportedEfforts)
                        ? m.reasoning.supportedEfforts.map(String)
                        : [],
                    defaultEffort: m.reasoning?.defaultEffort ? String(m.reasoning.defaultEffort) : '',
                  }))
                  : [],
              }))
              : [],
            defaultModel: raw.defaultModel ?? dshDefault,
            failures: Array.isArray(raw.failures) ? raw.failures : [],
          };
        }
      } catch (err) {
        this.logger?.warn?.(`[dsh-commander] modelController.catalog() failed: ${String(err)}`);
      }
    }

    return {
      dshDefault,
      effective,
      modelHealth: this.getModelHealth(),
      config: {
        modelMode: this.store.config.modelMode,
        provider: this.store.config.provider,
        model: this.store.config.model,
        reasoningEffort: this.store.config.reasoningEffort,
        autoFallbackEnabled: this.store.config.autoFallbackEnabled,
        fallbackModels: this.store.config.fallbackModels,
        favoriteModels: this.store.config.favoriteModels,
        roleModels: this.store.config.roleModels,
        autoVisionSwitch: this.store.config.autoVisionSwitch,
        autoEscalateOnRetry: this.store.config.autoEscalateOnRetry,
        modelCooldownSec: this.store.config.modelCooldownSec,
        modelPricing: this.store.config.modelPricing,
      },
      catalog,
    };
  }

  listWorkspaces() {
    const { workspaceRegistry } = this.getServices();
    if (!workspaceRegistry || typeof workspaceRegistry.list !== 'function') return [];
    try {
      const list = workspaceRegistry.list();
      return (Array.isArray(list) ? list : []).map((w) => ({
        id: String(w.id ?? ''),
        title: String(w.title ?? path.basename(w.path || '') ?? w.id ?? ''),
        path: String(w.path ?? ''),
        sessionCount: Array.isArray(w.sessionIds) ? w.sessionIds.length : 0,
      }));
    } catch (err) {
      this.logger?.warn?.(`[dsh-commander] workspaceRegistry.list() failed: ${String(err)}`);
      return [];
    }
  }

  listPermissionPresets() {
    const { permissionPresets } = this.getServices();
    if (!permissionPresets) return { defaultPreset: '', presets: [] };
    try {
      const cat = typeof permissionPresets.catalog === 'function' ? permissionPresets.catalog() : null;
      const presets = [];
      const src = Array.isArray(cat?.options) ? cat.options : (Array.isArray(cat?.presets) ? cat.presets : null);
      if (src) {
        for (const opt of src) {
          presets.push({
            id: String(opt.name ?? opt.id ?? ''),
            label: String(opt.label ?? opt.name ?? opt.id ?? ''),
            sandbox: opt.sandbox ? String(opt.sandbox) : '',
            approval: opt.approval ? String(opt.approval) : '',
          });
        }
      } else if (permissionPresets.presets && typeof permissionPresets.presets === 'object') {
        for (const [key, spec] of Object.entries(permissionPresets.presets)) {
          presets.push({
            id: key,
            label: key,
            sandbox: spec?.sandbox ? String(spec.sandbox) : '',
            approval: spec?.approval ? String(spec.approval) : '',
          });
        }
      }
      return {
        defaultPreset: String(cat?.defaultPreset ?? permissionPresets.defaultPreset ?? ''),
        presets,
      };
    } catch (err) {
      this.logger?.warn?.(`[dsh-commander] permissionPresets.catalog() failed: ${String(err)}`);
      return { defaultPreset: '', presets: [] };
    }
  }

  resolveBestPermissionPreset(requestedPreset) {
    const { presets, defaultPreset } = this.listPermissionPresets();
    if (presets.length === 0) return requestedPreset || '';
    const ids = presets.map((p) => p.id);
    if (requestedPreset && ids.includes(requestedPreset)) return requestedPreset;
    if (requestedPreset === 'full-access' || requestedPreset === 'full' || requestedPreset === 'danger-full-access') {
      const full = presets.find((p) => p.sandbox === 'danger-full-access' && p.approval === 'never')
        || presets.find((p) => p.sandbox === 'danger-full-access')
        || presets.find((p) => /full|danger|unrestricted|yolo/i.test(p.id));
      if (full) return full.id;
    }
    return defaultPreset || ids[0] || '';
  }

  async resolveWorkspaceArg({ workspaceId, cwd }) {
    const { workspaceRegistry } = this.getServices();
    if (workspaceId) {
      const w = workspaceRegistry?.get?.(workspaceId);
      if (w) return { workspaceId: w.id, cwd: w.path, workspaceTitle: w.title, targetCwdOverride: '', hostWorkspacePath: w.path };
      throw Object.assign(new Error(`Workspace "${workspaceId}" not found`), { statusCode: 404 });
    }

    const policy = this.store.config.unmatchedWorkspacePolicy || 'auto-create';

    if (cwd) {
      const resolvedCwd = path.resolve(cwd);
      const targetNorm = normalizeWinPath(resolvedCwd);
      const all = this.listWorkspaces();
      const matched = all.find((w) => normalizeWinPath(w.path) === targetNorm);
      if (matched) {
        return { workspaceId: matched.id, cwd: matched.path, workspaceTitle: matched.title, targetCwdOverride: '', hostWorkspacePath: matched.path };
      }

      if (policy === 'auto-create' && !isTempPath(resolvedCwd) && fs.existsSync(resolvedCwd) && workspaceRegistry && typeof workspaceRegistry.create === 'function') {
        try {
          const title = path.basename(resolvedCwd) || resolvedCwd;
          const createdWs = await workspaceRegistry.create(resolvedCwd, title);
          if (createdWs?.id) {
            this.logger?.info?.(`[dsh-commander] auto-created workspace "${title}" (${createdWs.id}) for ${resolvedCwd}`);
            return {
              workspaceId: createdWs.id,
              cwd: createdWs.path || resolvedCwd,
              workspaceTitle: createdWs.title || title,
              targetCwdOverride: '',
              hostWorkspacePath: createdWs.path || resolvedCwd,
            };
          }
        } catch (err) {
          this.logger?.warn?.(`[dsh-commander] auto-create workspace failed for ${resolvedCwd}: ${String(err)}`);
        }
      }

      if (policy === 'use-default') {
        const defWs = this.store.config.defaultWorkspaceId
          ? workspaceRegistry?.get?.(this.store.config.defaultWorkspaceId)
          : this.listWorkspaces()[0];
        if (defWs?.id) {
          const mismatch = normalizeWinPath(defWs.path) !== targetNorm;
          return {
            workspaceId: defWs.id,
            cwd: resolvedCwd,
            workspaceTitle: defWs.title || path.basename(defWs.path || ''),
            targetCwdOverride: mismatch ? resolvedCwd : '',
            hostWorkspacePath: defWs.path || '',
            workspaceMismatchWarning: mismatch
              ? `会话归组到默认工作区「${defWs.title}」(${defWs.path})，但目标目录为 ${resolvedCwd}；已注入目录强约束并按目标目录执行检查点与验收。`
              : '',
          };
        }
      }

      return {
        workspaceId: undefined,
        cwd: resolvedCwd,
        workspaceTitle: path.basename(resolvedCwd),
        targetCwdOverride: '',
        hostWorkspacePath: resolvedCwd,
      };
    }

    if (this.store.config.defaultWorkspaceId) {
      const w = workspaceRegistry?.get?.(this.store.config.defaultWorkspaceId);
      if (w) return { workspaceId: w.id, cwd: w.path, workspaceTitle: w.title, targetCwdOverride: '', hostWorkspacePath: w.path };
    }
    const first = this.listWorkspaces()[0];
    if (first) return { workspaceId: first.id, cwd: first.path, workspaceTitle: first.title, targetCwdOverride: '', hostWorkspacePath: first.path };
    return { workspaceId: undefined, cwd: process.cwd(), workspaceTitle: path.basename(process.cwd()), targetCwdOverride: '', hostWorkspacePath: process.cwd() };
  }

  async applyModelToSession(sessionId, selected) {
    if (!selected || !selected.provider || !selected.model) return null;
    const { sessionController, llm } = this.getServices();
    const payload = {
      provider: selected.provider,
      model: selected.model,
      ...(selected.reasoningEffort ? { reasoningEffort: selected.reasoningEffort } : {}),
    };

    try {
      const agent = await sessionController.resolveAgent(sessionId);
      if (agent?.model && typeof agent.model.select === 'function') {
        if (llm && typeof llm.resolveCallConfig === 'function') {
          await llm.resolveCallConfig(payload);
        }
        agent.model.select(payload);
        return payload;
      }
    } catch (err) {
      this.logger?.warn?.(`[dsh-commander] direct agent.model.select failed, falling back to selectModel: ${String(err)}`);
    }

    if (typeof sessionController.selectModel === 'function') {
      await sessionController.selectModel({ sessionId, ...payload });
      return payload;
    }
    return null;
  }

  async switchSessionModel(sessionId, selection) {
    const applied = await this.applyModelToSession(sessionId, selection);
    if (!applied) {
      throw Object.assign(new Error('Failed to apply model selection to session'), { statusCode: 400 });
    }
    const existing = this.store.getTask(sessionId);
    if (existing) {
      this.store.upsertTask({ sessionId, model: applied });
    }
    this.emitSessionEvent(sessionId, {
      type: 'model-switch',
      summary: `已切换模型为 ${applied.provider}/${applied.model}`,
      model: applied,
    });
    return { sessionId, model: applied };
  }

  async applyPermissionToSession(sessionId, requestedPreset) {
    const { permissionPresets, agents, approval } = this.getServices();
    const presetId = this.resolveBestPermissionPreset(requestedPreset);
    if (!presetId) return '';

    try {
      if (permissionPresets && typeof permissionPresets.setPreset === 'function') {
        await permissionPresets.setPreset({ sessionId, preset: presetId });
        return presetId;
      }
      const agent = agents?.get?.(sessionId);
      if (agent && permissionPresets && typeof permissionPresets.apply === 'function') {
        permissionPresets.apply(agent.session, presetId, (session, policy) => {
          if (approval && typeof approval.setPolicy === 'function') {
            approval.setPolicy(agent, policy);
          }
        });
        return presetId;
      }
      if (agent && permissionPresets && typeof permissionPresets.set === 'function') {
        permissionPresets.set(agent.session, presetId);
        return presetId;
      }
    } catch (err) {
      this.logger?.warn?.(`[dsh-commander] failed to set permission preset "${presetId}": ${String(err)}`);
    }
    return '';
  }

  evaluateBudget(sessionId) {
    const cfg = this.store.config;
    if (!cfg.budgetGuardEnabled) return { tripped: false, reason: '' };
    const task = this.store.getTask(sessionId);
    if (!task) return { tripped: false, reason: '' };
    const maxTokens = Number.isFinite(task.effectiveMaxTaskTokens) && task.effectiveMaxTaskTokens >= 0
      ? task.effectiveMaxTaskTokens
      : cfg.maxTaskTokens;
    const maxDurationMin = Number.isFinite(task.effectiveMaxTaskDurationMin) && task.effectiveMaxTaskDurationMin >= 0
      ? task.effectiveMaxTaskDurationMin
      : cfg.maxTaskDurationMin;
    const maxTurns = (Number(cfg.maxTaskTurns) || 0) + (Number(task.extraTurnAllowance) || 0);

    const totalTokens = (Number(task.inputTokens) || 0) + (Number(task.outputTokens) || 0);
    if (maxTokens > 0 && totalTokens > maxTokens) {
      return { tripped: true, reason: `token-budget-exceeded (${totalTokens} > ${maxTokens})` };
    }
    if (cfg.maxTaskTurns > 0 && (Number(task.turns) || 0) > maxTurns) {
      return { tripped: true, reason: `turn-budget-exceeded (${task.turns} > ${maxTurns})` };
    }
    const startedMs = task.startedAt ? Date.parse(task.startedAt) : Date.now();
    const elapsedMin = (Date.now() - startedMs) / 60000;
    if (maxDurationMin > 0 && elapsedMin > maxDurationMin) {
      return { tripped: true, reason: `duration-budget-exceeded (${elapsedMin.toFixed(1)}m > ${maxDurationMin}m)` };
    }
    return { tripped: false, reason: '' };
  }

  async enforceBudgetIfNeeded(sessionId) {
    const check = this.evaluateBudget(sessionId);
    if (!check.tripped) return check;
    const task = this.store.getTask(sessionId);
    if (task?.budgetTripped) return check;
    try {
      await this.cancelSession(sessionId);
    } catch {
      // ignore if already idle
    }
    this.store.upsertTask({
      sessionId,
      status: 'budget-tripped',
      budgetTripped: true,
      budgetTripReason: check.reason,
      lastError: `触发防烧额度熔断：${check.reason}`,
    });
    this.store.recordMetric({ budgetTripped: 1, failed: 1, immediate: true });
    this.emitSessionEvent(sessionId, { type: 'budget-tripped', summary: check.reason });
    this.notify('DSH 指挥中心 · 触发预算熔断', `任务「${task?.title || sessionId}」已自动暂停：${check.reason}`, `budget:${sessionId}`);
    return check;
  }

  async readSessionState(sessionId) {
    const { sessionController, agents } = this.getServices();
    const ac = new AbortController();
    let state = null;
    try {
      state = await sessionController.state({ sessionId }, ac.signal);
    } catch (err) {
      throw Object.assign(new Error(`Failed to read state for session "${sessionId}": ${String(err)}`), { statusCode: 404 });
    }
    const agent = agents?.get?.(sessionId);
    let currentModel = null;
    try {
      const m = agent?.model?.current?.();
      if (m && m.provider && m.model) {
        currentModel = {
          provider: String(m.provider),
          model: String(m.model),
          reasoningEffort: m.reasoningEffort ? String(m.reasoningEffort) : '',
        };
      }
    } catch {
      // ignore
    }

    const task = this.store.getTask(sessionId);
    const now = Date.now();
    const startedMs = task?.startedAt ? Date.parse(task.startedAt) : now;
    const lastActMs = task?.lastActivityAt ? Date.parse(task.lastActivityAt) : startedMs;
    const elapsedSec = Math.max(0, Math.round((now - startedMs) / 1000));
    const lastActivityAgoSec = Math.max(0, Math.round((now - lastActMs) / 1000));
    const running = Boolean(state?.running);
    const isStalled = running && lastActivityAgoSec >= (this.store.config.stallThresholdSec || 180);

    const rawPending = state?.pendingInput;
    const normalizedPending = Array.isArray(rawPending)
      ? (rawPending.length > 0 ? rawPending : null)
      : (rawPending && typeof rawPending === 'object' && Object.keys(rawPending).length > 0 ? rawPending : null);

    return {
      sessionId,
      cursor: state?.cursor ?? -1,
      active: Boolean(state?.active),
      running,
      pendingInput: normalizedPending,
      queueLength: Array.isArray(state?.queue) ? state.queue.length : 0,
      model: currentModel,
      liveProgress: {
        elapsedSec,
        lastActivityAgoSec,
        isStalled,
        stallThresholdSec: this.store.config.stallThresholdSec || 180,
        lastToolName: task?.lastToolName || '',
        toolCallCount: task?.toolCallCount || 0,
        inputTokens: task?.inputTokens || 0,
        outputTokens: task?.outputTokens || 0,
      },
    };
  }

  async inspectTurnErrorAfterSeq(sessionId, afterSeq) {
    const recent = this.recentSessionErrors.get(sessionId);
    const { sessionQuery } = this.getServices();
    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
      const ac = new AbortController();
      try {
        const obs = await sessionQuery.observeSession(sessionId, {
          signal: ac.signal,
          projectionMode: 'none',
        });
        try {
          const events = Array.isArray(obs?.events) ? obs.events : [];
          for (let i = events.length - 1; i >= 0; i -= 1) {
            const ev = events[i];
            if (!ev || ev.seq <= afterSeq) break;
            if (ev.type === 'turn/error' || ev.type === 'agent/error' || ev.type === 'error') {
              return JSON.stringify(ev.data ?? ev.error ?? 'turn/error').slice(0, 600);
            }
          }
        } finally {
          if (typeof obs?.[Symbol.dispose] === 'function') obs[Symbol.dispose]();
          else if (typeof obs?.dispose === 'function') obs.dispose();
        }
      } catch {
        // ignore
      }
    }
    if (recent && Date.now() - recent.time < 30000) {
      return recent.message;
    }
    return '';
  }

  /**
   * Reliably collect assistant output produced after `afterSeq`, combining
   * `sessionController.wait` records with `sessionQuery.observeSession` fallback
   * so an empty/truncated `wait` payload never causes false `empty-reply` nudges.
   */
  async collectAssistantTextAfterSeq(sessionId, afterSeq, rawWaitRes) {
    const records = rawWaitRes?.output?.records ?? rawWaitRes?.messages ?? rawWaitRes?.records ?? [];
    let primaryText = summarizeAssistantRecords(records);

    if (primaryText && !isOnlyToolErrorText(primaryText) && primaryText.includes(TASK_DONE_MARKER)) {
      return { text: primaryText, count: Array.isArray(records) ? records.length : 1 };
    }

    const { sessionQuery } = this.getServices();
    const readObserved = async () => {
      if (!sessionQuery || typeof sessionQuery.observeSession !== 'function') return '';
      const ac = new AbortController();
      try {
        const obs = await sessionQuery.observeSession(sessionId, {
          signal: ac.signal,
          projectionMode: 'none',
        });
        try {
          const events = Array.isArray(obs?.events) ? obs.events : [];
          const parts = [];
          for (const ev of events) {
            if (!ev || typeof ev !== 'object') continue;
            if (Number.isFinite(ev.seq) && ev.seq <= afterSeq) continue;
            if (ev.type === 'assistant/message') {
              const msg = ev.data?.message ?? ev.data;
              const txt = extractTextFromContent(msg?.content ?? msg?.parts ?? msg?.text);
              if (txt) parts.push(txt);
            }
          }
          return parts.join('\n\n').trim();
        } finally {
          if (typeof obs?.[Symbol.dispose] === 'function') obs[Symbol.dispose]();
          else if (typeof obs?.dispose === 'function') obs.dispose();
        }
      } catch {
        return '';
      }
    };

    let observedText = await readObserved();
    if (!observedText && !primaryText && (rawWaitRes?.reason || 'idle') === 'idle') {
      await new Promise((r) => setTimeout(r, 150));
      observedText = await readObserved();
    }

    const task = this.store.getTask(sessionId);
    const liveDoneSeen = Boolean(task?.lastDoneMarkerSeq && task.lastDoneMarkerSeq > afterSeq);

    let bestText = primaryText;
    if (observedText) {
      if (!bestText || isOnlyToolErrorText(bestText) || observedText.includes(TASK_DONE_MARKER) || observedText.length > bestText.length) {
        bestText = observedText;
      }
    }
    if (liveDoneSeen && (!bestText || !bestText.includes(TASK_DONE_MARKER))) {
      bestText = bestText ? `${bestText}\n\n${TASK_DONE_MARKER}` : (task?.lastAssistantText || TASK_DONE_MARKER);
    }

    return {
      text: bestText,
      count: Array.isArray(records) && records.length > 0 ? records.length : (bestText ? 1 : 0),
    };
  }

  async dispatchBatch(params) {
    const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
    if (rawTasks.length === 0) {
      throw Object.assign(new Error('tasks must be a non-empty array'), { statusCode: 400 });
    }
    if (rawTasks.length > 10) {
      throw Object.assign(new Error('Maximum 10 tasks per batch'), { statusCode: 400 });
    }
    const wait = params?.wait !== false;
    const isolateWorktree = Boolean(params?.isolateWorktree);
    const createdWorktrees = [];

    const preparedTasks = rawTasks.map((item, index) => {
      const mergedItem = { ...item, wait: item.wait ?? wait };
      if (isolateWorktree && mergedItem.cwd && isGitWorkingTree(mergedItem.cwd)) {
        try {
          const wt = createIsolatedWorktree(mergedItem.cwd, {
            stateDir: this.store.stateDir,
            label: mergedItem.title || `batch-${index + 1}`,
          });
          this.worktrees.set(wt.id, wt);
          createdWorktrees.push(wt);
          return {
            index,
            item: { ...mergedItem, cwd: wt.taskCwd },
            worktree: wt,
          };
        } catch (err) {
          return {
            index,
            item: mergedItem,
            worktree: null,
            worktreeError: err instanceof Error ? err.message : String(err),
          };
        }
      }
      return { index, item: mergedItem, worktree: null };
    });

    const settled = await Promise.all(
      preparedTasks.map(async ({ index, item, worktree, worktreeError }) => {
        try {
          const res = await this.dispatchTask(item);
          return {
            index,
            ok: true,
            ...(worktree ? { worktree } : {}),
            ...(worktreeError ? { worktreeError } : {}),
            ...res,
          };
        } catch (err) {
          return {
            index,
            ok: false,
            title: item?.title || `task-${index + 1}`,
            ...(worktree ? { worktree } : {}),
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );

    const succeeded = settled.filter((r) => r.ok).length;
    return {
      total: settled.length,
      succeeded,
      failed: settled.length - succeeded,
      isolateWorktree,
      worktrees: createdWorktrees,
      concurrency: this.getConcurrencyStatus(),
      results: settled,
    };
  }

  listWorktrees() {
    const diskList = listIsolatedWorktrees(this.store.stateDir);
    return diskList.map((d) => ({
      ...d,
      ...(this.worktrees.get(d.id) || {}),
    }));
  }

  cleanupWorktree({ id, worktreeRoot, gitRoot, branchName, deleteBranch = false } = {}) {
    let info = id ? this.worktrees.get(id) : null;
    if (!info && worktreeRoot) {
      info = { worktreeRoot, gitRoot, branchName };
    }
    if (!info && id) {
      const found = this.listWorktrees().find((w) => w.id === id);
      if (found) info = found;
    }
    if (!info) {
      throw Object.assign(new Error('Worktree not found; provide id or worktreeRoot'), { statusCode: 404 });
    }
    const res = removeIsolatedWorktree(info, { deleteBranch: Boolean(deleteBranch) });
    if (info.id) this.worktrees.delete(info.id);
    return res;
  }

  async dispatchTask(params, externalSignal = null) {
    if (!this.store.config.enabled) {
      throw Object.assign(new Error('DSH Commander is currently disabled in DSH Desktop settings'), { statusCode: 403 });
    }
    const { sessionController, workspaceRegistry } = this.getServices();
    if (!sessionController) {
      throw Object.assign(new Error('DSH sessionController service is unavailable'), { statusCode: 503 });
    }

    const promptText = typeof params.prompt === 'string' ? params.prompt.trim() : '';
    if (!promptText) {
      throw Object.assign(new Error('prompt must be a non-empty string'), { statusCode: 400 });
    }

    // Resolve cwd up-front (including default workspace fallback) so serial lock ALWAYS protects same folder
    let lockCwdKey = '';
    if (params.cwd) {
      lockCwdKey = normalizeWinPath(params.cwd);
    } else if (params.sessionId) {
      const t = this.store.getTask(params.sessionId);
      if (t?.cwd) lockCwdKey = normalizeWinPath(t.cwd);
    } else if (params.workspaceId) {
      const ws = this.listWorkspaces().find((w) => w.id === params.workspaceId);
      if (ws?.path) lockCwdKey = normalizeWinPath(ws.path);
    } else {
      const defWs = this.store.config.defaultWorkspaceId
        ? workspaceRegistry?.get?.(this.store.config.defaultWorkspaceId)
        : this.listWorkspaces()[0];
      if (defWs?.path) lockCwdKey = normalizeWinPath(defWs.path);
    }

    return await this.withExecutionSlot(lockCwdKey, () => this._dispatchTaskLocked(params, promptText, externalSignal));
  }

  async _dispatchTaskLocked(params, promptText, externalSignal = null) {
    const { sessionController } = this.getServices();
    const parsedImages = loadImagesFromParam(params.images);

    let sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    let workspaceMeta = { workspaceId: undefined, cwd: '', workspaceTitle: '', targetCwdOverride: '', workspaceMismatchWarning: '' };
    let createdNew = false;

    const resolvedTitle = this.store.config.autoTitleEnabled !== false
      ? deriveTaskTitle(params.title, promptText, this.store.config.autoTitlePrefix || '')
      : (typeof params.title === 'string' ? params.title.trim().slice(0, 120) : '');

    if (!sessionId) {
      workspaceMeta = await this.resolveWorkspaceArg({
        workspaceId: params.workspaceId,
        cwd: params.cwd,
      });
      const createReq = workspaceMeta.workspaceId
        ? { workspaceId: workspaceMeta.workspaceId }
        : { cwd: workspaceMeta.cwd };
      const created = await sessionController.create(createReq);
      sessionId = created.sessionId;
      createdNew = true;

      if (resolvedTitle) {
        try {
          await sessionController.rename({ sessionId, title: resolvedTitle });
        } catch (err) {
          this.logger?.warn?.(`[dsh-commander] rename failed: ${String(err)}`);
        }
      }
    } else {
      const existing = this.store.getTask(sessionId);
      if (existing) {
        workspaceMeta = {
          workspaceId: existing.workspaceId || undefined,
          cwd: existing.cwd || '',
          workspaceTitle: existing.workspaceTitle || '',
          targetCwdOverride: '',
          workspaceMismatchWarning: '',
        };
      }
      if (params.title && typeof params.title === 'string' && params.title.trim()) {
        try {
          await sessionController.rename({ sessionId, title: resolvedTitle });
        } catch (err) {
          this.logger?.warn?.(`[dsh-commander] rename existing session failed: ${String(err)}`);
        }
      }
    }

    this.cancelledSessions.delete(sessionId);

    // Resolve project/workspace-level profile
    const profile = this.store.resolveWorkspaceProfile(workspaceMeta.cwd, workspaceMeta.workspaceId || '');

    // Pre-task checkpoint for new tasks + automatic checkpoint GC
    let checkpoint = null;
    if (createdNew && this.store.config.autoCheckpoint && workspaceMeta.cwd) {
      try {
        checkpoint = createCheckpoint(workspaceMeta.cwd, sessionId, this.store.checkpointsDir);
        const keepIds = this.store.tasks
          .filter((t) => ['running', 'input-required', 'queued'].includes(t.status))
          .map((t) => t.sessionId);
        keepIds.push(sessionId);
        gcCheckpoints(this.store.checkpointsDir, {
          maxCount: this.store.config.checkpointMaxCount ?? 20,
          maxTotalMb: this.store.config.checkpointMaxTotalMb ?? 200,
          keepSessionIds: keepIds,
        });
      } catch (err) {
        this.logger?.warn?.(`[dsh-commander] checkpoint creation failed: ${String(err)}`);
      }
    }

    // Apply permission preset (explicit > profile > global default)
    const requestedPreset = params.permissionPreset
      || (createdNew ? (profile?.permissionPreset || this.store.config.permissionPreset) : '');
    let appliedPreset = '';
    if (requestedPreset) {
      appliedPreset = await this.applyPermissionToSession(sessionId, requestedPreset);
    }

    // Resolve verifyCommand & verify settings (explicit > existing > profile > global)
    const existingPre = this.store.getTask(sessionId);
    const verifyCommand = typeof params.verifyCommand === 'string'
      ? params.verifyCommand.trim()
      : (existingPre?.verifyCommand
        || (this.store.config.autoVerifyEnabled ? (profile?.verifyCommand || this.store.config.defaultVerifyCommand) : ''));
    const effectiveVerifyTimeoutSec = profile?.verifyTimeoutSec > 0
      ? profile.verifyTimeoutSec
      : (this.store.config.verifyTimeoutSec || 120);
    const effectiveMaxVerifyRetries = params.maxVerifyRetries !== undefined
      ? Number(params.maxVerifyRetries)
      : (profile && profile.maxVerifyRetries >= 0 ? profile.maxVerifyRetries : (this.store.config.maxVerifyRetries ?? 2));

    // Check if existing session was already budget-tripped before clearing flag
    if (!createdNew && existingPre?.budgetTripped) {
      if (!params.resetBudget) {
        return {
          sessionId,
          createdNew: false,
          status: 'budget-tripped',
          budgetTripped: true,
          budgetTripReason: existingPre.budgetTripReason || 'budget-already-tripped',
          needsImmediateAction: true,
          hint: '该会话此前已触发防烧额度熔断。如需继续追问，请传 resetBudget: true（将追加 3 轮宽限）或开启新会话。',
          model: existingPre.model || null,
        };
      }
    }

    // Auto-escalate to reasoning role model if followup turn >= 2 and configured
    let roleToUse = typeof params.role === 'string' ? params.role.trim().toLowerCase() : '';
    let escalatedModel = false;
    const reasoningModel = profile?.roleModels?.reasoning || this.store.config.roleModels?.reasoning;
    if (
      !createdNew
      && !roleToUse
      && !(params.provider && params.model)
      && this.store.config.autoEscalateOnRetry !== false
      && reasoningModel
      && (existingPre?.turns || 1) >= 2
    ) {
      roleToUse = 'reasoning';
      escalatedModel = true;
    }

    const modelOverride = (params.provider && params.model)
      ? { provider: params.provider, model: params.model, reasoningEffort: params.reasoningEffort || '' }
      : null;
    const candidateChain = await this.resolveModelChainAsync(modelOverride, {
      role: roleToUse,
      hasImages: parsedImages.length > 0,
      profile,
    });

    const workerNote = (createdNew && this.store.config.autoAttachWorkerPrompt && this.store.config.workerDeliveryPrompt)
      ? `${this.store.config.workerDeliveryPrompt}\n\n---\n\n`
      : '';
    const targetDirNote = (createdNew && workspaceMeta.targetCwdOverride)
      ? `【本次目标项目目录：${workspaceMeta.targetCwdOverride}（所有文件读写与终端命令必须严格在该目录下执行，严禁改动工作区其他目录）】\n\n`
      : '';
    const basePromptText = `${workerNote}${targetDirNote}${promptText}`;

    const fallbackHistory = [];
    let appliedModel = null;
    let modelSource = candidateChain[0]?.source || 'dsh-default';
    let imageAttachStatus = parsedImages.length > 0 ? 'attached' : 'none';
    let lastAfterSeq = -1;
    let finalWaitResult = null;
    const shouldWait = Boolean(params.wait);
    const maxAttempts = (shouldWait && candidateChain.length > 1) ? candidateChain.length : 1;

    if (createdNew) {
      const mKey = toModelKey(candidateChain[0]);
      this.store.recordMetric({ dispatches: 1, modelKey: mKey });
    }

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const candidate = candidateChain[attempt] || null;
      const candKey = toModelKey(candidate);
      if (candidate && (createdNew || modelOverride || roleToUse || attempt > 0)) {
        try {
          appliedModel = await this.applyModelToSession(sessionId, candidate);
          modelSource = candidate.source || modelSource;
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.circuitBreaker.recordFailure(candKey, errMsg, this.store.config.modelCooldownSec ?? 240);
          fallbackHistory.push({
            attempt: attempt + 1,
            model: candKey || 'default',
            reason: `model-select-failed: ${errMsg}`,
            at: new Date().toISOString(),
          });
          if (attempt + 1 < maxAttempts) continue;
          this.notify('DSH 指挥中心 · 模型全部失败', `任务「${params.title || sessionId}」主/备模型均不可用：${errMsg.slice(0, 120)}`, `mfail:${sessionId}`);
          throw err;
        }
      }

      const activeSelection = appliedModel || candidate || this.getDshDefaultModel();
      const contentBlocks = [];
      let textForAttempt = basePromptText;
      if (parsedImages.length > 0) {
        const supportsVision = await this.modelSupportsImages(activeSelection);
        if (supportsVision) {
          contentBlocks.push({ type: 'text', text: textForAttempt });
          for (const img of parsedImages) {
            contentBlocks.push({
              type: 'image',
              data: img.data,
              mediaType: img.mediaType,
              name: img.name,
            });
          }
          imageAttachStatus = 'attached';
        } else {
          const pathsNote = parsedImages
            .map((img, i) => `参考图片 ${i + 1}: ${img.sourcePath || img.name}`)
            .join('\n');
          textForAttempt = `${textForAttempt}\n\n[注：当前选定模型不支持直接接收图片附件，图片本地路径如下]\n${pathsNote}`;
          contentBlocks.push({ type: 'text', text: textForAttempt });
          imageAttachStatus = 'model-text-only-fallback';
        }
      } else {
        contentBlocks.push({ type: 'text', text: textForAttempt });
      }

      const stateBefore = await this.readSessionState(sessionId);
      lastAfterSeq = stateBefore.cursor;
      const requestId = attempt === 0 && params.requestId ? params.requestId : `cmd_${randomUUID()}`;
      this.recentSessionErrors.delete(sessionId);

      const existingTask = this.store.getTask(sessionId);
      const nowIso = new Date().toISOString();
      const mergedFallbacks = dedupeFallbackHistory(existingTask?.fallbackHistory || [], fallbackHistory);
      const extraTurnAllowance = (!createdNew && existingPre?.budgetTripped && params.resetBudget)
        ? (existingTask?.extraTurnAllowance || 0) + 3
        : (existingTask?.extraTurnAllowance || 0);

      this.store.upsertTask({
        sessionId,
        title: resolvedTitle || existingTask?.title || promptText.slice(0, 60),
        workspaceId: workspaceMeta.workspaceId ?? existingTask?.workspaceId ?? '',
        workspaceTitle: workspaceMeta.workspaceTitle || existingTask?.workspaceTitle || '',
        cwd: workspaceMeta.cwd || existingTask?.cwd || '',
        appliedProfile: profile ? { id: profile.id, name: profile.name, source: profile.source } : (existingTask?.appliedProfile || null),
        effectiveMaxTaskTokens: profile && profile.maxTaskTokens >= 0 ? profile.maxTaskTokens : undefined,
        effectiveMaxTaskDurationMin: profile && profile.maxTaskDurationMin >= 0 ? profile.maxTaskDurationMin : undefined,
        extraTurnAllowance,
        model: appliedModel || stateBefore.model || candidate,
        modelSource,
        escalatedModel: escalatedModel || Boolean(existingTask?.escalatedModel),
        permissionPreset: appliedPreset || existingTask?.permissionPreset || '',
        verifyCommand,
        verifyTimeoutSec: effectiveVerifyTimeoutSec,
        verifyBounces: 0,
        status: 'running',
        startedAt: createdNew && attempt === 0 ? nowIso : (existingTask?.startedAt || nowIso),
        lastActivityAt: nowIso,
        turns: createdNew && attempt === 0 ? 1 : (attempt === 0 ? (existingTask?.turns || 0) + 1 : (existingTask?.turns || 1)),
        lastAfterSeq,
        lastPrompt: promptText.slice(0, 300),
        imageCount: parsedImages.length,
        checkpoint: checkpoint || existingTask?.checkpoint || null,
        fallbackHistory: mergedFallbacks,
        budgetTripped: false,
        budgetTripReason: '',
        doneMarkerSeen: false,
        lastDoneMarkerSeq: 0,
        lastError: '',
      });

      this.emitSessionEvent(sessionId, {
        type: 'dispatch',
        summary: `${createdNew ? '新派单' : '追加指令'} (${toModelKey(activeSelection) || 'default'})`,
        model: activeSelection,
        attempt: attempt + 1,
      });

      // Check turn budget before sending
      const budgetPre = await this.enforceBudgetIfNeeded(sessionId);
      if (budgetPre.tripped) {
        return {
          sessionId,
          createdNew,
          status: 'budget-tripped',
          budgetTripped: true,
          budgetTripReason: budgetPre.reason,
          needsImmediateAction: true,
          model: appliedModel || candidate,
        };
      }

      try {
        await this.sendPromptContentToSession(sessionId, contentBlocks, requestId, params.mode || 'queue');
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.circuitBreaker.recordFailure(candKey, errMsg, this.store.config.modelCooldownSec ?? 240);
        if (attempt + 1 < maxAttempts && RECOVERABLE_ERROR_RE.test(errMsg)) {
          fallbackHistory.push({
            attempt: attempt + 1,
            model: candKey || 'default',
            reason: errMsg.slice(0, 300),
            at: new Date().toISOString(),
          });
          this.emitSessionEvent(sessionId, {
            type: 'fallback',
            summary: `模型 ${candKey} 失败，切备用 #${attempt + 1}：${errMsg.slice(0, 120)}`,
          });
          this.logger?.warn?.(`[dsh-commander] prompt error on attempt ${attempt + 1}, switching to fallback model: ${errMsg}`);
          continue;
        }
        throw err;
      }

      if (!shouldWait) {
        return {
          sessionId,
          title: resolvedTitle,
          createdNew,
          accepted: true,
          afterSeq: lastAfterSeq,
          model: appliedModel || stateBefore.model || candidate,
          modelSource,
          appliedProfile: profile ? { id: profile.id, name: profile.name, source: profile.source } : null,
          permissionPreset: appliedPreset || existingTask?.permissionPreset || '',
          workspace: workspaceMeta,
          checkpoint: checkpoint || existingTask?.checkpoint || null,
          imageAttachStatus,
          imagesAttached: imageAttachStatus === 'attached' ? parsedImages.length : 0,
          verifyCommand,
          fallbackHistory,
          status: 'running',
        };
      }

      const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 180000, 1000), 300000);
      this.activeWaitSessions.add(sessionId);
      try {
        finalWaitResult = await this.waitForSession(sessionId, {
          afterSeq: lastAfterSeq,
          timeoutMs,
          maxMessages: Number(params.maxMessages) || 50,
          autoContinue: params.autoContinue,
          verifyCommand,
          verifyTimeoutSec: effectiveVerifyTimeoutSec,
          maxVerifyRetries: effectiveMaxVerifyRetries,
          profile,
          signal: externalSignal,
        });
      } finally {
        this.activeWaitSessions.delete(sessionId);
      }

      const noUsableReply = !finalWaitResult.assistantText || isOnlyToolErrorText(finalWaitResult.assistantText);
      if (attempt + 1 < maxAttempts && finalWaitResult.status === 'idle' && noUsableReply && !finalWaitResult.budgetTripped) {
        const turnErr = await this.inspectTurnErrorAfterSeq(sessionId, lastAfterSeq);
        if (turnErr && RECOVERABLE_ERROR_RE.test(turnErr)) {
          this.circuitBreaker.recordFailure(candKey, turnErr, this.store.config.modelCooldownSec ?? 240);
          fallbackHistory.push({
            attempt: attempt + 1,
            model: candKey || 'default',
            reason: turnErr.slice(0, 300),
            at: new Date().toISOString(),
          });
          this.emitSessionEvent(sessionId, {
            type: 'fallback',
            summary: `模型 ${candKey} 轮次报错，自动切换备用 #${attempt + 1}`,
          });
          this.logger?.warn?.(`[dsh-commander] recoverable turn error (${turnErr.slice(0, 120)}), auto-switching to fallback #${attempt + 1}`);
          continue;
        }
      }

      if (finalWaitResult.status === 'idle' && !noUsableReply) {
        this.circuitBreaker.recordSuccess(candKey);
      }
      break;
    }

    const updatedTask = this.store.getTask(sessionId);
    return {
      sessionId,
      title: updatedTask?.title || resolvedTitle,
      createdNew,
      afterSeq: lastAfterSeq,
      model: updatedTask?.model || appliedModel,
      modelSource,
      appliedProfile: updatedTask?.appliedProfile || (profile ? { id: profile.id, name: profile.name, source: profile.source } : null),
      escalatedModel: Boolean(updatedTask?.escalatedModel),
      permissionPreset: updatedTask?.permissionPreset || appliedPreset,
      workspace: workspaceMeta,
      checkpoint: updatedTask?.checkpoint || checkpoint,
      imageAttachStatus,
      imagesAttached: imageAttachStatus === 'attached' ? parsedImages.length : 0,
      fallbackHistory: dedupeFallbackHistory([], fallbackHistory),
      ...(finalWaitResult || {}),
    };
  }

  async sendPromptContentToSession(sessionId, contentBlocks, requestId, mode = 'queue') {
    const { sessionController } = this.getServices();
    const ac = new AbortController();
    const req = {
      sessionId,
      requestId,
      mode,
      content: contentBlocks,
    };
    try {
      if (typeof sessionController.prompt === 'function') {
        return await sessionController.prompt(req, ac.signal);
      }
    } catch (err) {
      if (sessionController.commands && typeof sessionController.commands.prompt === 'function') {
        this.logger?.warn?.(`[dsh-commander] sessionController.prompt fallback: ${String(err)}`);
        return await sessionController.commands.prompt(req, { kind: 'user', rpcId: requestId });
      }
      throw err;
    }
    if (sessionController.commands && typeof sessionController.commands.prompt === 'function') {
      return await sessionController.commands.prompt(req, { kind: 'user', rpcId: requestId });
    }
    throw Object.assign(new Error('No prompt dispatch method found on sessionController'), { statusCode: 500 });
  }

  /**
   * Remote approval / input-required response loop.
   * Allows external commander AI or panel UI to approve/deny pending tool requests
   * or reply to interactive questions without switching back to DSH Desktop.
   */
  async respondInput(sessionId, { decision = '', reply = '', requestId = '', wait = false, timeoutMs = 120000 } = {}) {
    const { sessionController, approval, agents } = this.getServices();
    const state = await this.readSessionState(sessionId);
    const pending = state.pendingInput;
    const normDecision = typeof decision === 'string' ? decision.trim().toLowerCase() : '';
    const cleanReply = typeof reply === 'string' ? reply.trim() : '';

    if (!normDecision && !cleanReply) {
      throw Object.assign(new Error('Must provide either decision ("approve"/"deny") or reply text'), { statusCode: 400 });
    }

    const isApprove = ['approve', 'allow', 'yes', 'accept', 'once', 'always'].includes(normDecision);
    const isDeny = ['deny', 'reject', 'no', 'cancel'].includes(normDecision);
    const targetReqId = requestId || pending?.requestId || pending?.id || pending?.approvalId || '';
    let handledVia = '';

    // 1. Try native approval service / sessionController approval handlers first
    if (isApprove || isDeny) {
      const approved = isApprove;
      const agent = agents?.get?.(sessionId);
      const decisionVal = normDecision === 'always' ? 'always' : (approved ? 'approve' : 'deny');

      if (approval) {
        if (typeof approval.respond === 'function') {
          await approval.respond({ sessionId, requestId: targetReqId, decision: decisionVal, approved, reason: cleanReply });
          handledVia = 'approval.respond';
        } else if (typeof approval.resolve === 'function') {
          await approval.resolve(targetReqId || sessionId, approved, cleanReply);
          handledVia = 'approval.resolve';
        } else if (typeof approval.decide === 'function') {
          await approval.decide({ sessionId, agent, requestId: targetReqId, decision: decisionVal, approved });
          handledVia = 'approval.decide';
        } else if (approved && typeof approval.approve === 'function') {
          await approval.approve(targetReqId || sessionId);
          handledVia = 'approval.approve';
        } else if (!approved && typeof approval.deny === 'function') {
          await approval.deny(targetReqId || sessionId, cleanReply);
          handledVia = 'approval.deny';
        }
      }

      if (!handledVia && sessionController) {
        if (typeof sessionController.respondInput === 'function') {
          await sessionController.respondInput({ sessionId, requestId: targetReqId, decision: decisionVal, approved, text: cleanReply });
          handledVia = 'sessionController.respondInput';
        } else if (typeof sessionController.approve === 'function') {
          await sessionController.approve({ sessionId, requestId: targetReqId, approved, decision: decisionVal });
          handledVia = 'sessionController.approve';
        }
      }
    }

    // 2. If text reply or no dedicated approval API handled it, send input via sessionController / prompt
    if (!handledVia) {
      if (sessionController && typeof sessionController.respondInput === 'function') {
        await sessionController.respondInput({
          sessionId,
          requestId: targetReqId,
          text: cleanReply || (isApprove ? '同意，请继续执行。' : '拒绝此操作，请换一种安全方式继续。'),
          decision: normDecision || 'reply',
        });
        handledVia = 'sessionController.respondInput';
      } else {
        const textToSend = cleanReply
          || (isApprove ? '【指挥中心远程审批：已批准】请继续执行任务。' : '【指挥中心远程审批：已拒绝该操作】请取消该高危操作并改用安全方案继续完成任务。');
        await this.sendPromptContentToSession(sessionId, [{ type: 'text', text: textToSend }], `resp_${randomUUID()}`, 'queue');
        handledVia = 'sessionController.prompt';
      }
    }

    this.cancelledSessions.delete(sessionId);
    const existing = this.store.getTask(sessionId);
    if (existing) {
      this.store.upsertTask({
        sessionId,
        status: 'running',
        stoppedEarly: false,
        stopReason: '',
        pendingInput: null,
        lastAfterSeq: state.cursor,
        lastActivityAt: new Date().toISOString(),
      });
    }

    this.emitSessionEvent(sessionId, {
      type: 'approval-response',
      decision: normDecision || 'reply',
      handledVia,
      summary: `远程批复：${normDecision || 'reply'}${cleanReply ? ` (${cleanReply.slice(0, 80)})` : ''}`,
    });

    let waitResult = null;
    if (wait) {
      waitResult = await this.waitForSession(sessionId, {
        afterSeq: state.cursor,
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 120000, 1000), 300000),
      });
    }

    return {
      ok: true,
      sessionId,
      decision: normDecision || 'reply',
      reply: cleanReply,
      handledVia,
      ...(waitResult ? { waitResult } : {}),
    };
  }

  async waitForSession(sessionId, options = {}) {
    const { sessionController } = this.getServices();
    if (!sessionController || typeof sessionController.wait !== 'function') {
      throw Object.assign(new Error('DSH sessionController.wait is unavailable'), { statusCode: 503 });
    }
    const existing = this.store.getTask(sessionId);
    let currentAfterSeq = Number.isSafeInteger(options.afterSeq)
      ? options.afterSeq
      : (Number.isSafeInteger(existing?.lastAfterSeq) ? existing.lastAfterSeq : -1);
    const totalBudgetMs = Math.min(Math.max(Number(options.timeoutMs) || 180000, 1000), 300000);
    const deadlineAt = Date.now() + totalBudgetMs;
    const maxMessages = Math.min(Math.max(Number(options.maxMessages) || 50, 1), 200);
    const allowAutoContinue = options.autoContinue !== false && this.store.config.autoContinueEnabled !== false;
    const maxContinues = Number.isFinite(this.store.config.maxAutoContinues) ? this.store.config.maxAutoContinues : 5;
    const verifyCommand = typeof options.verifyCommand === 'string'
      ? options.verifyCommand.trim()
      : (existing?.verifyCommand || '');
    const verifyTimeoutSec = Number(options.verifyTimeoutSec) || existing?.verifyTimeoutSec || this.store.config.verifyTimeoutSec || 120;
    const maxVerifyRetries = Number.isFinite(Number(options.maxVerifyRetries))
      ? Math.max(0, Math.min(5, Number(options.maxVerifyRetries)))
      : (this.store.config.maxVerifyRetries ?? 2);
    const externalSignal = options.signal || null;

    let reason = 'idle';
    let state = null;
    let records = [];
    let assistantText = '';
    let status = 'idle';
    let truncated = false;
    let autoContinueCount = existing?.autoContinueCount || 0;
    let stoppedEarly = false;
    let stopReason = 'settled';
    let verifyResult = null;
    let verifyAttempt = existing?.verifyBounces || 0;
    let budgetTripped = false;
    let budgetTripReason = '';

    this.activeWaitSessions.add(sessionId);
    try {
      for (;;) {
        if (externalSignal?.aborted) {
          return {
            sessionId,
            reason: 'client-aborted',
            status: 'running',
            cursor: currentAfterSeq,
            aborted: true,
          };
        }

        const remainingMs = Math.max(1000, deadlineAt - Date.now());
        const ac = new AbortController();
        const onExtAbort = () => ac.abort();
        if (externalSignal) externalSignal.addEventListener('abort', onExtAbort, { once: true });

        let res;
        try {
          res = await sessionController.wait({
            sessionId,
            afterSeq: currentAfterSeq,
            timeoutMs: remainingMs,
            maxMessages,
          }, ac.signal);
        } catch (err) {
          if (externalSignal?.aborted) {
            return { sessionId, reason: 'client-aborted', status: 'running', cursor: currentAfterSeq, aborted: true };
          }
          const msg = String(err);
          if (msg.includes('wait-timeout')) {
            const st = await this.readSessionState(sessionId).catch(() => null);
            return {
              sessionId,
              reason: 'timeout',
              status: st?.running ? 'running' : 'idle',
              cursor: st?.cursor ?? currentAfterSeq,
              pendingInput: st?.pendingInput ?? null,
              liveProgress: st?.liveProgress ?? null,
              autoContinueCount,
              stoppedEarly: false,
              budgetTripped: false,
              verifyResult,
              needsImmediateAction: false,
              assistantText: '',
              messageCount: 0,
            };
          }
          throw err;
        } finally {
          if (externalSignal) externalSignal.removeEventListener('abort', onExtAbort);
        }

        reason = res?.reason || 'idle';
        state = res?.state || (await this.readSessionState(sessionId).catch(() => null));
        records = res?.output?.records ?? res?.messages ?? res?.records ?? [];
        const collected = await this.collectAssistantTextAfterSeq(sessionId, currentAfterSeq, res);
        assistantText = collected.text;
        truncated = Boolean(res?.output?.truncated);
        status = reason === 'input-required'
          ? 'input-required'
          : (state?.running ? 'running' : 'idle');

        // Budget guard check
        const budget = await this.enforceBudgetIfNeeded(sessionId);
        if (budget.tripped) {
          budgetTripped = true;
          budgetTripReason = budget.reason;
          status = 'budget-tripped';
          break;
        }

        if (status === 'input-required') {
          stoppedEarly = true;
          stopReason = 'input-required';
          this.emitSessionEvent(sessionId, {
            type: 'input-required',
            pendingInput: state?.pendingInput || null,
            summary: '任务暂停，等待审批或输入',
          });
          this.notify('DSH 指挥中心 · 需要确认', `任务「${existing?.title || sessionId}」暂停等待审批或输入，可在面板或通过 dsh_respond_input 远程批复。`, `input:${sessionId}`);
          break;
        }

        if (status !== 'idle' || this.cancelledSessions.has(sessionId)) {
          break;
        }

        const check = detectPrematureStop(assistantText, state?.pendingInput);
        stopReason = check.reason;

        // Don't auto-continue if turn actually failed with recoverable provider error (let fallback handle)
        const noUsableReply = !assistantText || isOnlyToolErrorText(assistantText);
        const turnErr = noUsableReply ? await this.inspectTurnErrorAfterSeq(sessionId, currentAfterSeq) : '';
        if (turnErr && RECOVERABLE_ERROR_RE.test(turnErr)) {
          break;
        }

        if (check.premature) {
          if (allowAutoContinue && autoContinueCount < maxContinues && (deadlineAt - Date.now()) > 10000) {
            autoContinueCount += 1;
            this.store.recordMetric({ autoContinues: 1 });
            this.emitSessionEvent(sessionId, {
              type: 'auto-continue',
              summary: `防偷停自动续推 #${autoContinueCount}/${maxContinues} (${check.reason})`,
            });
            this.logger?.info?.(`[dsh-commander] premature stop (${check.reason}) on ${sessionId}; auto-continuing #${autoContinueCount}/${maxContinues}`);
            currentAfterSeq = state?.cursor ?? currentAfterSeq;
            this.store.upsertTask({
              sessionId,
              status: 'running',
              autoContinueCount,
              lastAutoContinueAt: new Date().toISOString(),
              stoppedEarly: false,
              lastAfterSeq: currentAfterSeq,
            });
            await this.sendPromptContentToSession(
              sessionId,
              [{ type: 'text', text: AUTO_CONTINUE_NUDGE }],
              `nudge_${randomUUID()}`,
              'queue',
            );
            continue;
          }
          stoppedEarly = true;
          break;
        }

        if (check.doneMarker) {
          this.store.upsertTask({ sessionId, doneMarkerSeen: true, stoppedEarly: false });
          stoppedEarly = false;
        }

        // Auto-Verify Gate
        const curTask = this.store.getTask(sessionId);
        if (verifyCommand && curTask?.cwd && this.store.config.autoVerifyEnabled !== false) {
          this.emitSessionEvent(sessionId, {
            type: 'verify-start',
            command: verifyCommand,
            summary: `开始自动验收：${verifyCommand}`,
          });
          const vRes = await runVerifyCommand(verifyCommand, curTask.cwd, verifyTimeoutSec);
          verifyAttempt += 1;
          verifyResult = { ...vRes, attempts: verifyAttempt };
          this.store.upsertTask({ sessionId, verifyResult, verifyBounces: verifyAttempt });
          this.emitSessionEvent(sessionId, {
            type: 'verify-end',
            passed: vRes.passed,
            exitCode: vRes.exitCode,
            durationMs: vRes.durationMs,
            summary: vRes.passed
              ? `自动验收通过 (${(vRes.durationMs / 1000).toFixed(1)}s)`
              : `自动验收失败 (exit ${vRes.exitCode})`,
          });

          if (vRes.passed) {
            this.store.recordMetric({ verifyPassed: 1 });
            break;
          }
          this.store.recordMetric({ verifyFailed: 1 });

          if (verifyAttempt <= maxVerifyRetries && (deadlineAt - Date.now()) > 15000) {
            const reasoningTarget = options.profile?.roleModels?.reasoning || this.store.config.roleModels?.reasoning;
            if (this.store.config.autoEscalateOnRetry !== false && reasoningTarget) {
              try {
                const esc = await this.applyModelToSession(sessionId, reasoningTarget);
                if (esc) {
                  this.store.upsertTask({ sessionId, model: esc, escalatedModel: true });
                }
              } catch {
                // ignore escalation failure
              }
            }
            this.logger?.info?.(`[dsh-commander] verify gate failed (attempt ${verifyAttempt}/${maxVerifyRetries}) on ${sessionId}; bouncing error log back to DSH`);
            currentAfterSeq = state?.cursor ?? currentAfterSeq;
            this.store.upsertTask({
              sessionId,
              status: 'running',
              lastAfterSeq: currentAfterSeq,
              turns: (this.store.getTask(sessionId)?.turns || 1) + 1,
            });
            const bouncePrompt = buildVerifyFailureFollowup(vRes, verifyAttempt, maxVerifyRetries);
            await this.sendPromptContentToSession(
              sessionId,
              [{ type: 'text', text: bouncePrompt }],
              `verify_${randomUUID()}`,
              'queue',
            );
            continue;
          }
          stopReason = 'verify-failed';
          this.notify('DSH 指挥中心 · 自动验收未通过', `任务「${curTask.title || sessionId}」验收命令失败（退出码 ${vRes.exitCode}），已交由指挥 AI 介入。`, `verify:${sessionId}`);
          break;
        }

        break;
      }
    } finally {
      this.activeWaitSessions.delete(sessionId);
    }

    let changes = null;
    const latestTask = this.store.getTask(sessionId);
    if ((status === 'idle' || status === 'budget-tripped') && latestTask?.cwd) {
      try {
        changes = computeChanges(latestTask.cwd, sessionId, this.store.checkpointsDir);
      } catch {
        changes = null;
      }
    }

    const fullState = await this.readSessionState(sessionId).catch(() => null);
    if (latestTask) {
      const mKey = toModelKey(latestTask.model);
      if (status === 'idle' && !stoppedEarly && (!verifyResult || verifyResult.passed)) {
        this.store.recordMetric({
          succeeded: 1,
          durationSec: fullState?.liveProgress?.elapsedSec || 0,
          modelKey: mKey,
          immediate: true,
        });
        this.notify(
          'DSH 指挥中心 · 任务已完成',
          `「${latestTask.title || sessionId}」已完工${changes?.totalChanged ? `（改动 ${changes.totalChanged} 个文件）` : ''}，等待验收。`,
          `done:${sessionId}`,
        );
      }

      this.store.upsertTask({
        sessionId,
        status,
        pendingInput: status === 'input-required' ? (state?.pendingInput || { pending: true }) : null,
        autoContinueCount,
        stoppedEarly,
        stopReason,
        budgetTripped,
        budgetTripReason,
        verifyResult: verifyResult || latestTask.verifyResult,
        lastActivityAt: new Date().toISOString(),
        lastSummary: assistantText ? assistantText.slice(0, 500) : latestTask.lastSummary,
        changesSummary: changes?.available
          ? {
            kind: changes.kind,
            canRollback: changes.canRollback,
            backupComplete: changes.backupComplete !== false,
            totalChanged: changes.totalChanged,
            addedCount: changes.added.length,
            modifiedCount: changes.modified.length,
            deletedCount: changes.deleted.length,
            files: [...changes.added.map((f) => `+ ${f}`), ...changes.modified.map((f) => `~ ${f}`), ...changes.deleted.map((f) => `- ${f}`)].slice(0, 20),
          }
          : latestTask.changesSummary,
      });
    }

    return {
      sessionId,
      reason,
      status,
      cursor: state?.cursor ?? currentAfterSeq,
      pendingInput: state?.pendingInput ?? null,
      liveProgress: fullState?.liveProgress ?? null,
      autoContinueCount,
      stoppedEarly,
      stopReason,
      budgetTripped,
      budgetTripReason,
      verifyResult,
      needsImmediateAction: stoppedEarly || status === 'input-required' || budgetTripped || (verifyResult && !verifyResult.passed),
      assistantText,
      messageCount: Array.isArray(records) ? records.length : 0,
      truncated,
      changes,
    };
  }

  async verifyTask(sessionId, customVerifyCommand = '') {
    const task = this.store.getTask(sessionId);
    const cmd = (typeof customVerifyCommand === 'string' && customVerifyCommand.trim())
      ? customVerifyCommand.trim()
      : (task?.verifyCommand || this.store.config.defaultVerifyCommand || '');
    if (!cmd) {
      throw Object.assign(new Error('No verifyCommand provided or configured for this session'), { statusCode: 400 });
    }
    const cwd = task?.cwd;
    if (!cwd) {
      throw Object.assign(new Error(`No working directory recorded for session "${sessionId}"`), { statusCode: 404 });
    }
    const timeoutSec = task?.verifyTimeoutSec || this.store.config.verifyTimeoutSec || 120;
    const vRes = await runVerifyCommand(cmd, cwd, timeoutSec);
    this.store.recordMetric({ verifyPassed: vRes.passed ? 1 : 0, verifyFailed: vRes.passed ? 0 : 1, immediate: true });
    if (task) {
      this.store.upsertTask({ sessionId, verifyCommand: cmd, verifyResult: { ...vRes, attempts: (task.verifyResult?.attempts || 0) + 1 } });
    }
    return { sessionId, ...vRes };
  }

  getTaskChanges(sessionId) {
    const existing = this.store.getTask(sessionId);
    const changes = computeChanges(existing?.cwd || '', sessionId, this.store.checkpointsDir);
    if (existing && changes.available) {
      this.store.patchTaskInPlace(sessionId, {
        changesSummary: {
          kind: changes.kind,
          canRollback: changes.canRollback,
          backupComplete: changes.backupComplete !== false,
          totalChanged: changes.totalChanged,
          addedCount: changes.added.length,
          modifiedCount: changes.modified.length,
          deletedCount: changes.deleted.length,
          files: [...changes.added.map((f) => `+ ${f}`), ...changes.modified.map((f) => `~ ${f}`), ...changes.deleted.map((f) => `- ${f}`)].slice(0, 20),
        },
      });
    }
    return { sessionId, ...changes };
  }

  getTaskDiff(sessionId, options = {}) {
    const existing = this.store.getTask(sessionId);
    const diffRes = computeUnifiedDiff(existing?.cwd || '', sessionId, this.store.checkpointsDir, options);
    return { sessionId, ...diffRes };
  }

  rollbackTask(sessionId, options = {}) {
    const result = rollbackCheckpoint(sessionId, this.store.checkpointsDir, options);
    this.store.recordMetric({ rolledBack: 1, immediate: true });
    const existing = this.store.getTask(sessionId);
    if (existing) {
      if (result.selective) {
        // Recompute remaining changes after selective file rollback
        const after = computeChanges(existing.cwd || '', sessionId, this.store.checkpointsDir);
        this.store.upsertTask({
          sessionId,
          changesSummary: after.available
            ? {
              kind: after.kind,
              canRollback: after.canRollback,
              backupComplete: after.backupComplete !== false,
              totalChanged: after.totalChanged,
              addedCount: after.added.length,
              modifiedCount: after.modified.length,
              deletedCount: after.deleted.length,
              files: [...after.added.map((f) => `+ ${f}`), ...after.modified.map((f) => `~ ${f}`), ...after.deleted.map((f) => `- ${f}`)].slice(0, 20),
            }
            : existing.changesSummary,
        });
      } else {
        this.store.upsertTask({
          sessionId,
          status: 'rolled-back',
          changesSummary: {
            kind: result.kind,
            canRollback: true,
            backupComplete: result.backupComplete !== false,
            totalChanged: 0,
            addedCount: 0,
            modifiedCount: 0,
            deletedCount: 0,
            files: [],
          },
        });
      }
    }
    this.emitSessionEvent(sessionId, {
      type: 'rollback',
      selective: Boolean(result.selective),
      summary: result.selective
        ? `已按文件回滚 ${result.filesAffected?.length || 0} 个文件`
        : '已全量回滚至派单前检查点',
    });
    return { sessionId, ...result };
  }

  getCheckpointsStatus() {
    const usage = getCheckpointsDiskUsage(this.store.checkpointsDir);
    return {
      maxCount: this.store.config.checkpointMaxCount ?? 20,
      maxTotalMb: this.store.config.checkpointMaxTotalMb ?? 200,
      ...usage,
    };
  }

  runCheckpointsGc({ maxCount, maxTotalMb, forceAll = false } = {}) {
    const keepIds = this.store.tasks
      .filter((t) => ['running', 'input-required', 'queued'].includes(t.status))
      .map((t) => t.sessionId);
    const res = gcCheckpoints(this.store.checkpointsDir, {
      maxCount: forceAll ? 0 : (maxCount ?? this.store.config.checkpointMaxCount ?? 20),
      maxTotalMb: forceAll ? 1 : (maxTotalMb ?? this.store.config.checkpointMaxTotalMb ?? 200),
      keepSessionIds: keepIds,
    });
    return res;
  }

  async getSessionMessages(sessionId, limit = 30) {
    const { sessionQuery, sessionController } = this.getServices();
    const state = await this.readSessionState(sessionId);
    const maxItems = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const items = [];

    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
      const ac = new AbortController();
      const obs = await sessionQuery.observeSession(sessionId, {
        signal: ac.signal,
        projectionMode: 'none',
      });
      try {
        const events = Array.isArray(obs?.events) ? obs.events : [];
        for (const ev of events) {
          if (!ev || typeof ev !== 'object') continue;
          if (ev.type === 'user/message' || ev.type === 'assistant/message') {
            const msg = ev.data?.message ?? ev.data;
            const text = extractTextFromContent(msg?.content ?? msg?.text);
            if (!text) continue;
            items.push({
              seq: ev.seq,
              role: ev.type === 'user/message' ? 'user' : 'assistant',
              time: ev.time,
              text: text.length > 4000 ? `${text.slice(0, 4000)}\n... [truncated]` : text,
            });
          } else if (ev.type === 'turn/error' || ev.type === 'agent/error') {
            items.push({
              seq: ev.seq,
              role: 'error',
              time: ev.time,
              text: JSON.stringify(ev.data ?? {}).slice(0, 1000),
            });
          }
        }
      } finally {
        if (typeof obs?.[Symbol.dispose] === 'function') obs[Symbol.dispose]();
        else if (typeof obs?.dispose === 'function') obs.dispose();
      }
    } else if (sessionController?.historyController?.assistantOutput) {
      const ac = new AbortController();
      const out = await sessionController.historyController.assistantOutput(sessionId, -1, state.cursor, maxItems, ac.signal);
      const summary = summarizeAssistantRecords(out?.records || []);
      if (summary) items.push({ seq: state.cursor, role: 'assistant', text: summary });
    }

    return {
      state,
      totalMessages: items.length,
      messages: items.slice(-maxItems),
    };
  }

  async nudgeSession(sessionId, customPrompt = '') {
    const existing = this.store.getTask(sessionId);
    if (existing?.budgetTripped) {
      throw Object.assign(new Error(`Session "${sessionId}" is budget-tripped (${existing.budgetTripReason}); cannot nudge without resetBudget`), { statusCode: 400 });
    }
    const budgetCheck = await this.enforceBudgetIfNeeded(sessionId);
    if (budgetCheck.tripped) {
      throw Object.assign(new Error(`Budget tripped before nudge: ${budgetCheck.reason}`), { statusCode: 400 });
    }

    this.cancelledSessions.delete(sessionId);
    const text = (typeof customPrompt === 'string' && customPrompt.trim())
      ? customPrompt.trim()
      : AUTO_CONTINUE_NUDGE;
    const stateBefore = await this.readSessionState(sessionId);
    const nextCount = (existing?.autoContinueCount || 0) + 1;
    this.store.recordMetric({ autoContinues: 1 });
    await this.sendPromptContentToSession(sessionId, [{ type: 'text', text }], `nudge_${randomUUID()}`, 'queue');
    if (existing) {
      this.store.upsertTask({
        sessionId,
        status: 'running',
        autoContinueCount: nextCount,
        lastAutoContinueAt: new Date().toISOString(),
        stoppedEarly: false,
        doneMarkerSeen: false,
        lastDoneMarkerSeq: 0,
        lastAfterSeq: stateBefore.cursor,
        turns: (existing.turns || 0) + 1,
      });
    }
    this.emitSessionEvent(sessionId, { type: 'nudge', summary: `已发送续推指令 #${nextCount}` });
    return { sessionId, nudged: true, autoContinueCount: nextCount, afterSeq: stateBefore.cursor };
  }

  async checkAndAutoContinueBackground(sessionId) {
    if (!this.store.config.autoContinueEnabled) return false;
    if (this.activeWaitSessions.has(sessionId) || this.cancelledSessions.has(sessionId)) return false;
    const task = this.store.getTask(sessionId);
    if (!task || task.doneMarkerSeen || task.budgetTripped || task.status === 'cancelled' || task.status === 'rolled-back') return false;
    const maxContinues = Number.isFinite(this.store.config.maxAutoContinues) ? this.store.config.maxAutoContinues : 5;
    if ((task.autoContinueCount || 0) >= maxContinues) return false;

    try {
      const st = await this.readSessionState(sessionId);
      if (st.running) return false;
      const turnStartSeq = task.lastAfterSeq ?? -1;

      if (task.lastDoneMarkerSeq && task.lastDoneMarkerSeq > turnStartSeq) {
        this.store.upsertTask({ sessionId, doneMarkerSeen: true, stoppedEarly: false });
        return false;
      }

      // Skip background auto-continue if the turn failed with a recoverable upstream error (429/5xx)
      const turnErr = await this.inspectTurnErrorAfterSeq(sessionId, turnStartSeq);
      if (turnErr && RECOVERABLE_ERROR_RE.test(turnErr)) {
        this.circuitBreaker.recordFailure(toModelKey(task.model), turnErr, this.store.config.modelCooldownSec ?? 240);
        this.logger?.info?.(`[dsh-commander] skipping background auto-continue on ${sessionId} due to recoverable error: ${turnErr.slice(0, 100)}`);
        return false;
      }

      const hist = await this.getSessionMessages(sessionId, 12);
      const allMsgs = hist.messages || [];
      const turnMsgs = allMsgs.filter((m) => !Number.isFinite(m.seq) || m.seq > turnStartSeq);
      const newest = turnMsgs[turnMsgs.length - 1];
      if (newest && newest.role === 'error') {
        return false;
      }
      const assistantMsgs = turnMsgs.filter((m) => m.role === 'assistant');
      const hasDoneMarkerInTurn = assistantMsgs.some((m) => String(m.text || '').includes(TASK_DONE_MARKER));
      if (hasDoneMarkerInTurn) {
        this.store.upsertTask({ sessionId, doneMarkerSeen: true, stoppedEarly: false });
        return false;
      }
      const lastMsg = assistantMsgs[assistantMsgs.length - 1];
      const check = detectPrematureStop(lastMsg?.text || '', st.pendingInput);
      if (check.doneMarker) {
        this.store.upsertTask({ sessionId, doneMarkerSeen: true, stoppedEarly: false });
        return false;
      }
      if (check.premature && check.reason !== 'input-required') {
        const budgetCheck = await this.enforceBudgetIfNeeded(sessionId);
        if (budgetCheck.tripped) return false;
        this.logger?.info?.(`[dsh-commander] background watchdog nudging ${sessionId} (${check.reason})`);
        await this.nudgeSession(sessionId);
        return true;
      }
      if (check.premature) {
        this.store.upsertTask({
          sessionId,
          status: check.reason === 'input-required' ? 'input-required' : task.status,
          pendingInput: st.pendingInput || null,
          stoppedEarly: true,
          stopReason: check.reason,
        });
      }
    } catch (err) {
      this.logger?.warn?.(`[dsh-commander] background auto-continue check failed for ${sessionId}: ${String(err)}`);
    }
    return false;
  }

  async cancelSession(sessionId) {
    const { sessionController } = this.getServices();
    if (!sessionController || typeof sessionController.cancel !== 'function') {
      throw Object.assign(new Error('DSH sessionController.cancel is unavailable'), { statusCode: 503 });
    }
    this.cancelledSessions.add(sessionId);
    this.releaseDeferredLock(sessionId);
    const result = sessionController.cancel({ sessionId });
    const existing = this.store.getTask(sessionId);
    if (existing && existing.status !== 'budget-tripped') {
      this.store.upsertTask({ sessionId, status: 'cancelled' });
    }
    this.emitSessionEvent(sessionId, { type: 'cancelled', summary: '会话已中止' });
    return { sessionId, cancelled: Boolean(result?.accepted ?? true) };
  }

  async deleteSession(sessionId) {
    const { sessionController } = this.getServices();
    if (!sessionController || typeof sessionController.delete !== 'function') {
      throw Object.assign(new Error('DSH sessionController.delete is unavailable'), { statusCode: 503 });
    }
    this.cancelledSessions.add(sessionId);
    try {
      await sessionController.delete({ sessionId });
    } catch (err) {
      throw Object.assign(new Error(`Failed to delete session "${sessionId}": ${String(err)}`), { statusCode: 400 });
    }
    this.store.deleteTask(sessionId);
    deleteCheckpoint(sessionId, this.store.checkpointsDir);
    this.cleanupSessionMemory(sessionId);
    return { sessionId, deleted: true };
  }

  /**
   * Batch-delete completed / inactive remote sessions from both DSH Desktop sidebar
   * and Commander task/checkpoint storage. Active (`running` / `input-required` / `queued`)
   * sessions are strictly skipped to prevent accidental interruption.
   */
  async deleteCompletedSessions({ sessionIds = [] } = {}) {
    const { sessionController } = this.getServices();
    if (!sessionController || typeof sessionController.delete !== 'function') {
      throw Object.assign(new Error('DSH sessionController.delete is unavailable'), { statusCode: 503 });
    }
    const ACTIVE = new Set(['running', 'input-required', 'queued']);
    const liveTasks = await this.listTasksWithLiveStatus();
    const filterSet = Array.isArray(sessionIds) && sessionIds.length > 0
      ? new Set(sessionIds.map((s) => String(s || '').trim()).filter(Boolean))
      : null;

    const candidates = liveTasks.filter((t) => !filterSet || filterSet.has(t.sessionId));
    const toDelete = candidates.filter((t) => !ACTIVE.has(t.status));
    const skippedActiveCount = candidates.length - toDelete.length;

    const deletedIds = [];
    const failed = [];

    for (const task of toDelete) {
      const sid = task.sessionId;
      this.cancelledSessions.add(sid);
      try {
        await sessionController.delete({ sessionId: sid });
        this.store.deleteTask(sid);
        deleteCheckpoint(sid, this.store.checkpointsDir);
        this.cleanupSessionMemory(sid);
        deletedIds.push(sid);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // If session is already absent from DSH Desktop, still clean up local commander records & checkpoint
        if (/not found|does not exist|missing|404/i.test(msg)) {
          this.store.deleteTask(sid);
          deleteCheckpoint(sid, this.store.checkpointsDir);
          this.cleanupSessionMemory(sid);
          deletedIds.push(sid);
        } else {
          failed.push({ sessionId: sid, error: msg });
        }
      }
    }

    return {
      totalCandidates: toDelete.length,
      deletedCount: deletedIds.length,
      skippedActiveCount,
      failedCount: failed.length,
      deletedIds,
      failed,
    };
  }

  async listTasksWithLiveStatus() {
    const { agents } = this.getServices();
    const now = Date.now();
    const stallMs = (this.store.config.stallThresholdSec || 180) * 1000;
    let changed = false;

    const tasks = this.store.tasks.map((t) => {
      const agent = agents?.get?.(t.sessionId);
      let liveStatus = t.status;
      if (agent) {
        liveStatus = agent.status === 'running'
          ? 'running'
          : (['rolled-back', 'budget-tripped', 'cancelled', 'input-required'].includes(t.status) ? t.status : 'idle');
      } else if (t.status === 'running') {
        liveStatus = 'idle';
      }
      if (liveStatus !== t.status && !['cancelled', 'rolled-back', 'budget-tripped', 'input-required'].includes(t.status)) {
        t.status = liveStatus;
        changed = true;
      }
      const startedMs = t.startedAt ? Date.parse(t.startedAt) : Date.parse(t.createdAt || now);
      const lastActMs = t.lastActivityAt ? Date.parse(t.lastActivityAt) : startedMs;
      const endMs = liveStatus === 'running' ? now : Date.parse(t.updatedAt || now);
      const elapsedSec = Math.max(0, Math.round((endMs - startedMs) / 1000));
      const lastActivityAgoSec = Math.max(0, Math.round((now - lastActMs) / 1000));
      const isStalled = liveStatus === 'running' && (now - lastActMs) >= stallMs;

      if (!isStalled) {
        this.stalledNotified.delete(t.sessionId);
      } else if (!this.stalledNotified.has(t.sessionId)) {
        this.stalledNotified.add(t.sessionId);
        this.notify('DSH 指挥中心 · 疑似卡死提醒', `任务「${t.title || t.sessionId}」已无响应 ${lastActivityAgoSec} 秒，建议查看或介入。`, `stall:${t.sessionId}`);
      }

      return {
        ...t,
        status: liveStatus,
        elapsedSec,
        lastActivityAgoSec,
        isStalled,
      };
    });

    if (changed) this.store.scheduleTasksPersist(600);
    return tasks;
  }
}

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeChanges,
  computeUnifiedDiff,
  createCheckpoint,
  deleteCheckpoint,
  gcCheckpoints,
  getCheckpointsDiskUsage,
  rollbackCheckpoint,
} from './checkpoint.js';
import { ModelCircuitBreaker, RECOVERABLE_UPSTREAM_RE, toModelKey } from './circuit-breaker.js';
import {
  classifyTaskResult,
  computeEffectiveWait,
  runDagPipeline,
  summarizeBatchResults,
  validateDagTasks,
} from './dag-scheduler.js';
import { sendDesktopNotification } from './notifier.js';
import { buildSafetyFailureFollowup, evaluateChangeSafety, normalizeSafetyGlobs } from './safety-guard.js';
import { PLUGIN_ID, PLUGIN_VERSION, resolveMcpServerPath } from './store.js';
import { appendTimelinePhase, summarizeTimeline } from './timeline.js';
import { buildVerifyFailureFollowup, runVerifyCommand } from './verify-gate.js';
import { sendWebhookNotification } from './webhook-notifier.js';
import {
  checkBranchExists,
  createIsolatedWorktree,
  isGitWorkingTree,
  listIsolatedWorktrees,
  loadWorktreeMeta,
  mergeIsolatedWorktree,
  pruneOrphanWorktreeMetaFiles,
  removeIsolatedWorktree,
  removeWorktreeMetaFile,
} from './worktree-manager.js';

const PLUGIN_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const TASK_DONE_MARKER = '[[TASK_DONE]]';

/**
 * Returns true only when `[[TASK_DONE]]` appears as a standalone line or trailing marker
 * outside fenced code blocks, inline code spans, and markdown blockquotes.
 */
export function hasDoneMarker(text) {
  if (typeof text !== 'string' || !text.includes(TASK_DONE_MARKER)) return false;
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === '') {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }

    if (inFence) continue;
    if (!trimmed) continue;
    if (trimmed.startsWith('>')) continue;

    // Strip inline code spans so mentions like `[[TASK_DONE]]` never count as completion
    const withoutInlineCode = trimmed.replace(/`+[^`]*`+/g, '');
    if (withoutInlineCode === TASK_DONE_MARKER) return true;
    if (/\[\[TASK_DONE\]\]\s*$/.test(withoutInlineCode)) {
      // Avoid matching a quoted example line wrapped in quotes like "[[TASK_DONE]]"
      const unwrapped = withoutInlineCode.trim();
      if (!/^["'“「].*["'”」]$/.test(unwrapped)) {
        return true;
      }
    }
  }
  return false;
}

const PREMATURE_STOP_RE =
  /是否需要我继续|需要我继续吗|要不要我继续|请确认是否继续|请告知是否继续|确认后我再|等你确认|等待你的确认|回复[“"「]?继续[”"」]?|请输入继续|接下来我可以帮你|下一步我可以|下一阶段我可以|第一阶段已完成|已完成第一步|等待你的指令|等待进一步指令|请指示下一步|需要继续执行吗|是否继续执行|would you like me to continue|shall i proceed|shall i continue|should i continue|let me know if you want me to|please confirm if you want|waiting for your confirmation|ready to proceed\?/i;

export function detectPrematureStop(assistantText, pendingInput = null) {
  if (pendingInput && Object.keys(pendingInput).length > 0) {
    return { premature: true, doneMarker: false, reason: 'input-required' };
  }
  const text = typeof assistantText === 'string' ? assistantText.trim() : '';
  if (hasDoneMarker(text)) {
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
    this.activeVerifySessions = new Set();
    this.budgetGuardInFlight = new Set();
    this.cancelledSessions = new Set();
    this.stalledNotified = new Set();
    this.inFlightApprovals = new Set();
    this.activeMonitors = new Map(); // sessionId -> { promise, startedAt }
    this.activeProbeTokens = new Map(); // sessionId -> { modelKey, token }

    // Model health circuit breaker (persisted to disk across restarts)
    this._healthPersistTimer = null;
    this.circuitBreaker = new ModelCircuitBreaker();
    try {
      const savedHealth = this.store.loadModelHealthSnapshot?.();
      if (savedHealth) this.circuitBreaker.load(savedHealth);
    } catch { /* ignore corrupt health snapshot */ }
    this.circuitBreaker.setChangeListener(() => {
      if (this._healthPersistTimer) return;
      this._healthPersistTimer = setTimeout(() => {
        this._healthPersistTimer = null;
        try {
          this.store.saveModelHealthSnapshot?.(this.circuitBreaker.serialize());
        } catch { /* ignore */ }
      }, 250);
      this._healthPersistTimer.unref?.();
    });

    // Concurrency & per-workspace serial queue
    this.workspaceLocks = new Map(); // cwdKey -> Promise
    this.deferredLockReleasers = new Map(); // sessionId -> { release, timer, cwdKey }
    this.activeExecCount = 0;
    this.queuedCount = 0;
    this.globalWaitQueue = [];
    this._queueSeq = 0;

    // SSE real-time session event bus & ring-buffer logs
    this.sessionSubscribers = new Map(); // sessionId -> Set<(event) => void>
    this.globalSubscribers = new Set();
    this.globalEventSubscribers = new Set(); // subscribeGlobal listeners ({ type: 'live'|'session'|'queue'|'recovery', ... })
    this.sessionLogs = new Map(); // sessionId -> Array<event>

    // Worktree tracking
    this.worktrees = new Map(); // worktreeId -> info
    this.recentAutoCleanedWorktrees = []; // bounded feedback log of auto-deleted merged worktrees

    // Async batch tracking & cancellation
    this.batches = new Map(); // batchId -> batch record
    try {
      const savedBatches = this.store.loadBatchesSnapshot?.() || [];
      for (const b of savedBatches) {
        if (b && b.batchId) this.batches.set(b.batchId, b);
      }
    } catch { /* ignore corrupt batches snapshot */ }

    // Reconcile any unconfirmed idempotency reservations left over from a crash/restart
    try {
      const activeIds = new Set(
        (this.store.tasks || [])
          .filter((t) => ['running', 'input-required', 'queued'].includes(t.status))
          .map((t) => t.sessionId),
      );
      this.store.reconcileIdempotencyOnStartup?.(activeIds);
    } catch { /* ignore */ }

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
    if (this._healthPersistTimer) {
      clearTimeout(this._healthPersistTimer);
      this._healthPersistTimer = null;
    }
    try {
      this.store.saveModelHealthSnapshot?.(this.circuitBreaker.serialize());
    } catch { /* ignore */ }
    const waiters = this.globalWaitQueue.splice(0, this.globalWaitQueue.length);
    this.queuedCount = 0;
    const disposeErr = Object.assign(new Error('DSH Commander adapter disposed'), { statusCode: 503 });
    for (const waiter of waiters) {
      if (typeof waiter?.reject === 'function') {
        try { waiter.reject(disposeErr); } catch { /* ignore */ }
      } else if (typeof waiter === 'function') {
        try { waiter(); } catch { /* ignore */ }
      }
    }
    for (const [sid] of [...this.deferredLockReleasers.entries()]) {
      this.releaseDeferredLock(sid);
    }
    this.deferredLockReleasers.clear();
    this.workspaceLocks.clear();
    this.sessionSubscribers.clear();
    this.globalSubscribers.clear();
    this.globalEventSubscribers.clear();
    this.sessionLogs.clear();
    this.cancelledSessions.clear();
    this.stalledNotified.clear();
    this.budgetGuardInFlight.clear();
    this.activeWaitSessions.clear();
    this.activeVerifySessions.clear();
    this.recentSessionErrors.clear();
    this.store.flush();
  }

  isSessionManaged(sessionId) {
    if (!sessionId) return false;
    return this.activeWaitSessions.has(sessionId) || this.activeVerifySessions.has(sessionId);
  }

  emitGlobalEvent(event) {
    if (!event || typeof event !== 'object') return;
    const payload = {
      time: event.time || new Date().toISOString(),
      ...event,
    };
    for (const fn of this.globalEventSubscribers) {
      try { fn(payload); } catch { /* ignore */ }
    }
  }

  subscribeGlobal(listener) {
    if (typeof listener !== 'function') return () => {};
    this.globalEventSubscribers.add(listener);
    return () => {
      this.globalEventSubscribers.delete(listener);
    };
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
    this.emitGlobalEvent({
      type: 'session',
      sessionId,
      event: payload,
    });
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
      if (!this.isSessionManaged(sessionId)) {
        this.store.clearTaskActive?.(sessionId);
      }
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

  notify(title, body, dedupeKey = '', webhookEvent = '', webhookMeta = null) {
    const cfg = this.store.config;
    if (cfg.desktopNotificationsEnabled) {
      void sendDesktopNotification({
        title,
        body,
        silent: !cfg.notifySound,
        enabled: true,
        dedupeKey,
        logger: this.logger,
      });
    }
    if (webhookEvent && cfg.webhookEnabled && cfg.webhookUrl) {
      void sendWebhookNotification({
        enabled: true,
        type: cfg.webhookType,
        url: cfg.webhookUrl,
        secret: cfg.webhookSecret,
        telegramChatId: cfg.webhookTelegramChatId,
        events: cfg.webhookEvents,
        event: webhookEvent,
        title,
        body,
        sessionId: webhookMeta?.sessionId || '',
        status: webhookMeta?.status || '',
        project: webhookMeta?.project || '',
        meta: webhookMeta,
        logger: this.logger,
      });
    }
  }

  async testWebhook(override = {}) {
    const cfg = this.store.config;
    return await sendWebhookNotification({
      enabled: true,
      force: true,
      type: override.webhookType || cfg.webhookType || 'generic',
      url: override.webhookUrl !== undefined ? override.webhookUrl : cfg.webhookUrl,
      secret: override.webhookSecret !== undefined ? override.webhookSecret : cfg.webhookSecret,
      telegramChatId: override.webhookTelegramChatId !== undefined ? override.webhookTelegramChatId : cfg.webhookTelegramChatId,
      event: 'test',
      title: 'Webhook 连接测试',
      body: '远程消息推送已打通！待审批、验收失败、预算熔断及任务完成都会推送到这里。',
      status: 'ok',
      logger: this.logger,
    });
  }

  _recordPhase(sessionId, phase, note = '', allowRepeat = false) {
    const existing = this.store.getTask(sessionId);
    if (!existing) return;
    const timeline = appendTimelinePhase(existing.timeline, phase, { note, allowRepeat });
    this.store.patchTaskInPlace(sessionId, { timeline });
  }

  getArchiveStats() {
    return this.store.getArchiveStats?.() || { count: 0, sizeBytes: 0, sizeKb: 0 };
  }

  async searchArchivedTasks(params = {}) {
    return (await this.store.searchArchivedTasks?.(params)) || { total: 0, items: [] };
  }

  promoteTask(sessionId, { target = 'template', id = '', name = '' } = {}) {
    const task = this.store.getTask(sessionId);
    if (!task) {
      throw Object.assign(new Error(`Task not found for session "${sessionId}"`), { statusCode: 404 });
    }
    const mode = String(target || 'template').trim().toLowerCase();
    if (mode === 'template') {
      const tplId = (typeof id === 'string' && id.trim())
        ? id.trim().slice(0, 48)
        : `tpl_${Date.now().toString(36)}`;
      const tplName = (typeof name === 'string' && name.trim())
        ? name.trim().slice(0, 64)
        : (task.title || sessionId).slice(0, 48);
      const saved = this.store.upsertTemplate({
        id: tplId,
        name: tplName,
        description: `由任务「${task.title || sessionId}」沉淀`,
        promptPrefix: String(task.lastPrompt || '').slice(0, 600),
        verifyCommand: task.verifyCommand || task.fastVerifyCommand || task.fullVerifyCommand || '',
        permissionPreset: task.permissionPreset || '',
        priority: task.priority || 0,
      });
      return { ok: true, target: 'template', template: saved };
    }
    if (mode === 'profile' || mode === 'repo-file') {
      if (!task.cwd) {
        throw Object.assign(new Error('Task has no cwd; cannot save as project profile'), { statusCode: 400 });
      }
      const profileData = {
        name: (typeof name === 'string' && name.trim()) ? name.trim().slice(0, 48) : path.basename(task.cwd),
        matchCwd: task.cwd,
        workspaceId: task.workspaceId || '',
        verifyCommand: task.verifyCommand || '',
        fastVerifyCommand: task.fastVerifyCommand || '',
        fullVerifyCommand: task.fullVerifyCommand || '',
        verifyTimeoutSec: task.verifyTimeoutSec || 0,
        permissionPreset: task.permissionPreset || '',
        provider: task.model?.provider || '',
        model: task.model?.model || '',
        reasoningEffort: task.model?.reasoningEffort || '',
      };
      if (mode === 'repo-file') {
        const repoFilePath = path.join(task.cwd, '.dsh-commander.json');
        const existingRepo = fs.existsSync(repoFilePath)
          ? (() => { try { return JSON.parse(fs.readFileSync(repoFilePath, 'utf8')); } catch { return {}; } })()
          : {};
        const merged = { ...existingRepo, ...profileData };
        delete merged.matchCwd;
        delete merged.workspaceId;
        fs.writeFileSync(repoFilePath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
        return { ok: true, target: 'repo-file', file: repoFilePath, profile: merged };
      }
      const curProfiles = Array.isArray(this.store.config.workspaceProfiles) ? [...this.store.config.workspaceProfiles] : [];
      const idx = curProfiles.findIndex((p) => p.matchCwd && normalizeWinPath(p.matchCwd) === normalizeWinPath(task.cwd));
      if (idx >= 0) {
        curProfiles[idx] = { ...curProfiles[idx], ...profileData };
      } else {
        curProfiles.push({ id: `prof_${Date.now().toString(36)}`, ...profileData });
      }
      this.store.saveConfig({ workspaceProfiles: curProfiles });
      return { ok: true, target: 'profile', profile: curProfiles[idx >= 0 ? idx : curProfiles.length - 1] };
    }
    throw Object.assign(new Error(`Unsupported promote target: "${target}" (use template|profile|repo-file)`), { statusCode: 400 });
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

  _countRunningTasks(tasksOverride = null) {
    const runningTaskIds = new Set();
    const list = Array.isArray(tasksOverride) ? tasksOverride : (this.store.tasks || []);
    for (const t of list) {
      if (t?.status === 'running' && t.sessionId) runningTaskIds.add(t.sessionId);
    }
    for (const sid of this.activeWaitSessions) runningTaskIds.add(sid);
    for (const sid of this.activeVerifySessions) runningTaskIds.add(sid);
    return Math.max(runningTaskIds.size, this.activeExecCount);
  }

  getConcurrencyStatus(tasksOverride = null) {
    const activeSlots = this.activeExecCount;
    const runningTasks = this._countRunningTasks(tasksOverride);
    return {
      activeTasks: Math.max(activeSlots, runningTasks),
      activeSlots,
      runningTasks,
      queuedTasks: this.queuedCount,
      queuePaused: Boolean(this.store.config.queuePaused),
      maxConcurrentTasks: this.store.config.maxConcurrentTasks || 3,
      workspaceSerialLock: this.store.config.workspaceSerialLock !== false,
      lockedWorkspaces: this.workspaceLocks.size,
      heldBackgroundLocks: this.deferredLockReleasers.size,
    };
  }

  _sortGlobalWaitQueue() {
    this.globalWaitQueue.sort((a, b) => {
      const pa = Number(a?.priority) || 0;
      const pb = Number(b?.priority) || 0;
      if (pb !== pa) return pb - pa;
      return (a?.seq || 0) - (b?.seq || 0);
    });
  }

  _drainGlobalWaitQueue() {
    const maxConc = Math.max(1, Math.min(6, Number(this.store.config.maxConcurrentTasks) || 3));
    const paused = Boolean(this.store.config.queuePaused);
    if (this.globalWaitQueue.length === 0) return;
    this._sortGlobalWaitQueue();
    let slotsLeft = Math.max(0, maxConc - this.activeExecCount);
    while (slotsLeft > 0 && this.globalWaitQueue.length > 0) {
      const idx = paused
        ? this.globalWaitQueue.findIndex((w) => w?.bypassPause)
        : 0;
      if (idx < 0) break;
      const waiter = this.globalWaitQueue.splice(idx, 1)[0];
      if (!waiter) break;
      slotsLeft -= 1;
      if (typeof waiter.resolve === 'function') waiter.resolve();
      else if (typeof waiter === 'function') waiter();
    }
  }

  holdDeferredLock(sessionId, releaseFn, { cwdKey = '' } = {}) {
    if (!sessionId || typeof releaseFn !== 'function') return;
    this.releaseDeferredLock(sessionId);
    const timer = setTimeout(() => {
      this.releaseDeferredLock(sessionId);
    }, DEFERRED_LOCK_MAX_MS);
    timer.unref?.();
    this.deferredLockReleasers.set(sessionId, { release: releaseFn, timer, cwdKey });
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
   * BOTH the global concurrency slot (`activeExecCount`) and the per-workspace lock
   * stay held until the session goes idle (or safety timeout).
   * If `sessionId` already holds a deferred lock on the same `cwdKey`, bypasses waiting
   * on itself to prevent self-deadlock on follow-up dispatches.
   */
  async withExecutionSlot(cwdKey, fn, { sessionId = '', priority = 0, bypassPause = false, isCancelled = null } = {}) {
    const checkCancelled = () => (typeof isCancelled === 'function' ? Boolean(isCancelled()) : false);
    const makeCancelledError = () => Object.assign(new Error('Task cancelled before execution started'), {
      statusCode: 499,
      code: 'BATCH_CANCELLED',
      cancelled: true,
    });

    if (checkCancelled()) throw makeCancelledError();

    // Bypass self-deadlock when targeting a session that already holds its deferred lock
    if (sessionId) {
      const existingLock = this.deferredLockReleasers.get(sessionId);
      if (existingLock && (!cwdKey || !existingLock.cwdKey || existingLock.cwdKey === cwdKey)) {
        return await fn();
      }
    }

    const maxConc = Math.max(1, Math.min(6, Number(this.store.config.maxConcurrentTasks) || 3));
    const useWsLock = this.store.config.workspaceSerialLock !== false && Boolean(cwdKey);

    const runWithGlobal = async (releaseWsFn = null) => {
      const mustWait = this.activeExecCount >= maxConc || (Boolean(this.store.config.queuePaused) && !bypassPause);
      if (mustWait) {
        this.queuedCount += 1;
        this.emitGlobalEvent({ type: 'queue', action: 'enqueued', sessionId, cwdKey, priority, queuedTasks: this.queuedCount });
        try {
          await new Promise((resolve, reject) => {
            this.globalWaitQueue.push({
              resolve,
              reject,
              priority: Number(priority) || 0,
              seq: ++this._queueSeq,
              cwdKey,
              sessionId,
              enqueuedAt: new Date().toISOString(),
              bypassPause: Boolean(bypassPause),
            });
            this._sortGlobalWaitQueue();
          });
        } finally {
          this.queuedCount = Math.max(0, this.queuedCount - 1);
          this.emitGlobalEvent({ type: 'queue', action: 'dequeued', sessionId, cwdKey, queuedTasks: this.queuedCount });
        }
      }

      if (checkCancelled()) {
        if (typeof releaseWsFn === 'function') releaseWsFn();
        throw makeCancelledError();
      }

      this.activeExecCount += 1;
      let globalReleased = false;
      const releaseGlobal = () => {
        if (globalReleased) return;
        globalReleased = true;
        this.activeExecCount = Math.max(0, this.activeExecCount - 1);
        this._drainGlobalWaitQueue();
      };

      const releaseBoth = () => {
        try { releaseGlobal(); } finally {
          if (typeof releaseWsFn === 'function') releaseWsFn();
        }
      };

      let handedOffToDeferred = false;
      try {
        const result = await fn();
        if (result && result.status === 'running' && result.sessionId) {
          // If the same session already holds a deferred lock, don't clobber it
          if (!this.deferredLockReleasers.has(result.sessionId)) {
            this.holdDeferredLock(result.sessionId, releaseBoth, { cwdKey });
            handedOffToDeferred = true;
          }
        }
        return result;
      } finally {
        if (!handedOffToDeferred) {
          releaseGlobal();
          if (typeof releaseWsFn === 'function') releaseWsFn();
        }
      }
    };

    if (!useWsLock) {
      return await runWithGlobal(null);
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

    try {
      if (checkCancelled()) {
        releaseWs();
        throw makeCancelledError();
      }
      return await runWithGlobal(releaseWs);
    } catch (err) {
      releaseWs();
      throw err;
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
    if (this.budgetGuardInFlight.has(sessionId)) {
      return { tripped: false, reason: '' };
    }
    const check = this.evaluateBudget(sessionId);
    if (!check.tripped) return check;
    const task = this.store.getTask(sessionId);
    if (task?.budgetTripped) return check;
    this.budgetGuardInFlight.add(sessionId);
    try {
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
      this.store.clearTaskActive?.(sessionId);
      this.store.recordMetric({ budgetTripped: 1, failed: 1, immediate: true });
      this._recordPhase(sessionId, 'budget_tripped', check.reason);
      this.emitSessionEvent(sessionId, { type: 'budget-tripped', summary: check.reason });
      this.notify(
        'DSH 指挥中心 · 触发预算熔断',
        `任务「${task?.title || sessionId}」已自动暂停：${check.reason}`,
        `budget:${sessionId}`,
        'budget-tripped',
        { sessionId, status: 'budget-tripped', project: task?.cwd || '' },
      );
      return check;
    } finally {
      this.budgetGuardInFlight.delete(sessionId);
    }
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

    if (primaryText && !isOnlyToolErrorText(primaryText) && hasDoneMarker(primaryText)) {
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
      if (!bestText || isOnlyToolErrorText(bestText) || hasDoneMarker(observedText) || observedText.length > bestText.length) {
        bestText = observedText;
      }
    }
    if (liveDoneSeen && (!bestText || !hasDoneMarker(bestText))) {
      bestText = bestText ? `${bestText}\n\n${TASK_DONE_MARKER}` : (task?.lastAssistantText || TASK_DONE_MARKER);
    }

    return {
      text: bestText,
      count: Array.isArray(records) && records.length > 0 ? records.length : (bestText ? 1 : 0),
    };
  }

  _persistBatches() {
    try {
      const items = Array.from(this.batches.values()).slice(-100);
      this.store.saveBatchesSnapshot?.(items);
    } catch { /* ignore */ }
  }

  _buildBatchRecord(params = {}) {
    const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
    const nowIso = new Date().toISOString();
    const batchId = `batch-${randomUUID().slice(0, 12)}`;
    const hasDag = rawTasks.some((t) => Array.isArray(t?.dependsOn) && t.dependsOn.length > 0);
    const nodes = rawTasks.map((t, index) => ({
      index,
      id: (typeof t?.id === 'string' && t.id.trim()) ? t.id.trim() : `task_${index + 1}`,
      title: String(t?.title || `task-${index + 1}`),
      dependsOn: Array.isArray(t?.dependsOn) ? t.dependsOn.map((d) => String(d || '').trim()).filter(Boolean) : [],
      status: 'pending',
      sessionId: '',
      cancelled: false,
      cancelStatus: '',
      error: '',
      startedAt: '',
      finishedAt: '',
    }));
    const rec = {
      batchId,
      status: 'running',
      cancelled: false,
      cancelRequestedAt: '',
      hasDag,
      total: rawTasks.length,
      succeeded: 0,
      failed: 0,
      breakdown: { succeeded: 0, failed: 0, skipped: 0, pending: 0, accepted: 0, unknown: 0 },
      isolateWorktree: Boolean(params?.isolateWorktree || params?.requireIsolation),
      requireIsolation: Boolean(params?.requireIsolation),
      createdAt: nowIso,
      updatedAt: nowIso,
      finishedAt: '',
      nodes,
      results: [],
    };
    this.batches.set(batchId, rec);
    this._persistBatches();
    return rec;
  }

  getBatchStatus(batchId) {
    const id = String(batchId || '').trim();
    const rec = this.batches.get(id);
    if (!rec) return null;
    return JSON.parse(JSON.stringify(rec));
  }

  async cancelBatch(batchId) {
    const id = String(batchId || '').trim();
    const rec = this.batches.get(id);
    if (!rec) {
      throw Object.assign(new Error(`Batch "${id}" not found`), { statusCode: 404, code: 'BATCH_NOT_FOUND' });
    }
    const alreadyCancelled = Boolean(rec.cancelled);
    if (!alreadyCancelled) {
      rec.cancelled = true;
      rec.cancelRequestedAt = new Date().toISOString();
      rec.updatedAt = rec.cancelRequestedAt;
    }

    const items = [];
    for (const node of rec.nodes) {
      if (node.cancelStatus) {
        items.push({ index: node.index, id: node.id, sessionId: node.sessionId || null, cancelStatus: node.cancelStatus, repeated: true });
        continue;
      }
      if (node.status === 'pending') {
        node.cancelled = true;
        node.cancelStatus = 'skipped-cancelled';
        node.status = 'cancelled';
        node.finishedAt = new Date().toISOString();
        items.push({ index: node.index, id: node.id, sessionId: null, cancelStatus: 'skipped-cancelled' });
        continue;
      }
      if (['idle', 'done', 'succeeded', 'completed', 'error', 'failed', 'skipped', 'cancelled', 'canceled'].includes(String(node.status || '').toLowerCase())) {
        node.cancelStatus = 'already-finished';
        items.push({ index: node.index, id: node.id, sessionId: node.sessionId || null, cancelStatus: 'already-finished' });
        continue;
      }
      if (node.sessionId) {
        try {
          await this.cancelSession(node.sessionId);
          node.cancelled = true;
          node.cancelStatus = 'cancelled';
          node.status = 'cancelled';
          node.finishedAt = new Date().toISOString();
          items.push({ index: node.index, id: node.id, sessionId: node.sessionId, cancelStatus: 'cancelled' });
        } catch (err) {
          node.cancelStatus = 'cancel-failed';
          node.error = err instanceof Error ? err.message : String(err);
          items.push({ index: node.index, id: node.id, sessionId: node.sessionId, cancelStatus: 'cancel-failed', error: node.error });
        }
      } else {
        node.cancelled = true;
        node.cancelStatus = 'skipped-cancelled';
        items.push({ index: node.index, id: node.id, sessionId: null, cancelStatus: 'skipped-cancelled' });
      }
    }

    rec.status = 'cancelled';
    rec.updatedAt = new Date().toISOString();
    this._persistBatches();
    return {
      ok: true,
      batchId: rec.batchId,
      alreadyCancelled,
      status: rec.status,
      cancelled: true,
      items,
      batch: this.getBatchStatus(rec.batchId),
    };
  }

  _validateBatchIsolationFlags(params = {}) {
    if (params.requireIsolation !== undefined && typeof params.requireIsolation !== 'boolean') {
      throw Object.assign(new Error('requireIsolation must be a boolean'), { statusCode: 400, code: 'INVALID_REQUIRE_ISOLATION' });
    }
    const requireIsolation = params.requireIsolation === true;
    if (requireIsolation && params.isolateWorktree === false) {
      throw Object.assign(new Error('requireIsolation=true conflicts with isolateWorktree=false'), { statusCode: 400, code: 'ISOLATION_FLAG_CONFLICT' });
    }
    const isolateWorktree = requireIsolation ? true : Boolean(params.isolateWorktree);
    return { isolateWorktree, requireIsolation };
  }

  async startBatchAsync(params = {}) {
    const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
    if (rawTasks.length === 0) {
      throw Object.assign(new Error('tasks must be a non-empty array'), { statusCode: 400 });
    }
    if (rawTasks.length > 10) {
      throw Object.assign(new Error('Maximum 10 tasks per batch'), { statusCode: 400 });
    }
    const { isolateWorktree, requireIsolation } = this._validateBatchIsolationFlags(params);
    const hasDag = rawTasks.some((t) => Array.isArray(t?.dependsOn) && t.dependsOn.length > 0);
    if (hasDag) validateDagTasks(rawTasks);

    const batchRecord = this._buildBatchRecord({ ...params, isolateWorktree, requireIsolation });
    // Fire and track in background; never bound to the HTTP response lifecycle
    void this.dispatchBatch({ ...params, isolateWorktree, requireIsolation }, { batchRecord }).catch((err) => {
      batchRecord.status = 'error';
      batchRecord.error = err instanceof Error ? err.message : String(err);
      batchRecord.finishedAt = new Date().toISOString();
      batchRecord.updatedAt = batchRecord.finishedAt;
      this._persistBatches();
    });

    return {
      batchId: batchRecord.batchId,
      status: batchRecord.status,
      total: batchRecord.total,
      hasDag,
      isolateWorktree,
      requireIsolation,
      createdAt: batchRecord.createdAt,
    };
  }

  async dispatchBatch(params, options = {}) {
    const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
    if (rawTasks.length === 0) {
      throw Object.assign(new Error('tasks must be a non-empty array'), { statusCode: 400 });
    }
    if (rawTasks.length > 10) {
      throw Object.assign(new Error('Maximum 10 tasks per batch'), { statusCode: 400 });
    }
    const { isolateWorktree, requireIsolation } = this._validateBatchIsolationFlags(params);
    const effectiveWait = computeEffectiveWait(params);
    const hasDag = rawTasks.some((t) => Array.isArray(t?.dependsOn) && t.dependsOn.length > 0);
    // Validate DAG structure up front (duplicate ids, missing deps, cycles)
    if (hasDag) {
      validateDagTasks(rawTasks);
    }
    const batchRecord = options?.batchRecord || this._buildBatchRecord({ ...params, isolateWorktree, requireIsolation });
    const isCancelled = () => Boolean(batchRecord.cancelled);
    const createdWorktrees = [];

    const updateNode = (index, patch) => {
      const node = batchRecord.nodes[index];
      if (!node) return;
      Object.assign(node, patch);
      batchRecord.updatedAt = new Date().toISOString();
      this._persistBatches();
    };

    const executeOne = async (rawItem, index, upstream = null) => {
      if (isCancelled()) {
        const cancelledRes = {
          index,
          ok: false,
          skipped: true,
          cancelled: true,
          status: 'cancelled',
          cancelStatus: 'skipped-cancelled',
          isolated: false,
          isolationStatus: isolateWorktree ? 'failed-unexecuted' : 'not-requested',
          title: rawItem?.title || `task-${index + 1}`,
          error: 'Batch was cancelled before this task started',
        };
        updateNode(index, { status: 'cancelled', cancelled: true, cancelStatus: 'skipped-cancelled', finishedAt: new Date().toISOString(), error: cancelledRes.error });
        return cancelledRes;
      }

      updateNode(index, { status: 'running', startedAt: new Date().toISOString() });
      const itemWait = hasDag ? true : (rawItem.wait !== undefined ? Boolean(rawItem.wait) : (params?.wait !== false ? true : effectiveWait && Boolean(rawItem.wait)));
      let mergedItem = {
        ...rawItem,
        wait: hasDag ? true : (rawItem.wait ?? (params?.wait !== false)),
      };
      void itemWait;
      if (upstream && Object.keys(upstream).length > 0) {
        const ctxLines = ['【前置依赖任务已完成上下文】'];
        for (const [depId, depRes] of Object.entries(upstream)) {
          const preview = String(depRes?.assistantText || depRes?.lastSummary || '').trim().slice(0, 600);
          ctxLines.push(`- ${depId} (status=${depRes?.status || 'done'}${depRes?.cwd ? `, cwd=${depRes.cwd}` : ''}): ${preview || '已完成'}`);
        }
        mergedItem.prompt = `${ctxLines.join('\n')}\n\n${String(mergedItem.prompt || '')}`;
      }
      let worktree = null;
      let isolated = false;
      let fallbackReason = '';
      let worktreeError = '';
      if (isolateWorktree) {
        if (!mergedItem.cwd) {
          fallbackReason = 'missing-cwd';
          worktreeError = 'missing-cwd';
        } else if (!isGitWorkingTree(mergedItem.cwd)) {
          fallbackReason = 'not-a-git-repository';
          worktreeError = 'not-a-git-repository';
        } else {
          try {
            worktree = createIsolatedWorktree(mergedItem.cwd, {
              stateDir: this.store.stateDir,
              label: mergedItem.title || `batch-${index + 1}`,
            });
            this.worktrees.set(worktree.id, worktree);
            this.store.saveWorktreeMeta?.(worktree);
            createdWorktrees.push(worktree);
            mergedItem = { ...mergedItem, cwd: worktree.taskCwd };
            isolated = true;
          } catch (err) {
            if (worktree?.worktreeRoot || worktree?.id) {
              try {
                removeIsolatedWorktree(worktree, { deleteBranch: true, stateDir: this.store.stateDir });
              } catch { /* ignore cleanup error */ }
              if (worktree.id) {
                this.worktrees.delete(worktree.id);
                this.store.removeWorktreeMeta?.(worktree.id);
              }
            }
            const reason = err instanceof Error ? err.message : String(err);
            fallbackReason = reason;
            worktreeError = reason;
            worktree = null;
          }
        }
      }

      if (requireIsolation && !isolated) {
        const isoErr = {
          index,
          ok: false,
          status: 'error',
          code: 'ISOLATION_REQUIRED',
          isolated: false,
          isolationStatus: 'failed-unexecuted',
          title: mergedItem?.title || `task-${index + 1}`,
          reason: worktreeError || fallbackReason || 'isolation-failed',
          ...(fallbackReason ? { fallbackReason } : {}),
          ...(worktreeError ? { worktreeError } : {}),
          error: `Strict isolation failed (${worktreeError || fallbackReason || 'isolation-failed'}); task was not executed.`,
        };
        updateNode(index, { status: 'error', error: isoErr.error, finishedAt: new Date().toISOString() });
        return isoErr;
      }

      const isolationStatus = isolateWorktree
        ? (isolated ? 'isolated' : 'fallback-cwd')
        : 'not-requested';

      try {
        const res = await this.dispatchTask(mergedItem, null, {
          isCancelled,
          onSessionCreated: (sid) => {
            updateNode(index, { sessionId: sid });
          },
        });
        const mergedRes = {
          index,
          ok: res?.ok !== false,
          isolated: Boolean(isolated),
          isolationStatus,
          ...(fallbackReason ? { fallbackReason } : {}),
          ...(worktree ? { worktree } : {}),
          ...(worktreeError ? { worktreeError } : {}),
          ...res,
        };
        const cls = classifyTaskResult(mergedRes);
        updateNode(index, {
          sessionId: mergedRes.sessionId || batchRecord.nodes[index]?.sessionId || '',
          status: mergedRes.status || cls.category,
          finishedAt: ['succeeded', 'failed', 'skipped'].includes(cls.category) ? new Date().toISOString() : '',
          ...(mergedRes.error ? { error: String(mergedRes.error) } : {}),
        });
        return mergedRes;
      } catch (err) {
        const cancelledErr = err?.code === 'BATCH_CANCELLED' || Boolean(err?.cancelled);
        const errRes = {
          index,
          ok: false,
          ...(cancelledErr ? { cancelled: true, skipped: true, status: 'cancelled', cancelStatus: 'skipped-cancelled' } : { status: 'error' }),
          isolated: Boolean(isolated),
          isolationStatus,
          ...(fallbackReason ? { fallbackReason } : {}),
          title: mergedItem?.title || `task-${index + 1}`,
          ...(worktree ? { worktree } : {}),
          error: err instanceof Error ? err.message : String(err),
        };
        updateNode(index, {
          status: cancelledErr ? 'cancelled' : 'error',
          ...(cancelledErr ? { cancelled: true, cancelStatus: 'skipped-cancelled' } : {}),
          error: errRes.error,
          finishedAt: new Date().toISOString(),
        });
        return errRes;
      }
    };

    let settled;
    let dagMeta = null;
    if (hasDag) {
      const dagRun = await runDagPipeline(
        rawTasks,
        (node, upstream) => executeOne(node.task, node.index, upstream),
        {
          maxParallel: this.store.config.maxConcurrentTasks || 3,
          isCancelled,
          onNodeDone: (node, res) => {
            if (res?.skipped) {
              updateNode(node.index, {
                status: res.cancelled ? 'cancelled' : 'skipped',
                ...(res.cancelled ? { cancelled: true, cancelStatus: res.cancelStatus || 'skipped-cancelled' } : {}),
                error: res.error || '',
                finishedAt: new Date().toISOString(),
              });
            }
          },
        },
      );
      settled = dagRun.results;
      dagMeta = { order: dagRun.order, stats: dagRun.stats };
    } else {
      settled = await Promise.all(rawTasks.map((item, index) => executeOne(item, index, null)));
    }

    const summary = summarizeBatchResults(settled);
    const { total, succeeded, failed, breakdown } = summary;
    const hasActiveOrPending = breakdown.accepted > 0 || breakdown.pending > 0 || breakdown.unknown > 0;
    const batchStatus = isCancelled()
      ? 'cancelled'
      : (hasActiveOrPending
        ? (breakdown.pending > 0 ? 'pending' : (breakdown.accepted > 0 ? 'accepted' : 'unknown'))
        : (failed === 0 ? 'succeeded' : 'partial'));

    batchRecord.status = batchStatus;
    batchRecord.succeeded = succeeded;
    batchRecord.failed = failed;
    batchRecord.breakdown = breakdown;
    batchRecord.results = settled;
    batchRecord.finishedAt = hasActiveOrPending ? '' : new Date().toISOString();
    batchRecord.updatedAt = new Date().toISOString();
    this._persistBatches();

    const notifyTitle = isCancelled()
      ? 'DSH 指挥中心 · 批量任务已取消'
      : (breakdown.accepted > 0 && breakdown.pending === 0 && breakdown.failed === 0 && breakdown.unknown === 0
        ? 'DSH 指挥中心 · 批量任务已受理'
        : (breakdown.pending > 0
          ? 'DSH 指挥中心 · 批量任务待处理/等待审批'
          : 'DSH 指挥中心 · 批量任务完成'));
    const notifyEvent = isCancelled()
      ? 'batch-cancelled'
      : (hasActiveOrPending ? 'batch-pending' : 'batch-completed');
    this.notify(
      notifyTitle,
      `共 ${total} 个任务：成功 ${succeeded}，失败 ${breakdown.failed}，跳过 ${breakdown.skipped}，待处理 ${breakdown.pending}，已受理 ${breakdown.accepted}${breakdown.unknown ? `，未知 ${breakdown.unknown}` : ''}${hasDag ? '（DAG 编排）' : ''}。`,
      `batch:${batchRecord.batchId}`,
      notifyEvent,
      { status: batchStatus, total, succeeded, failed, breakdown, batchId: batchRecord.batchId },
    );
    return {
      batchId: batchRecord.batchId,
      status: batchStatus,
      total,
      succeeded,
      // Legacy compatibility: failed === total - succeeded (includes skipped/pending/accepted/unknown)
      failed,
      breakdown,
      isolateWorktree,
      requireIsolation,
      effectiveWait,
      ...(dagMeta ? { dag: { ...dagMeta, stats: { ...dagMeta.stats, total, succeeded, failed: breakdown.failed, skipped: breakdown.skipped, pending: breakdown.pending, accepted: breakdown.accepted, unknown: breakdown.unknown, breakdown } } } : {}),
      worktrees: createdWorktrees,
      concurrency: this.getConcurrencyStatus(),
      results: settled,
    };
  }

  _resolveWorktreeInfo({ id, worktreeRoot, gitRoot, branchName } = {}) {
    let info = id ? this.worktrees.get(id) : null;
    if (!info && id) {
      info = this.store.getWorktreeMeta?.(id) || loadWorktreeMeta(this.store.stateDir, id) || null;
    }
    if (!info && worktreeRoot) {
      info = { id: id || '', worktreeRoot, gitRoot, branchName };
    }
    if (!info && id) {
      const found = this.listWorktrees().find((w) => w.id === id);
      if (found) info = found;
    }
    return info || null;
  }

  listWorktrees(tasksOverride = null) {
    const normKey = (p) => (p ? path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '');
    const tasks = Array.isArray(tasksOverride) ? tasksOverride : (Array.isArray(this.store.tasks) ? this.store.tasks : []);
    const tasksByCwd = new Map();
    const activeCwds = new Set();
    const rankStatus = (s) => (s === 'running' ? 3 : (s === 'input-required' ? 2 : 1));
    for (const t of tasks) {
      const k = normKey(t?.cwd);
      if (!k) continue;
      const arr = tasksByCwd.get(k) || [];
      arr.push(t);
      tasksByCwd.set(k, arr);
      if (t?.status === 'running' || t?.status === 'input-required') {
        activeCwds.add(k);
      }
    }

    // Auto-prune orphaned `.meta/*.json` sidecars whose dir & branch are both gone
    const prunedSidecarIds = pruneOrphanWorktreeMetaFiles(this.store.stateDir, {
      graceMs: 15000,
      activeCwds,
    });
    for (const pid of prunedSidecarIds) {
      this.worktrees.delete(pid);
      this.store.removeWorktreeMeta?.(pid);
    }

    const map = new Map();
    const metas = typeof this.store.listWorktreeMetas === 'function' ? this.store.listWorktreeMetas() : [];
    for (const m of metas) {
      if (m?.id) map.set(m.id, { ...m, hasMeta: true, existsOnDisk: false });
    }
    const diskList = listIsolatedWorktrees(this.store.stateDir);
    const diskIds = new Set(diskList.map((d) => d.id));
    for (const d of diskList) {
      map.set(d.id, {
        ...(map.get(d.id) || {}),
        ...d,
        ...(this.worktrees.get(d.id) || {}),
        existsOnDisk: true,
      });
    }
    for (const [id, mem] of this.worktrees.entries()) {
      if (!map.has(id)) {
        map.set(id, { ...mem, existsOnDisk: diskIds.has(id) });
      }
    }

    const now = Date.now();
    const STALE_GRACE_MS = 15000;
    const enriched = [];
    for (const entry of map.values()) {
      const existsOnDisk = Boolean(entry.existsOnDisk || (entry.worktreeRoot && fs.existsSync(entry.worktreeRoot)));
      const branchExists = existsOnDisk
        ? Boolean(entry.branchExists ?? (entry.branchName && entry.branchName !== 'HEAD'))
        : Boolean(entry.gitRoot && entry.branchName && checkBranchExists(entry.gitRoot, entry.branchName));

      const keys = [...new Set([normKey(entry.worktreeRoot), normKey(entry.taskCwd)].filter(Boolean))];
      let matched = [];
      for (const k of keys) {
        const hits = tasksByCwd.get(k);
        if (hits) matched.push(...hits);
      }
      if (matched.length > 1) {
        matched.sort((a, b) => {
          const rd = rankStatus(b?.status) - rankStatus(a?.status);
          if (rd !== 0) return rd;
          return (Date.parse(b?.updatedAt || '') || 0) - (Date.parse(a?.updatedAt || '') || 0);
        });
      }
      const best = matched[0] || null;
      const hasActiveTask = best?.status === 'running' || best?.status === 'input-required';

      // Permanently purge ghost metadata when both directory and git branch are gone
      if (!existsOnDisk && !branchExists && !hasActiveTask) {
        const tsRaw = entry.updatedAt || entry.createdAt || '';
        const tsMs = tsRaw ? Date.parse(tsRaw) : 0;
        const pastGrace = !tsMs || (now - tsMs) >= STALE_GRACE_MS;
        if (pastGrace) {
          if (entry.id) {
            this.worktrees.delete(entry.id);
            this.store.removeWorktreeMeta?.(entry.id);
            removeWorktreeMetaFile(this.store.stateDir, entry.id);
          }
          continue;
        }
      }

      // Permanently auto-delete clean worktrees whose commits are strictly merged into target branch
      if (
        existsOnDisk
        && !hasActiveTask
        && entry.mergedIntoTarget === true
        && (Number(entry.dirtyCount) || 0) === 0
      ) {
        const refMs = Math.max(
          entry.wtHeadAtMs || 0,
          entry.updatedAt ? (Date.parse(entry.updatedAt) || 0) : 0,
        );
        const pastGrace = !refMs || (now - refMs) >= STALE_GRACE_MS;
        if (pastGrace) {
          try {
            const rm = removeIsolatedWorktree(entry, {
              deleteBranch: true,
              stateDir: this.store.stateDir,
            });
            if (rm?.ok) {
              if (entry.id) {
                this.worktrees.delete(entry.id);
                this.store.removeWorktreeMeta?.(entry.id);
                removeWorktreeMetaFile(this.store.stateDir, entry.id);
              }
              const cleanedRecord = {
                id: entry.id,
                branchName: entry.branchName || entry.id,
                targetBranch: entry.targetBranch || 'HEAD',
                commitsAhead: entry.commitsAhead ?? 0,
                sourceCwd: entry.sourceCwd || '',
                cleanedAt: new Date().toISOString(),
                reason: 'merged',
              };
              this.recentAutoCleanedWorktrees.unshift(cleanedRecord);
              if (this.recentAutoCleanedWorktrees.length > 10) {
                this.recentAutoCleanedWorktrees.length = 10;
              }
              this.logger?.info?.(`[dsh-commander] auto-cleaned merged worktree ${cleanedRecord.branchName} -> ${cleanedRecord.targetBranch}`);
              this.emitGlobalEvent({
                type: 'live',
                action: 'worktree-auto-cleaned',
                worktreeId: cleanedRecord.id,
                worktree: cleanedRecord,
              });
              this.notify(
                'DSH 指挥中心 · 已自动清理已合并 Worktree',
                `分支「${cleanedRecord.branchName}」已合并至 ${cleanedRecord.targetBranch} 且工作区干净，已自动删除目录、分支与元数据。`,
                `worktree-clean:${cleanedRecord.id}`,
              );
              continue;
            }
          } catch (err) {
            this.logger?.warn?.(`[dsh-commander] auto-clean merged worktree failed for ${entry.id}: ${String(err)}`);
          }
        }
      }

      const linkedTask = best ? {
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
      } : null;

      let status = 'orphan';
      if (!existsOnDisk) status = 'missing';
      else if (linkedTask?.isStalled) status = 'stalled';
      else if (linkedTask?.status === 'running') status = 'running';
      else if (linkedTask?.status === 'input-required') status = 'input-required';
      else if (linkedTask?.status === 'budget-tripped') status = 'budget-tripped';
      else if (linkedTask?.status === 'error') status = 'error';
      else if (linkedTask?.status === 'cancelled') status = 'cancelled';
      else if (linkedTask) status = 'completed';

      enriched.push({
        ...entry,
        existsOnDisk,
        branchExists,
        dirtyCount: existsOnDisk ? (Number(entry.dirtyCount) || 0) : null,
        commitsAhead: existsOnDisk ? (entry.commitsAhead ?? null) : null,
        targetBranch: existsOnDisk ? (entry.targetBranch || '') : '',
        unmergedCommits: existsOnDisk ? (entry.unmergedCommits ?? null) : null,
        mergedIntoTarget: existsOnDisk ? Boolean(entry.mergedIntoTarget) : false,
        cherryMerged: existsOnDisk ? Boolean(entry.cherryMerged) : false,
        status,
        linkedTask,
      });
    }
    return enriched;
  }

  mergeWorktree({
    id,
    worktreeRoot,
    gitRoot,
    branchName,
    targetBranch = '',
    dryRun = false,
    autoCommit = false,
    autoCommitMessage = '',
    cleanup = false,
    deleteBranch = false,
  } = {}) {
    const info = this._resolveWorktreeInfo({ id, worktreeRoot, gitRoot, branchName });
    if (!info) {
      throw Object.assign(new Error('Worktree not found; provide id or worktreeRoot'), { statusCode: 404 });
    }
    const res = mergeIsolatedWorktree(info, {
      targetBranch,
      dryRun: Boolean(dryRun),
      autoCommit: Boolean(autoCommit),
      autoCommitMessage,
      cleanup: Boolean(cleanup),
      deleteBranch: Boolean(deleteBranch),
      stateDir: this.store.stateDir,
    });
    if (res?.ok && cleanup && info.id) {
      this.worktrees.delete(info.id);
      this.store.removeWorktreeMeta?.(info.id);
    }
    return res;
  }

  cleanupWorktree({ id, worktreeRoot, gitRoot, branchName, deleteBranch = false } = {}) {
    const info = this._resolveWorktreeInfo({ id, worktreeRoot, gitRoot, branchName });
    if (!info) {
      throw Object.assign(new Error('Worktree not found; provide id or worktreeRoot'), { statusCode: 404 });
    }
    const res = removeIsolatedWorktree(info, {
      deleteBranch: Boolean(deleteBranch),
      stateDir: this.store.stateDir,
    });
    if (info.id) {
      this.worktrees.delete(info.id);
      this.store.removeWorktreeMeta?.(info.id);
    }
    return res;
  }

  getQueueStatus(tasksOverride = null) {
    const activeSlots = this.activeExecCount;
    const runningTasks = this._countRunningTasks(tasksOverride);
    return {
      paused: Boolean(this.store.config.queuePaused),
      activeTasks: Math.max(activeSlots, runningTasks),
      activeSlots,
      runningTasks,
      queuedTasks: this.queuedCount,
      maxConcurrentTasks: this.store.config.maxConcurrentTasks || 3,
      workspaceSerialLock: this.store.config.workspaceSerialLock !== false,
      lockedWorkspaces: this.workspaceLocks.size,
      heldBackgroundLocks: this.deferredLockReleasers.size,
      pending: this.globalWaitQueue.map((w, index) => ({
        index,
        sessionId: w?.sessionId || '',
        cwdKey: w?.cwdKey || '',
        priority: Number(w?.priority) || 0,
        enqueuedAt: w?.enqueuedAt || '',
        bypassPause: Boolean(w?.bypassPause),
      })),
    };
  }

  pauseQueue() {
    this.store.saveConfig({ queuePaused: true });
    const status = this.getQueueStatus();
    this.emitGlobalEvent({ type: 'queue', action: 'paused', queue: status });
    return status;
  }

  resumeQueue() {
    this.store.saveConfig({ queuePaused: false });
    this._drainGlobalWaitQueue();
    const status = this.getQueueStatus();
    this.emitGlobalEvent({ type: 'queue', action: 'resumed', queue: status });
    return status;
  }

  setTaskPriority(sessionId, priority) {
    const sid = String(sessionId || '').trim();
    if (!sid) {
      throw Object.assign(new Error('sessionId is required'), { statusCode: 400 });
    }
    const num = Number(priority);
    if (!Number.isFinite(num)) {
      throw Object.assign(new Error('priority must be a finite number'), { statusCode: 400 });
    }
    const clamped = Math.max(-10, Math.min(10, Math.round(num)));
    let updatedWaiters = 0;
    for (const waiter of this.globalWaitQueue) {
      if (waiter && waiter.sessionId === sid) {
        waiter.priority = clamped;
        updatedWaiters += 1;
      }
    }
    if (updatedWaiters > 0) {
      this._sortGlobalWaitQueue();
    }
    if (this.store.getTask(sid)) {
      if (typeof this.store.patchTaskInPlace === 'function') {
        this.store.patchTaskInPlace(sid, { priority: clamped });
      } else {
        this.store.upsertTask({ sessionId: sid, priority: clamped });
      }
    }
    const queue = this.getQueueStatus();
    this.emitGlobalEvent({ type: 'queue', action: 'priority', sessionId: sid, priority: clamped, queue });
    return { sessionId: sid, priority: clamped, updatedWaiters, queue };
  }

  getCrashRecovery() {
    const raw = typeof this.store.getCrashRecoveryCandidates === 'function'
      ? this.store.getCrashRecoveryCandidates()
      : [];
    const { agents } = this.getServices();
    return raw.filter((item) => {
      if (!item?.sessionId) return false;
      if (this.isSessionManaged(item.sessionId)) return false;
      const agent = agents?.get?.(item.sessionId);
      if (agent?.status === 'running') return false;
      return true;
    });
  }

  dismissCrashRecovery(sessionId) {
    const sid = String(sessionId || '').trim();
    if (!sid) {
      throw Object.assign(new Error('sessionId is required'), { statusCode: 400 });
    }
    const dismissed = Boolean(this.store.clearTaskActive?.(sid));
    const candidates = this.getCrashRecovery();
    this.emitGlobalEvent({ type: 'recovery', action: 'dismissed', sessionId: sid, candidates });
    return { sessionId: sid, dismissed, candidates };
  }

  async resumeCrashedTask(sessionId) {
    const sid = String(sessionId || '').trim();
    if (!sid) {
      throw Object.assign(new Error('sessionId is required'), { statusCode: 400 });
    }
    const candidate = this.getCrashRecovery().find((c) => c.sessionId === sid);
    const task = this.store.getTask(sid);
    if (!candidate && !task) {
      throw Object.assign(new Error(`No crash recovery candidate found for session "${sid}"`), { statusCode: 404 });
    }
    const resumePrompt = '【指挥中心崩溃恢复】检测到上一轮任务在服务重启/异常中断前尚未结束。请先检查当前工作区改动与已有进展，然后直接继续完成剩余任务并执行必要验证；完成后在末尾附上 [[TASK_DONE]]。';
    const result = await this.dispatchTask({
      sessionId: sid,
      prompt: resumePrompt,
      verifyCommand: candidate?.verifyCommand || task?.verifyCommand || undefined,
      wait: false,
      bypassPause: true,
    });
    this.emitGlobalEvent({ type: 'recovery', action: 'resumed', sessionId: sid });
    return { sessionId: sid, resumed: true, result };
  }

  listTemplates() {
    return typeof this.store.listTemplates === 'function' ? this.store.listTemplates() : [];
  }

  upsertTemplate(tpl) {
    if (typeof this.store.upsertTemplate !== 'function') {
      throw Object.assign(new Error('Templates storage is unavailable'), { statusCode: 503 });
    }
    const saved = this.store.upsertTemplate(tpl);
    if (!saved) {
      throw Object.assign(new Error('Invalid template payload; name/id/promptPrefix required'), { statusCode: 400 });
    }
    return { template: saved, templates: this.listTemplates() };
  }

  deleteTemplate(id) {
    const targetId = String(id || '').trim();
    if (!targetId) {
      throw Object.assign(new Error('template id is required'), { statusCode: 400 });
    }
    const deleted = typeof this.store.deleteTemplate === 'function'
      ? this.store.deleteTemplate(targetId)
      : false;
    return { id: targetId, deleted, templates: this.listTemplates() };
  }

  exportStatsReport(format = 'json') {
    if (typeof this.store.exportReport === 'function') {
      return this.store.exportReport(format);
    }
    return JSON.stringify({ exportedAt: new Date().toISOString(), ...this.store.getStatsSummary() }, null, 2);
  }

  getPluginUpdateStatus(tasksOverride = null) {
    let diskVersion = PLUGIN_VERSION;
    let readError = '';
    try {
      const pkgPath = path.join(PLUGIN_ROOT_DIR, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (typeof parsed?.version === 'string' && parsed.version.trim()) {
          diskVersion = parsed.version.trim();
        }
      }
    } catch (err) {
      readError = err instanceof Error ? err.message : String(err);
    }
    const runningTasks = this._countRunningTasks(tasksOverride);
    return {
      plugin: PLUGIN_ID,
      runningVersion: PLUGIN_VERSION,
      diskVersion,
      updateAvailable: Boolean(diskVersion && diskVersion !== PLUGIN_VERSION),
      runningTasks,
      safeToRestart: runningTasks === 0,
      ...(readError ? { readError } : {}),
    };
  }

  async bulkDeleteSessions(sessionIds = []) {
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) {
      throw Object.assign(new Error('sessionIds must be a non-empty array'), { statusCode: 400 });
    }
    const { sessionController } = this.getServices();
    if (!sessionController || typeof sessionController.delete !== 'function') {
      throw Object.assign(new Error('DSH sessionController.delete is unavailable'), { statusCode: 503 });
    }
    const uniqueIds = [...new Set(sessionIds.map((s) => String(s || '').trim()).filter(Boolean))];
    const deletedIds = [];
    const failed = [];
    for (const sid of uniqueIds) {
      this.cancelledSessions.add(sid);
      try {
        await sessionController.delete({ sessionId: sid });
        this.store.deleteTask(sid);
        this.store.clearTaskActive?.(sid);
        deleteCheckpoint(sid, this.store.checkpointsDir);
        this.cleanupSessionMemory(sid);
        deletedIds.push(sid);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not found|does not exist|missing|404/i.test(msg)) {
          this.store.deleteTask(sid);
          this.store.clearTaskActive?.(sid);
          deleteCheckpoint(sid, this.store.checkpointsDir);
          this.cleanupSessionMemory(sid);
          deletedIds.push(sid);
        } else {
          failed.push({ sessionId: sid, error: msg });
        }
      }
    }
    return {
      requestedCount: uniqueIds.length,
      deletedCount: deletedIds.length,
      failedCount: failed.length,
      deletedIds,
      failed,
    };
  }

  async getLiveState() {
    const tasks = await this.listTasksWithLiveStatus();
    return {
      ok: true,
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      config: this.store.config,
      effectiveModel: this.resolveEffectiveModel(),
      dshDefaultModel: this.getDshDefaultModel(),
      modelHealth: this.getModelHealth(),
      checkpoints: this.getCheckpointsStatus(),
      worktrees: this.listWorktrees(tasks),
      autoCleanedWorktrees: this.recentAutoCleanedWorktrees,
      queue: this.getQueueStatus(tasks),
      crashRecovery: this.getCrashRecovery(),
      updateStatus: this.getPluginUpdateStatus(tasks),
      templates: this.listTemplates(),
      tasks,
      stats: this.store.getStatsSummary(),
      concurrency: this.getConcurrencyStatus(tasks),
      mcpServerPath: resolveMcpServerPath(),
    };
  }

  async getState() {
    const [models, live] = await Promise.all([
      this.listModels(),
      this.getLiveState(),
    ]);
    return {
      ...live,
      catalog: models.catalog,
      workspaces: this.listWorkspaces(),
      permissionPresets: this.listPermissionPresets(),
      capabilities: this.capabilities(),
    };
  }

  async getStatusSummary() {
    const tasks = await this.listTasksWithLiveStatus();
    return {
      ok: true,
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      runningTasks: tasks.filter((t) => t.status === 'running').length,
      pendingApprovalTasks: tasks.filter((t) => t.status === 'input-required').length,
      stalledTasks: tasks.filter((t) => t.isStalled).length,
      queue: this.getQueueStatus(tasks),
      crashRecovery: this.getCrashRecovery(),
      updateStatus: this.getPluginUpdateStatus(tasks),
      worktrees: this.listWorktrees(tasks),
      autoCleanedWorktrees: this.recentAutoCleanedWorktrees,
      templates: this.listTemplates(),
      concurrency: this.getConcurrencyStatus(tasks),
    };
  }

  _buildRequestFingerprint(params = {}, promptText = '', lockCwdKey = '') {
    const rawImages = Array.isArray(params.images) ? params.images : [];
    const imageDigests = rawImages.map((img) => {
      if (typeof img === 'string') {
        const hash = createHash('sha256').update(img).digest('hex');
        return { kind: 'str', sha256: hash };
      }
      if (img && typeof img === 'object') {
        const base = String(img.data || img.base64 || img.path || img.sourcePath || img.name || '');
        const hash = createHash('sha256').update(base).digest('hex');
        return { kind: 'obj', mediaType: String(img.mediaType || ''), sha256: hash };
      }
      return { kind: 'other', sha256: '' };
    });
    const canonical = {
      cwd: lockCwdKey || normalizeWinPath(params.cwd || ''),
      workspaceId: String(params.workspaceId || '').trim(),
      sessionId: String(params.sessionId || '').trim(),
      prompt: String(promptText || ''),
      images: imageDigests,
      templateId: String(params.templateId || '').trim(),
      role: String(params.role || '').trim().toLowerCase(),
      verifyCommand: params.verifyCommand !== undefined ? String(params.verifyCommand).trim() : null,
      fastVerifyCommand: params.fastVerifyCommand !== undefined ? String(params.fastVerifyCommand).trim() : null,
      fullVerifyCommand: params.fullVerifyCommand !== undefined ? String(params.fullVerifyCommand).trim() : null,
      blockedPathGlobs: params.blockedPathGlobs !== undefined ? normalizeSafetyGlobs(params.blockedPathGlobs) : null,
      maxChangedFiles: params.maxChangedFiles !== undefined ? Math.max(0, Math.floor(Number(params.maxChangedFiles) || 0)) : null,
      safetyMode: params.safetyMode !== undefined ? String(params.safetyMode) : null,
      maxVerifyRetries: params.maxVerifyRetries !== undefined ? Number(params.maxVerifyRetries) : null,
      permissionPreset: String(params.permissionPreset || '').trim(),
      provider: String(params.provider || '').trim(),
      model: String(params.model || '').trim(),
      reasoningEffort: String(params.reasoningEffort || '').trim(),
      autoContinue: params.autoContinue !== undefined ? Boolean(params.autoContinue) : null,
      priority: params.priority !== undefined && params.priority !== null ? Number(params.priority) : null,
      mode: String(params.mode || 'queue'),
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  _resolveTemplateAndBaseParams(params = {}) {
    const resolvedParams = { ...params };
    let promptText = typeof resolvedParams.prompt === 'string' ? resolvedParams.prompt.trim() : '';
    const templateId = typeof resolvedParams.templateId === 'string' ? resolvedParams.templateId.trim() : '';
    let template = null;
    let templateFound = false;
    let promptPrefixApplied = false;
    const sources = {};

    if (templateId) {
      const tpl = this.listTemplates().find((t) => t.id === templateId);
      if (tpl) {
        template = tpl;
        templateFound = true;
        if (tpl.promptPrefix && promptText && !promptText.startsWith(tpl.promptPrefix.trim())) {
          promptText = `${tpl.promptPrefix.trim()}\n\n${promptText}`;
          promptPrefixApplied = true;
        }
        if (!resolvedParams.role && tpl.role) {
          resolvedParams.role = tpl.role;
          sources.role = 'template';
        }
        if (resolvedParams.verifyCommand === undefined && tpl.verifyCommand) {
          resolvedParams.verifyCommand = tpl.verifyCommand;
          sources.verifyCommand = 'template';
        }
        if (resolvedParams.priority === undefined && Number.isFinite(Number(tpl.priority))) {
          resolvedParams.priority = Number(tpl.priority);
          sources.priority = 'template';
        }
        if (!resolvedParams.permissionPreset && tpl.permissionPreset) {
          resolvedParams.permissionPreset = tpl.permissionPreset;
          sources.permissionPreset = 'template';
        }
      }
    }

    if (params.role && !sources.role) sources.role = 'explicit';
    if (params.verifyCommand !== undefined && !sources.verifyCommand) sources.verifyCommand = 'explicit';
    if (params.priority !== undefined && params.priority !== null && !sources.priority) sources.priority = 'explicit';
    if (params.permissionPreset && !sources.permissionPreset) sources.permissionPreset = 'explicit';

    return { resolvedParams, promptText, templateId, template, templateFound, promptPrefixApplied, sources };
  }

  _resolveWorkspacePreview(params = {}) {
    const { workspaceRegistry } = this.getServices();
    if (params.cwd && String(params.cwd).trim()) {
      const cwd = String(params.cwd).trim();
      const ws = this.listWorkspaces().find((w) => normalizeWinPath(w.path) === normalizeWinPath(cwd));
      return {
        cwd,
        workspaceId: params.workspaceId || ws?.id || '',
        workspaceTitle: ws?.title || '',
        source: 'explicit',
        lockCwdKey: normalizeWinPath(cwd),
      };
    }
    if (params.sessionId && String(params.sessionId).trim()) {
      const t = this.store.getTask(String(params.sessionId).trim());
      if (t?.cwd) {
        return {
          cwd: t.cwd,
          workspaceId: t.workspaceId || '',
          workspaceTitle: t.workspaceTitle || '',
          source: 'session',
          lockCwdKey: normalizeWinPath(t.cwd),
        };
      }
    }
    if (params.workspaceId && String(params.workspaceId).trim()) {
      const ws = this.listWorkspaces().find((w) => w.id === params.workspaceId);
      if (ws?.path) {
        return {
          cwd: ws.path,
          workspaceId: ws.id,
          workspaceTitle: ws.title || '',
          source: 'workspace',
          lockCwdKey: normalizeWinPath(ws.path),
        };
      }
    }
    const defWs = this.store.config.defaultWorkspaceId
      ? workspaceRegistry?.get?.(this.store.config.defaultWorkspaceId)
      : this.listWorkspaces()[0];
    if (defWs?.path) {
      return {
        cwd: defWs.path,
        workspaceId: defWs.id || this.store.config.defaultWorkspaceId || '',
        workspaceTitle: defWs.title || '',
        source: 'default-workspace',
        lockCwdKey: normalizeWinPath(defWs.path),
      };
    }
    return {
      cwd: '',
      workspaceId: params.workspaceId || '',
      workspaceTitle: '',
      source: 'none',
      lockCwdKey: '',
    };
  }

  _resolveExecutionSettings(params = {}, { existingPre = null, profile = null, createdNew = true, sources = {} } = {}) {
    const cfg = this.store.config;
    const permissionPreset = params.permissionPreset
      ? { value: String(params.permissionPreset), source: sources.permissionPreset || 'explicit' }
      : (createdNew && profile?.permissionPreset
        ? { value: String(profile.permissionPreset), source: 'profile' }
        : (createdNew && cfg.permissionPreset
          ? { value: String(cfg.permissionPreset), source: 'global' }
          : { value: '', source: 'default' }));

    const pickVerify = (key, globalDefault) => {
      if (typeof params[key] === 'string') {
        return { value: params[key].trim(), source: sources[key] || 'explicit' };
      }
      if (existingPre?.[key]) {
        return { value: String(existingPre[key]), source: 'session' };
      }
      if (cfg.autoVerifyEnabled && profile?.[key]) {
        return { value: String(profile[key]), source: 'profile' };
      }
      if (cfg.autoVerifyEnabled && globalDefault) {
        return { value: String(globalDefault), source: 'global' };
      }
      return { value: '', source: cfg.autoVerifyEnabled ? 'default' : 'disabled' };
    };

    const verifyCommand = pickVerify('verifyCommand', cfg.defaultVerifyCommand);
    const fastVerifyCommand = pickVerify('fastVerifyCommand', cfg.fastVerifyCommand || '');
    const fullVerifyCommand = pickVerify('fullVerifyCommand', cfg.fullVerifyCommand || '');

    const blockedPathGlobs = params.blockedPathGlobs !== undefined
      ? { value: normalizeSafetyGlobs(params.blockedPathGlobs), source: 'explicit' }
      : (profile?.blockedPathGlobs?.length
        ? { value: profile.blockedPathGlobs, source: 'profile' }
        : { value: cfg.blockedPathGlobs || [], source: (cfg.blockedPathGlobs || []).length ? 'global' : 'default' });

    const maxChangedFiles = params.maxChangedFiles !== undefined
      ? { value: Math.max(0, Math.floor(Number(params.maxChangedFiles) || 0)), source: 'explicit' }
      : (profile && profile.maxChangedFiles >= 0
        ? { value: profile.maxChangedFiles, source: 'profile' }
        : { value: cfg.maxChangedFiles || 0, source: cfg.maxChangedFiles ? 'global' : 'default' });

    const safetyMode = (params.safetyMode === 'block' || params.safetyMode === 'warn')
      ? { value: params.safetyMode, source: 'explicit' }
      : (profile?.safetyMode
        ? { value: profile.safetyMode, source: 'profile' }
        : { value: cfg.safetyMode || 'warn', source: 'global' });

    const verifyTimeoutSec = profile?.verifyTimeoutSec > 0
      ? { value: profile.verifyTimeoutSec, source: 'profile' }
      : { value: cfg.verifyTimeoutSec || 120, source: 'global' };

    const maxVerifyRetries = params.maxVerifyRetries !== undefined
      ? { value: Number(params.maxVerifyRetries), source: 'explicit' }
      : (profile && profile.maxVerifyRetries >= 0
        ? { value: profile.maxVerifyRetries, source: 'profile' }
        : { value: cfg.maxVerifyRetries ?? 2, source: 'global' });

    const priorityVal = Number.isFinite(Number(params.priority))
      ? Math.max(-10, Math.min(10, Math.round(Number(params.priority))))
      : 0;
    const priority = { value: priorityVal, source: sources.priority || (params.priority !== undefined ? 'explicit' : 'default') };

    const autoContinue = params.autoContinue !== undefined
      ? { value: Boolean(params.autoContinue), source: 'explicit' }
      : { value: Boolean(cfg.autoContinueEnabled), source: 'global' };

    return {
      permissionPreset,
      verifyCommand,
      fastVerifyCommand,
      fullVerifyCommand,
      blockedPathGlobs,
      maxChangedFiles,
      safetyMode,
      verifyTimeoutSec,
      maxVerifyRetries,
      priority,
      autoContinue,
    };
  }

  /**
   * Pure read-only preview of how a dispatch request will resolve.
   * Never creates sessions, checkpoints, worktrees, consumes probe slots,
   * executes shell commands, or sends notifications.
   */
  async previewDispatch(params = {}) {
    const warnings = [];
    const {
      resolvedParams,
      promptText,
      templateId,
      template,
      templateFound,
      promptPrefixApplied,
      sources,
    } = this._resolveTemplateAndBaseParams(params);

    if (templateId && !templateFound) {
      warnings.push({ code: 'UNKNOWN_TEMPLATE', message: `未找到任务模板 "${templateId}"，将按无模板继续。` });
    }

    const ws = this._resolveWorkspacePreview(resolvedParams);
    if (!ws.cwd) {
      warnings.push({ code: 'EMPTY_CWD', message: '未解析到有效工作目录（cwd），派单前请指定 cwd 或 workspaceId。' });
    }

    const existingPre = resolvedParams.sessionId ? this.store.getTask(String(resolvedParams.sessionId).trim()) : null;
    const createdNew = !existingPre;
    const profile = this.store.resolveWorkspaceProfile(ws.cwd, ws.workspaceId || '');

    const settings = this._resolveExecutionSettings(resolvedParams, { existingPre, profile, createdNew, sources });

    // Role & model resolution (STRICT read-only via circuitBreaker.peekCandidates)
    let roleToUse = typeof resolvedParams.role === 'string' ? resolvedParams.role.trim().toLowerCase() : '';
    let roleSource = sources.role || (roleToUse ? 'explicit' : 'default');
    const reasoningModel = profile?.roleModels?.reasoning || this.store.config.roleModels?.reasoning;
    if (
      !createdNew
      && !roleToUse
      && !(resolvedParams.provider && resolvedParams.model)
      && this.store.config.autoEscalateOnRetry !== false
      && reasoningModel
      && (existingPre?.turns || 1) >= 2
    ) {
      roleToUse = 'reasoning';
      roleSource = 'auto-escalate-retry';
    }

    const hasImages = Array.isArray(resolvedParams.images) && resolvedParams.images.length > 0;
    const modelOverride = (resolvedParams.provider && resolvedParams.model)
      ? {
        provider: resolvedParams.provider,
        model: resolvedParams.model,
        reasoningEffort: resolvedParams.reasoningEffort || '',
      }
      : null;

    let primary = this.resolveEffectiveModel(modelOverride, { role: roleToUse, hasImages, profile });
    const visionModel = profile?.roleModels?.vision || this.store.config.roleModels?.vision;
    let visionStatus = 'not-needed';
    if (!modelOverride && hasImages && this.store.config.autoVisionSwitch !== false && visionModel && primary) {
      visionStatus = 'check-at-execution';
      warnings.push({ code: 'VISION_DEFERRED', message: '包含图片附件，是否自动切换视觉模型将在真正执行时根据模型能力确认。' });
    }

    const rawChain = [];
    const seen = new Set();
    const pushUnique = (entry) => {
      if (!entry || !entry.provider || !entry.model) return;
      const key = `${entry.provider}::${entry.model}::${entry.reasoningEffort || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      rawChain.push(entry);
    };
    pushUnique(primary);
    if (!modelOverride && this.store.config.autoFallbackEnabled) {
      for (const fb of (this.store.config.fallbackModels || [])) {
        pushUnique({ source: 'fallback', ...fb });
      }
    }

    const peeked = this.circuitBreaker.peekCandidates(rawChain);
    const orderedChain = (!modelOverride && rawChain.length > 1 && (this.store.config.modelCooldownSec || 0) > 0)
      ? peeked.ordered
      : rawChain;
    const coolingMap = new Map(peeked.details.map((d) => [d.modelKey, d.health]));
    const candidateModels = orderedChain.map((c) => {
      const key = toModelKey(c);
      const health = coolingMap.get(key) || { modelKey: key, state: 'closed', coolingDown: false, remainingSec: 0, failures: 0 };
      return {
        provider: c.provider,
        model: c.model,
        reasoningEffort: c.reasoningEffort || '',
        source: c.source || 'default',
        modelKey: key,
        health: {
          state: health.state,
          coolingDown: health.coolingDown,
          remainingSec: health.remainingSec,
          failures: health.failures,
          lastError: health.lastError || '',
        },
      };
    });

    if (candidateModels.length === 0) {
      warnings.push({ code: 'NO_MODEL', message: '未解析到可用模型，请先在 DSH Desktop 选择默认模型或显式指定 provider/model。' });
    }
    for (const cm of candidateModels) {
      if (cm.health.coolingDown) {
        warnings.push({
          code: 'MODEL_COOLING',
          message: `候选模型 ${cm.modelKey} 当前冷却中（剩余约 ${cm.health.remainingSec}s，原因：${cm.health.lastError || 'recent failure'}）。`,
        });
      }
    }

    const selectedModel = candidateModels[0] || null;
    const cfg = this.store.config;
    const budgetGuard = {
      enabled: { value: Boolean(cfg.budgetGuardEnabled), source: 'global' },
      maxTaskTokens: { value: cfg.maxTaskTokens || 500000, source: 'global' },
      maxTaskTurns: { value: cfg.maxTaskTurns || 12, source: 'global' },
      maxTaskDurationMin: { value: cfg.maxTaskDurationMin || 45, source: 'global' },
    };

    const plan = {
      readOnly: true,
      cwd: { value: ws.cwd, source: ws.source },
      workspaceId: { value: ws.workspaceId, source: ws.source },
      workspaceTitle: ws.workspaceTitle,
      template: {
        id: templateId || '',
        found: templateId ? templateFound : null,
        name: template?.name || '',
        promptPrefixApplied,
      },
      promptLength: promptText.length,
      role: { value: roleToUse, source: roleSource },
      model: selectedModel
        ? { value: `${selectedModel.provider}/${selectedModel.model}`, provider: selectedModel.provider, model: selectedModel.model, reasoningEffort: selectedModel.reasoningEffort, source: selectedModel.source, userOverride: Boolean(modelOverride), visionStatus }
        : { value: '', provider: '', model: '', reasoningEffort: '', source: 'none', userOverride: Boolean(modelOverride), visionStatus },
      candidateModels,
      permissionPreset: settings.permissionPreset,
      priority: settings.priority,
      verifyCommand: settings.verifyCommand,
      fastVerifyCommand: settings.fastVerifyCommand,
      fullVerifyCommand: settings.fullVerifyCommand,
      verifyTimeoutSec: settings.verifyTimeoutSec,
      maxVerifyRetries: settings.maxVerifyRetries,
      safetyMode: settings.safetyMode,
      maxChangedFiles: settings.maxChangedFiles,
      blockedPathGlobs: settings.blockedPathGlobs,
      autoContinue: settings.autoContinue,
      maxAutoContinues: { value: cfg.maxAutoContinues ?? 5, source: 'global' },
      budgetGuard,
      profile: profile ? { id: profile.id, name: profile.name, source: profile.source } : null,
      warnings,
    };
    plan.planDigest = createHash('sha256')
      .update(JSON.stringify({
        cwd: plan.cwd.value,
        model: plan.model.value,
        role: plan.role.value,
        permissionPreset: plan.permissionPreset.value,
        verifyCommand: plan.verifyCommand.value,
        fastVerifyCommand: plan.fastVerifyCommand.value,
        fullVerifyCommand: plan.fullVerifyCommand.value,
        safetyMode: plan.safetyMode.value,
        priority: plan.priority.value,
      }))
      .digest('hex')
      .slice(0, 16);
    return plan;
  }

  async dispatchTask(params, externalSignal = null, options = {}) {
    if (!this.store.config.enabled) {
      throw Object.assign(new Error('DSH Commander is currently disabled in DSH Desktop settings'), { statusCode: 403 });
    }
    const { sessionController } = this.getServices();
    if (!sessionController) {
      throw Object.assign(new Error('DSH sessionController service is unavailable'), { statusCode: 503 });
    }

    const { resolvedParams, promptText } = this._resolveTemplateAndBaseParams(params);
    if (!promptText) {
      throw Object.assign(new Error('prompt must be a non-empty string'), { statusCode: 400 });
    }

    // Resolve cwd up-front (including default workspace fallback) so serial lock ALWAYS protects same folder
    const wsPreview = this._resolveWorkspacePreview(resolvedParams);
    const lockCwdKey = wsPreview.lockCwdKey;

    const priority = Number.isFinite(Number(resolvedParams.priority))
      ? Math.max(-10, Math.min(10, Math.round(Number(resolvedParams.priority))))
      : 0;
    const targetSessionId = typeof resolvedParams.sessionId === 'string' ? resolvedParams.sessionId.trim() : '';

    // Task 03: Optional single-task idempotency via requestKey (sync reserve BEFORE any await)
    const rawRequestKey = typeof resolvedParams.requestKey === 'string' ? resolvedParams.requestKey.trim() : '';
    const clientSource = String(options?.clientSource || resolvedParams.clientSource || 'default').trim() || 'default';

    // Explicit ownership guard for cross-client handoff: block stale former owner from writing
    if (targetSessionId && !resolvedParams.forceTakeover) {
      const targetTask = this.store.getTask(targetSessionId);
      if (
        targetTask?.ownerClient
        && clientSource !== 'default'
        && clientSource !== 'panel'
        && clientSource !== 'bridge'
        && targetTask.ownerClient !== clientSource
      ) {
        throw Object.assign(
          new Error(`Task "${targetSessionId}" is currently owned by "${targetTask.ownerClient}" (handoffSeq=${targetTask.handoffSeq || 0}); caller "${clientSource}" is read-only. Use dsh_handoff_session or pass forceTakeover=true.`),
          { statusCode: 409, code: 'NOT_TASK_OWNER' },
        );
      }
    }

    let idempKey = '';
    if (rawRequestKey) {
      idempKey = `${clientSource}:${rawRequestKey}`;
      const fingerprint = this._buildRequestFingerprint(resolvedParams, promptText, lockCwdKey);
      const reservation = this.store.reserveIdempotencyKey?.({
        key: idempKey,
        source: clientSource,
        requestKey: rawRequestKey,
        fingerprint,
      });
      if (reservation?.reused) {
        const rec = reservation.record;
        const st = rec.resultStatus || rec.status;
        return {
          reused: true,
          requestKey: rawRequestKey,
          sessionId: rec.sessionId || null,
          status: st,
          needsVerification: st === 'unknown',
          ...(st === 'unknown'
            ? { message: 'Previous dispatch with this requestKey could not be confirmed after restart; please verify before retrying.' }
            : {}),
        };
      }
    }

    const isCancelled = typeof options?.isCancelled === 'function' ? options.isCancelled : null;
    const onSessionCreated = typeof options?.onSessionCreated === 'function' ? options.onSessionCreated : null;

    try {
      const result = await this.withExecutionSlot(
        lockCwdKey,
        () => this._dispatchTaskLocked(resolvedParams, promptText, externalSignal, {
          isCancelled,
          onSessionCreated: (sid) => {
            if (idempKey) {
              try {
                this.store.updateIdempotencyRecord?.(idempKey, { sessionId: sid, status: 'running' });
              } catch { /* ignore post-create update error */ }
            }
            onSessionCreated?.(sid);
          },
        }),
        { sessionId: targetSessionId, priority, bypassPause: Boolean(resolvedParams.bypassPause), isCancelled },
      );

      if (
        result?.createdNew
        && result?.sessionId
        && clientSource
        && !['default', 'bridge', 'panel'].includes(clientSource)
      ) {
        const cur = this.store.getTask(result.sessionId);
        if (cur && !cur.ownerClient) {
          this.store.upsertTask({ sessionId: result.sessionId, ownerClient: clientSource, handoffSeq: 0 });
        }
      }

      if (idempKey) {
        const cls = classifyTaskResult(result);
        const terminal = cls.category === 'succeeded' || cls.category === 'failed';
        try {
          this.store.updateIdempotencyRecord?.(idempKey, {
            sessionId: result?.sessionId || '',
            status: cls.category === 'succeeded' ? 'completed' : (cls.category === 'failed' ? 'failed' : (result?.status || 'running')),
            resultStatus: result?.status || cls.category,
            ...(terminal ? { finishedAt: new Date().toISOString() } : {}),
          });
        } catch { /* ignore */ }
      }
      return result;
    } catch (err) {
      if (idempKey) {
        try {
          this.store.updateIdempotencyRecord?.(idempKey, {
            status: 'failed',
            resultStatus: err?.cancelled ? 'cancelled' : 'error',
            errorCode: err?.code || 'DISPATCH_ERROR',
            finishedAt: new Date().toISOString(),
          });
        } catch { /* ignore */ }
      }
      throw err;
    }
  }

  async _dispatchTaskLocked(params, promptText, externalSignal = null, options = {}) {
    const isCancelled = typeof options?.isCancelled === 'function' ? options.isCancelled : null;
    const onSessionCreated = typeof options?.onSessionCreated === 'function' ? options.onSessionCreated : null;
    const checkCancelled = () => {
      if (isCancelled?.()) {
        throw Object.assign(new Error('Task cancelled before prompt was sent'), {
          statusCode: 499,
          code: 'BATCH_CANCELLED',
          cancelled: true,
        });
      }
    };
    checkCancelled();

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
      checkCancelled();
      const createReq = workspaceMeta.workspaceId
        ? { workspaceId: workspaceMeta.workspaceId }
        : { cwd: workspaceMeta.cwd };
      const created = await sessionController.create(createReq);
      sessionId = created.sessionId;
      createdNew = true;
      onSessionCreated?.(sessionId);

      if (resolvedTitle) {
        try {
          await sessionController.rename({ sessionId, title: resolvedTitle });
        } catch (err) {
          this.logger?.warn?.(`[dsh-commander] rename failed: ${String(err)}`);
        }
      }
    } else {
      onSessionCreated?.(sessionId);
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

    // Resolve verifyCommand & tiered verify settings (explicit > existing > profile > global)
    const existingPre = this.store.getTask(sessionId);
    const verifyCommand = typeof params.verifyCommand === 'string'
      ? params.verifyCommand.trim()
      : (existingPre?.verifyCommand
        || (this.store.config.autoVerifyEnabled ? (profile?.verifyCommand || this.store.config.defaultVerifyCommand) : ''));
    const fastVerifyCommand = typeof params.fastVerifyCommand === 'string'
      ? params.fastVerifyCommand.trim()
      : (existingPre?.fastVerifyCommand
        || (this.store.config.autoVerifyEnabled ? (profile?.fastVerifyCommand || this.store.config.fastVerifyCommand || '') : ''));
    const fullVerifyCommand = typeof params.fullVerifyCommand === 'string'
      ? params.fullVerifyCommand.trim()
      : (existingPre?.fullVerifyCommand
        || (this.store.config.autoVerifyEnabled ? (profile?.fullVerifyCommand || this.store.config.fullVerifyCommand || '') : ''));
    const blockedPathGlobs = params.blockedPathGlobs !== undefined
      ? normalizeSafetyGlobs(params.blockedPathGlobs)
      : (profile?.blockedPathGlobs?.length ? profile.blockedPathGlobs : (this.store.config.blockedPathGlobs || []));
    const maxChangedFiles = params.maxChangedFiles !== undefined
      ? Math.max(0, Math.floor(Number(params.maxChangedFiles) || 0))
      : (profile && profile.maxChangedFiles >= 0 ? profile.maxChangedFiles : (this.store.config.maxChangedFiles || 0));
    const safetyMode = (params.safetyMode === 'block' || params.safetyMode === 'warn')
      ? params.safetyMode
      : (profile?.safetyMode || this.store.config.safetyMode || 'warn');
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
      this.store.recordMetric({
        dispatches: 1,
        modelKey: mKey,
        projectKey: workspaceMeta.cwd || workspaceMeta.workspaceId || resolvedTitle || '',
      });
    }

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const candidate = candidateChain[attempt] || null;
      const candKey = toModelKey(candidate);
      if (!modelOverride && candKey) {
        const probe = this.circuitBreaker.acquireProbeWithToken(candKey);
        if (!probe.acquired) {
          if (attempt + 1 < maxAttempts) {
            this.logger?.info?.(`[dsh-commander] skipping model ${candKey} (open/probe-in-flight), trying next candidate`);
            continue;
          }
          throw Object.assign(
            new Error(`模型 ${candKey} 当前处于半开探测或冷却中（无可用备用候选），请稍后重试或复位模型健康度。`),
            { statusCode: 429, code: 'MODEL_PROBE_BUSY' },
          );
        }
        if (probe.token) {
          this.activeProbeTokens.set(sessionId, { modelKey: candKey, token: probe.token });
        }
      }
      if (candidate && (createdNew || modelOverride || roleToUse || attempt > 0)) {
        try {
          appliedModel = await this.applyModelToSession(sessionId, candidate);
          modelSource = candidate.source || modelSource;
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.circuitBreaker.recordFailure(candKey, errMsg, this.store.config.modelCooldownSec ?? 240);
          this._releaseSessionProbe(sessionId);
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
        fastVerifyCommand,
        fullVerifyCommand,
        verifyTimeoutSec: effectiveVerifyTimeoutSec,
        verifyBounces: createdNew ? 0 : (existingTask?.verifyBounces || 0),
        blockedPathGlobs,
        maxChangedFiles,
        safetyMode,
        timeline: appendTimelinePhase(existingTask?.timeline, createdNew ? 'running' : 'rework', {
          note: createdNew ? '开始执行' : '追问/返工',
        }),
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

      this.store.markTaskActive?.(sessionId, {
        title: resolvedTitle || existingTask?.title || promptText.slice(0, 60),
        cwd: workspaceMeta.cwd || existingTask?.cwd || '',
        workspaceId: workspaceMeta.workspaceId ?? existingTask?.workspaceId ?? '',
        verifyCommand,
        model: appliedModel || stateBefore.model || candidate,
        status: 'running',
        lastPrompt: promptText.slice(0, 300),
      });

      this.emitSessionEvent(sessionId, {
        type: 'dispatch',
        summary: `${createdNew ? '新派单' : '追加指令'} (${toModelKey(activeSelection) || 'default'})`,
        model: activeSelection,
        attempt: attempt + 1,
      });

      // Check turn budget and cancellation right before sending prompt
      checkCancelled();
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

      checkCancelled();
      try {
        await this.sendPromptContentToSession(sessionId, contentBlocks, requestId, params.mode || 'queue');
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.circuitBreaker.recordFailure(candKey, errMsg, this.store.config.modelCooldownSec ?? 240);
        if (attempt + 1 < maxAttempts && RECOVERABLE_UPSTREAM_RE.test(errMsg)) {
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
          fastVerifyCommand,
          fullVerifyCommand,
          blockedPathGlobs,
          maxChangedFiles,
          safetyMode,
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
        if (turnErr && RECOVERABLE_UPSTREAM_RE.test(turnErr)) {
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
        this._releaseSessionProbe(sessionId);
      } else if (finalWaitResult.status !== 'running') {
        this._releaseSessionProbe(sessionId);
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
  async respondInput(sessionId, { decision = '', reply = '', requestId = '', wait = false, timeoutMs = 120000, caller = '' } = {}) {
    if (this.inFlightApprovals.has(sessionId)) {
      throw Object.assign(
        new Error(`Session "${sessionId}" already has an approval response in flight`),
        { statusCode: 409, code: 'APPROVAL_IN_PROGRESS' },
      );
    }
    this.inFlightApprovals.add(sessionId);
    try {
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
      const currentReqId = String(pending?.requestId || pending?.id || pending?.approvalId || '').trim();
      const requestedId = String(requestId || '').trim();

      if (isApprove || isDeny) {
        if (!pending) {
          throw Object.assign(
            new Error(`Session "${sessionId}" has no pending approval request (may already be resolved or stale)`),
            { statusCode: 409, code: 'APPROVAL_NOT_PENDING' },
          );
        }
        if (requestedId && currentReqId && requestedId !== currentReqId) {
          throw Object.assign(
            new Error(`Approval requestId mismatch: requested "${requestedId}", current pending is "${currentReqId}"`),
            { statusCode: 409, code: 'APPROVAL_STALE_REQUEST_ID' },
          );
        }
      }

      const targetReqId = requestedId || currentReqId;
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

        // Refuse to fake-approve via chat prompt injection when host lacks native approval API
        if (!handledVia) {
          throw Object.assign(
            new Error('当前宿主环境不支持原生远程审批 API，已拒绝通过文本消息伪造批准；请直接在 DSH Desktop 界面完成审批。'),
            { statusCode: 409, code: 'APPROVAL_API_UNAVAILABLE' },
          );
        }
      }

      // 2. Pure text reply (non-approval question response)
      if (!handledVia) {
        if (sessionController && typeof sessionController.respondInput === 'function') {
          await sessionController.respondInput({
            sessionId,
            requestId: targetReqId,
            text: cleanReply,
            decision: normDecision || 'reply',
          });
          handledVia = 'sessionController.respondInput';
        } else {
          await this.sendPromptContentToSession(sessionId, [{ type: 'text', text: cleanReply }], `resp_${randomUUID()}`, 'queue');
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
          awaitingApprovalSince: '',
          lastAfterSeq: state.cursor,
          lastActivityAt: new Date().toISOString(),
        });
      }

      this.emitSessionEvent(sessionId, {
        type: 'approval-response',
        decision: normDecision || 'reply',
        caller: String(caller || ''),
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
        requestId: targetReqId,
        reply: cleanReply,
        handledVia,
        ...(waitResult ? { waitResult } : {}),
      };
    } finally {
      this.inFlightApprovals.delete(sessionId);
    }
  }

  _releaseSessionProbe(sessionId) {
    const held = this.activeProbeTokens.get(sessionId);
    if (!held) return false;
    this.activeProbeTokens.delete(sessionId);
    return this.circuitBreaker.releaseProbe(held.modelKey, held.token);
  }

  async waitForSession(sessionId, options = {}) {
    // Share ONE active monitor loop per sessionId across concurrent clients so autoContinue
    // nudges and verifyCommand never execute twice; each subscriber keeps its own timeout/abort.
    const existingMonitor = this.activeMonitors.get(sessionId);
    if (existingMonitor && !options._internalMonitor) {
      const subTimeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 180000, 1000), 300000);
      const subSignal = options.signal || null;
      const startCursor = Number.isSafeInteger(options.afterSeq) ? options.afterSeq : -1;
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = (fn, val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (subSignal) subSignal.removeEventListener('abort', onAbort);
          fn(val);
        };
        const onAbort = () => done(resolve, {
          sessionId,
          reason: 'client-aborted',
          status: 'running',
          cursor: startCursor,
          aborted: true,
          sharedMonitor: true,
        });
        const timer = setTimeout(() => done(resolve, {
          sessionId,
          reason: 'timeout',
          status: 'running',
          cursor: startCursor,
          timedOut: true,
          sharedMonitor: true,
        }), subTimeoutMs);
        timer.unref?.();
        if (subSignal) {
          if (subSignal.aborted) {
            onAbort();
            return;
          }
          subSignal.addEventListener('abort', onAbort, { once: true });
        }
        existingMonitor.promise.then(
          (res) => done(resolve, { ...res, sharedMonitor: true }),
          (err) => done(reject, err),
        );
      });
    }

    const monitorPromise = this._runSingleWaitLoop(sessionId, options);
    this.activeMonitors.set(sessionId, { promise: monitorPromise, startedAt: Date.now() });
    try {
      return await monitorPromise;
    } finally {
      if (this.activeMonitors.get(sessionId)?.promise === monitorPromise) {
        this.activeMonitors.delete(sessionId);
      }
    }
  }

  async _runSingleWaitLoop(sessionId, options = {}) {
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
    const fastVerifyCommand = typeof options.fastVerifyCommand === 'string'
      ? options.fastVerifyCommand.trim()
      : (existing?.fastVerifyCommand || '');
    const fullVerifyCommand = typeof options.fullVerifyCommand === 'string'
      ? options.fullVerifyCommand.trim()
      : (existing?.fullVerifyCommand || '');
    const safetyGlobs = options.blockedPathGlobs !== undefined
      ? normalizeSafetyGlobs(options.blockedPathGlobs)
      : (existing?.blockedPathGlobs || this.store.config.blockedPathGlobs || []);
    const safetyMaxFiles = options.maxChangedFiles !== undefined
      ? Math.max(0, Math.floor(Number(options.maxChangedFiles) || 0))
      : (existing?.maxChangedFiles ?? this.store.config.maxChangedFiles ?? 0);
    const safetyMode = (options.safetyMode === 'block' || options.safetyMode === 'warn')
      ? options.safetyMode
      : (existing?.safetyMode || this.store.config.safetyMode || 'warn');
    const safetyEnabled = Boolean(this.store.config.safetyGuardEnabled) || safetyGlobs.length > 0 || safetyMaxFiles > 0;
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
    let verifyRuns = 0;
    let verifyBounces = existing?.verifyBounces || 0;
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
          this._recordPhase(sessionId, 'waiting_input', '等待审批或输入');
          this.emitSessionEvent(sessionId, {
            type: 'input-required',
            pendingInput: state?.pendingInput || null,
            summary: '任务暂停，等待审批或输入',
          });
          this.notify(
            'DSH 指挥中心 · 需要确认',
            `任务「${existing?.title || sessionId}」暂停等待审批或输入，可在面板或通过 dsh_respond_input 远程批复。`,
            `input:${sessionId}`,
            'input-required',
            { sessionId, status: 'input-required', project: existing?.cwd || '' },
          );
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
        if (turnErr && RECOVERABLE_UPSTREAM_RE.test(turnErr)) {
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
            const curTaskForTurn = this.store.getTask(sessionId);
            this.store.upsertTask({
              sessionId,
              status: 'running',
              autoContinueCount,
              turns: (curTaskForTurn?.turns || 1) + 1,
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

        // Auto-Verify Gate (supports tiered fastVerifyCommand -> fullVerifyCommand, or legacy verifyCommand)
        const curTask = this.store.getTask(sessionId);
        const verifyStages = [];
        if (fastVerifyCommand) verifyStages.push({ tier: 'fast', command: fastVerifyCommand });
        if (fullVerifyCommand) verifyStages.push({ tier: 'full', command: fullVerifyCommand });
        if (verifyStages.length === 0 && verifyCommand) verifyStages.push({ tier: 'default', command: verifyCommand });

        if (verifyStages.length > 0 && curTask?.cwd && this.store.config.autoVerifyEnabled !== false) {
          this.activeVerifySessions.add(sessionId);
          this._recordPhase(sessionId, 'verifying', verifyStages.map((s) => s.tier).join('→'));
          let vRes = null;
          let failedTier = '';
          const stageResults = [];
          try {
            for (const stage of verifyStages) {
              const label = stage.tier === 'fast' ? '快速验收' : (stage.tier === 'full' ? '完整验收' : '自动验收');
              this.emitSessionEvent(sessionId, {
                type: 'verify-start',
                tier: stage.tier,
                command: stage.command,
                summary: `开始${label}：${stage.command}`,
              });
              const r = await runVerifyCommand(stage.command, curTask.cwd, verifyTimeoutSec);
              stageResults.push({ tier: stage.tier, ...r });
              vRes = r;
              this.emitSessionEvent(sessionId, {
                type: 'verify-end',
                tier: stage.tier,
                passed: r.passed,
                exitCode: r.exitCode,
                durationMs: r.durationMs,
                summary: r.passed
                  ? `${label}通过 (${(r.durationMs / 1000).toFixed(1)}s)`
                  : `${label}失败 (exit ${r.exitCode})`,
              });
              if (!r.passed) {
                failedTier = stage.tier;
                break;
              }
            }
          } finally {
            this.activeVerifySessions.delete(sessionId);
          }
          verifyRuns += 1;
          verifyResult = { ...vRes, attempts: verifyRuns, ...(stageResults.length > 1 || failedTier ? { stages: stageResults, failedTier } : {}) };
          this.store.upsertTask({ sessionId, verifyResult, verifyBounces });

          if (vRes.passed) {
            this.store.recordMetric({ verifyPassed: 1 });
          } else {
            this.store.recordMetric({ verifyFailed: 1 });
            if (verifyBounces < maxVerifyRetries && (deadlineAt - Date.now()) > 15000) {
              verifyBounces += 1;
              this._recordPhase(sessionId, 'rework', `验收未通过(${failedTier || 'default'})，打回 #${verifyBounces}`, true);
              const reasoningTarget = options.profile?.roleModels?.reasoning || this.store.config.roleModels?.reasoning;
              if (this.store.config.autoEscalateOnRetry !== false && reasoningTarget) {
                const escCandidates = [reasoningTarget, ...(this.store.config.fallbackModels || [])].filter(Boolean);
                const { ordered: orderedEsc } = this.circuitBreaker.orderCandidates(escCandidates);
                let escTarget = null;
                let escProbeToken = '';
                for (const cand of orderedEsc) {
                  const p = this.circuitBreaker.acquireProbeWithToken(toModelKey(cand));
                  if (p.acquired) {
                    escTarget = cand;
                    escProbeToken = p.token;
                    break;
                  }
                }
                if (escTarget) {
                  const escKey = toModelKey(escTarget);
                  try {
                    const esc = await this.applyModelToSession(sessionId, escTarget);
                    if (esc) {
                      this.store.upsertTask({ sessionId, model: esc, escalatedModel: true });
                    }
                  } catch (escErr) {
                    this.circuitBreaker.recordFailure(escKey, escErr instanceof Error ? escErr.message : String(escErr), this.store.config.modelCooldownSec ?? 240);
                  } finally {
                    if (escProbeToken) this.circuitBreaker.releaseProbe(escKey, escProbeToken);
                  }
                }
              }
              this.logger?.info?.(`[dsh-commander] verify gate failed (retry ${verifyBounces}/${maxVerifyRetries}) on ${sessionId}; bouncing error log back to DSH`);
              currentAfterSeq = state?.cursor ?? currentAfterSeq;
              this.store.upsertTask({
                sessionId,
                status: 'running',
                verifyBounces,
                lastAfterSeq: currentAfterSeq,
                turns: (this.store.getTask(sessionId)?.turns || 1) + 1,
              });
              const bouncePrompt = buildVerifyFailureFollowup(vRes, verifyBounces, maxVerifyRetries);
              await this.sendPromptContentToSession(
                sessionId,
                [{ type: 'text', text: bouncePrompt }],
                `verify_${randomUUID()}`,
                'queue',
              );
              continue;
            }
            stopReason = 'verify-failed';
            this.notify(
              'DSH 指挥中心 · 自动验收未通过',
              `任务「${curTask.title || sessionId}」验收命令失败（退出码 ${vRes.exitCode}），已交由指挥 AI 介入。`,
              `verify:${sessionId}`,
              'verify-failed',
              { sessionId, status: 'verify-failed', project: curTask.cwd || '', exitCode: vRes.exitCode },
            );
            break;
          }
        }

        // Safety Guard check (forbidden path globs / maxChangedFiles)
        if (safetyEnabled && curTask?.cwd) {
          let preChanges = null;
          try {
            preChanges = computeChanges(curTask.cwd, sessionId, this.store.checkpointsDir);
          } catch { preChanges = null; }
          if (preChanges?.available) {
            const safetyRes = evaluateChangeSafety(preChanges, {
              enabled: true,
              mode: safetyMode,
              blockedPathGlobs: safetyGlobs,
              maxChangedFiles: safetyMaxFiles,
            });
            this.store.patchTaskInPlace(sessionId, { safetyResult: safetyRes });
            if (!safetyRes.ok) {
              this.emitSessionEvent(sessionId, {
                type: 'safety-violation',
                mode: safetyRes.mode,
                summary: safetyRes.violations.join('；'),
              });
              if (safetyRes.blocked && verifyBounces < maxVerifyRetries && (deadlineAt - Date.now()) > 15000) {
                verifyBounces += 1;
                this._recordPhase(sessionId, 'rework', '安全护栏拦截，打回修正', true);
                currentAfterSeq = state?.cursor ?? currentAfterSeq;
                this.store.upsertTask({
                  sessionId,
                  status: 'running',
                  verifyBounces,
                  lastAfterSeq: currentAfterSeq,
                  turns: (this.store.getTask(sessionId)?.turns || 1) + 1,
                });
                await this.sendPromptContentToSession(
                  sessionId,
                  [{ type: 'text', text: buildSafetyFailureFollowup(safetyRes) }],
                  `safety_${randomUUID()}`,
                  'queue',
                );
                continue;
              }
              if (safetyRes.blocked) {
                stopReason = 'safety-blocked';
                this.notify(
                  'DSH 指挥中心 · 安全护栏拦截',
                  `任务「${curTask.title || sessionId}」：${safetyRes.violations.join('；')}`,
                  `safety:${sessionId}`,
                  'verify-failed',
                  { sessionId, status: 'safety-blocked', project: curTask.cwd || '' },
                );
              }
            }
          }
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
    if (status !== 'running') {
      this.store.clearTaskActive?.(sessionId);
      this._releaseSessionProbe(sessionId);
      this.store.finalizeIdempotencyForSession?.(
        sessionId,
        status === 'error' ? 'failed' : (status === 'cancelled' ? 'cancelled' : (verifyResult && !verifyResult.passed ? 'failed' : 'completed')),
        stopReason !== 'settled' ? stopReason : '',
      );
    }
    const finalSafety = changes?.available && safetyEnabled
      ? evaluateChangeSafety(changes, {
        enabled: true,
        mode: safetyMode,
        blockedPathGlobs: safetyGlobs,
        maxChangedFiles: safetyMaxFiles,
      })
      : (latestTask?.safetyResult || null);

    if (latestTask) {
      const mKey = toModelKey(latestTask.model);
      const terminalPhase = status === 'budget-tripped'
        ? 'budget_tripped'
        : (status === 'input-required'
          ? 'waiting_input'
          : (status === 'error'
            ? 'error'
            : (this.cancelledSessions.has(sessionId) ? 'cancelled' : 'done')));
      if (status !== 'running') {
        this._recordPhase(sessionId, terminalPhase, stopReason !== 'settled' ? stopReason : '');
      }
      if (status === 'idle' && !stoppedEarly && (!verifyResult || verifyResult.passed) && !finalSafety?.blocked) {
        this.store.recordMetric({
          succeeded: 1,
          durationSec: fullState?.liveProgress?.elapsedSec || 0,
          modelKey: mKey,
          projectKey: latestTask.cwd || latestTask.workspaceId || latestTask.title || '',
          immediate: true,
        });
        this.notify(
          'DSH 指挥中心 · 任务已完成',
          `「${latestTask.title || sessionId}」已完工${changes?.totalChanged ? `（改动 ${changes.totalChanged} 个文件）` : ''}，等待验收。`,
          `done:${sessionId}`,
          'task-completed',
          { sessionId, status: 'idle', project: latestTask.cwd || '', totalChanged: changes?.totalChanged || 0 },
        );
      }

      const refreshedForTimeline = this.store.getTask(sessionId);
      const timeline = refreshedForTimeline?.timeline || latestTask.timeline || [];
      this.store.upsertTask({
        sessionId,
        status,
        pendingInput: status === 'input-required' ? (state?.pendingInput || { pending: true }) : null,
        awaitingApprovalSince: status === 'input-required'
          ? (refreshedForTimeline?.awaitingApprovalSince || new Date().toISOString())
          : '',
        autoContinueCount,
        stoppedEarly,
        stopReason,
        budgetTripped,
        budgetTripReason,
        verifyResult: verifyResult || latestTask.verifyResult,
        safetyResult: finalSafety,
        timeline,
        timelineSummary: summarizeTimeline(timeline, { isTerminal: status !== 'running' }),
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
      safetyResult: finalSafety,
      needsImmediateAction: stoppedEarly || status === 'input-required' || budgetTripped || (verifyResult && !verifyResult.passed) || Boolean(finalSafety?.blocked),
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
    if (this.isSessionManaged(sessionId) || this.cancelledSessions.has(sessionId)) return false;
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
      if (turnErr && RECOVERABLE_UPSTREAM_RE.test(turnErr)) {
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
      const hasDoneMarkerInTurn = assistantMsgs.some((m) => hasDoneMarker(String(m.text || '')));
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
    this.store.clearTaskActive?.(sessionId);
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
    this.store.clearTaskActive?.(sessionId);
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
        this.store.clearTaskActive?.(sid);
        deleteCheckpoint(sid, this.store.checkpointsDir);
        this.cleanupSessionMemory(sid);
        deletedIds.push(sid);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // If session is already absent from DSH Desktop, still clean up local commander records & checkpoint
        if (/not found|does not exist|missing|404/i.test(msg)) {
          this.store.deleteTask(sid);
          this.store.clearTaskActive?.(sid);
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

      const approvalWaitSec = (liveStatus === 'input-required' && t.awaitingApprovalSince)
        ? Math.max(0, Math.round((now - Date.parse(t.awaitingApprovalSince)) / 1000))
        : 0;
      const approvalTimeoutSec = Math.max(60, Number(this.store.config.approvalTimeoutSec) || 600);
      const approvalTimedOut = liveStatus === 'input-required' && approvalWaitSec >= approvalTimeoutSec;

      return {
        ...t,
        status: liveStatus,
        elapsedSec,
        lastActivityAgoSec,
        isStalled,
        approvalWaitSec,
        approvalTimedOut,
      };
    });

    if (changed) this.store.scheduleTasksPersist(600);
    return tasks;
  }

  /**
   * Explicit cross-client task handoff (`ownerClient` transfer with optimistic `expectedOwner` CAS).
   * Returns a structured handoff packet so the receiving AI resumes with full context without re-dispatching.
   */
  handoffTask(sessionId, { expectedOwner = '', fromClient = '', toClient = '', reason = '', note = '', force = false } = {}) {
    const task = this.store.getTask(sessionId);
    if (!task) {
      throw Object.assign(new Error(`Task "${sessionId}" not found`), { statusCode: 404, code: 'TASK_NOT_FOUND' });
    }
    const targetOwner = String(toClient || '').trim();
    if (!targetOwner) {
      throw Object.assign(new Error('toClient is required for handoff'), { statusCode: 400 });
    }
    const currentOwner = String(task.ownerClient || '').trim();
    const expected = String(expectedOwner || fromClient || '').trim();
    if (!force && expected && currentOwner && currentOwner !== expected) {
      throw Object.assign(
        new Error(`Handoff conflict: current owner is "${currentOwner}", expected "${expected}"`),
        { statusCode: 409, code: 'HANDOFF_CONFLICT' },
      );
    }
    const prevSeq = Number(task.handoffSeq) || 0;
    const nextSeq = prevSeq + 1;
    const observers = new Set(Array.isArray(task.observerClients) ? task.observerClients : []);
    if (currentOwner && currentOwner !== targetOwner) observers.add(currentOwner);
    if (fromClient && fromClient !== targetOwner) observers.add(fromClient);
    observers.delete(targetOwner);

    const handoffRecord = {
      handoffSeq: nextSeq,
      fromClient: currentOwner || fromClient || 'unowned',
      toClient: targetOwner,
      reason: String(reason || '').slice(0, 300),
      note: String(note || '').slice(0, 1000),
      at: new Date().toISOString(),
    };
    const updated = this.store.upsertTask({
      sessionId,
      ownerClient: targetOwner,
      handoffSeq: nextSeq,
      observerClients: [...observers],
      lastHandoff: handoffRecord,
    });
    this.emitSessionEvent(sessionId, {
      type: 'handoff',
      summary: `任务所有权移交：${handoffRecord.fromClient} -> ${targetOwner} (#${nextSeq})`,
      ...handoffRecord,
    });

    const nextAction = updated.status === 'input-required'
      ? 'respond_input'
      : (updated.status === 'running'
        ? 'wait_and_monitor'
        : (updated.verifyResult && !updated.verifyResult.passed
          ? 'fix_verify_failure'
          : 'review_diff_and_verify'));

    return {
      ok: true,
      sessionId,
      handoff: handoffRecord,
      packet: {
        sessionId,
        title: updated.title || '',
        cwd: updated.cwd || '',
        status: updated.status,
        ownerClient: updated.ownerClient,
        observerClients: updated.observerClients || [],
        handoffSeq: nextSeq,
        model: updated.model || null,
        pendingInput: updated.pendingInput || null,
        verifyResult: updated.verifyResult || null,
        changesSummary: updated.changesSummary || null,
        lastSummary: updated.lastSummary || '',
        lastError: updated.lastError || '',
        nextAction,
      },
    };
  }

  _matchReadonlyProject(task, allowedProjects) {
    if (!Array.isArray(allowedProjects) || allowedProjects.length === 0) return null;
    const cwd = String(task?.cwd || '').replace(/\\/g, '/').toLowerCase();
    const baseName = task?.cwd ? path.basename(task.cwd) : '';
    const title = String(task?.title || '').toLowerCase();
    for (const raw of allowedProjects) {
      const rule = String(raw || '').trim().replace(/\\/g, '/').toLowerCase();
      if (!rule) continue;
      if (cwd && (cwd === rule || cwd.endsWith(`/${rule}`) || cwd.includes(`/${rule}/`) || path.basename(cwd) === rule)) {
        return baseName || raw;
      }
      if (!cwd && title && title.includes(rule)) {
        return String(raw);
      }
    }
    return null;
  }

  _redactTextForReadonly(text, maxLen = 280) {
    let s = String(text || '');
    s = s.replace(/(?:sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|[A-Fa-f0-9]{40,})/g, '[REDACTED]');
    s = s.replace(/[A-Za-z]:\\(?:Users|Windows|Program Files)[^\s"'`)]+/gi, '[LOCAL_PATH]');
    return s.slice(0, maxLen);
  }

  async listReadonlyTasks() {
    const allowed = this.store.config.readonlyAllowedProjects || [];
    const tasks = await this.listTasksWithLiveStatus();
    const out = [];
    for (const t of tasks) {
      const projectLabel = this._matchReadonlyProject(t, allowed);
      if (!projectLabel) continue;
      out.push(this._toReadonlySummary(t, projectLabel));
    }
    return out;
  }

  async getReadonlyTask(sessionId) {
    const allowed = this.store.config.readonlyAllowedProjects || [];
    const tasks = await this.listTasksWithLiveStatus();
    const t = tasks.find((x) => x.sessionId === sessionId);
    if (!t) {
      throw Object.assign(new Error(`Task "${sessionId}" not found or not authorized`), { statusCode: 404, code: 'READONLY_TASK_NOT_FOUND' });
    }
    const projectLabel = this._matchReadonlyProject(t, allowed);
    if (!projectLabel) {
      throw Object.assign(new Error(`Task "${sessionId}" is not in readonlyAllowedProjects`), { statusCode: 403, code: 'READONLY_PROJECT_DENIED' });
    }
    return this._toReadonlySummary(t, projectLabel);
  }

  _toReadonlySummary(t, projectLabel) {
    return {
      sessionId: t.sessionId,
      project: projectLabel,
      title: this._redactTextForReadonly(t.title || '', 120),
      status: t.status,
      elapsedSec: t.elapsedSec || 0,
      lastActivityAgoSec: t.lastActivityAgoSec || 0,
      isStalled: Boolean(t.isStalled),
      needsApproval: t.status === 'input-required',
      approvalWaitSec: t.approvalWaitSec || 0,
      verifyPassed: t.verifyResult ? Boolean(t.verifyResult.passed) : null,
      verifySummary: t.verifyResult
        ? this._redactTextForReadonly(t.verifyResult.summary || (t.verifyResult.passed ? 'passed' : `exit ${t.verifyResult.exitCode}`), 200)
        : '',
      totalChangedFiles: t.changesSummary?.totalChanged || 0,
      summary: this._redactTextForReadonly(t.lastSummary || '', 260),
      updatedAt: t.updatedAt || t.lastActivityAt || '',
    };
  }
}

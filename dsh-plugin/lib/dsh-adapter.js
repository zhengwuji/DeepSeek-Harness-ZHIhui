import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeChanges, createCheckpoint, rollbackCheckpoint } from './checkpoint.js';
import { sendDesktopNotification } from './notifier.js';
import { buildVerifyFailureFollowup, runVerifyCommand } from './verify-gate.js';

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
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
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'tool_use' || block.type === 'tool-call') {
      const name = block.name || block.toolName || 'tool';
      parts.push(`[ToolCall: ${name}]`);
    } else if (block.type === 'tool_result' || block.type === 'tool-result') {
      const isErr = block.isError || block.is_error;
      if (isErr) {
        const errText = typeof block.content === 'string'
          ? block.content.slice(0, 400)
          : extractTextFromContent(block.content).slice(0, 400);
        parts.push(`[ToolError: ${errText}]`);
      }
    }
  }
  return parts.join('\n').trim();
}

function summarizeAssistantRecords(records) {
  if (!Array.isArray(records) || records.length === 0) return '';
  const items = [];
  for (const rec of records) {
    const ev = rec?.event ?? rec;
    const msg = ev?.data?.message ?? ev?.message ?? ev?.data ?? ev;
    const text = extractTextFromContent(msg?.content ?? msg?.text);
    if (text) {
      items.push({ seq: ev?.seq, text });
    }
  }
  if (items.length >= 2 && Number.isFinite(items[0].seq) && Number.isFinite(items[items.length - 1].seq)) {
    if (items[0].seq > items[items.length - 1].seq) {
      items.reverse();
    }
  }
  return items.map((i) => i.text).join('\n\n').trim();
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
        throw Object.assign(new Error(`Image exceeds 8MB limit: ${filePath}`), { statusCode: 400 });
      }
      const ext = path.extname(filePath).toLowerCase();
      const mediaType = EXT_TO_MIME[ext];
      if (!mediaType) {
        throw Object.assign(new Error(`Unsupported image extension "${ext}" (use png/jpg/jpeg/webp/gif)`), { statusCode: 400 });
      }
      const data = fs.readFileSync(filePath).toString('base64');
      loaded.push({
        type: 'image',
        data,
        mediaType,
        name: path.basename(filePath),
        sourcePath: filePath,
      });
    } else if (item && typeof item === 'object' && typeof item.data === 'string' && typeof item.mediaType === 'string') {
      loaded.push({
        type: 'image',
        data: item.data,
        mediaType: item.mediaType,
        name: typeof item.name === 'string' ? item.name : 'image.png',
        sourcePath: typeof item.path === 'string' ? item.path : '',
      });
    }
  }
  return loaded;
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
    // Concurrency & per-workspace serial locking
    this.activeExecCount = 0;
    this.globalWaitQueue = [];
    this.workspaceLocks = new Map(); // normalizedCwd -> Promise tail
    this.queuedCount = 0;
  }

  recordSessionError(sessionId, message) {
    if (!sessionId) return;
    this.recentSessionErrors.set(sessionId, {
      time: Date.now(),
      message: String(message || 'Unknown error'),
    });
  }

  notify(title, body) {
    void sendDesktopNotification({
      title,
      body,
      silent: !this.store.config.notifySound,
      enabled: Boolean(this.store.config.desktopNotificationsEnabled),
      logger: this.logger,
    });
  }

  async testNotification() {
    return await sendDesktopNotification({
      title: 'DSH 远程指挥中心',
      body: '桌面提醒测试成功（仅后台横幅提示，绝不抢占鼠标与当前窗口焦点）。',
      silent: !this.store.config.notifySound,
      enabled: true,
      logger: this.logger,
    });
  }

  getConcurrencyStatus() {
    return {
      active: this.activeExecCount,
      queued: this.queuedCount,
      maxConcurrent: this.store.config.maxConcurrentTasks || 3,
      workspaceSerialLock: this.store.config.workspaceSerialLock !== false,
      lockedWorkspaces: this.workspaceLocks.size,
    };
  }

  async withExecutionSlot(cwdKey, fn) {
    const useWsLock = Boolean(cwdKey && this.store.config.workspaceSerialLock !== false);
    const maxConc = Math.max(1, Number(this.store.config.maxConcurrentTasks) || 3);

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

    const prevTail = this.workspaceLocks.get(cwdKey) || Promise.resolve();
    let releaseWs;
    const myGate = new Promise((resolve) => { releaseWs = resolve; });
    const nextTail = prevTail.catch(() => {}).then(() => myGate);
    this.workspaceLocks.set(cwdKey, nextTail);

    const hadPrior = this.workspaceLocks.has(cwdKey) && prevTail !== Promise.resolve();
    if (hadPrior) this.queuedCount += 1;
    await prevTail.catch(() => {});
    if (hadPrior) this.queuedCount = Math.max(0, this.queuedCount - 1);

    try {
      return await runWithGlobal();
    } finally {
      releaseWs();
      if (this.workspaceLocks.get(cwdKey) === nextTail) {
        this.workspaceLocks.delete(cwdKey);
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
    const role = typeof options.role === 'string' ? options.role.trim().toLowerCase() : '';
    if (role && cfg.roleModels?.[role]) {
      return {
        source: `role-${role}`,
        ...cfg.roleModels[role],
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
    // Auto-switch to vision role model when images are attached and primary doesn't support images
    if (
      !override
      && options.hasImages
      && this.store.config.autoVisionSwitch !== false
      && this.store.config.roleModels?.vision
      && primary
    ) {
      const primaryVision = await this.modelSupportsImages(primary);
      if (!primaryVision) {
        primary = {
          source: 'role-vision-auto',
          ...this.store.config.roleModels.vision,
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
    return chain;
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
      if (w) return { workspaceId: w.id, cwd: w.path, workspaceTitle: w.title };
      throw Object.assign(new Error(`Workspace "${workspaceId}" not found`), { statusCode: 404 });
    }
    if (cwd) {
      const targetNorm = normalizeWinPath(cwd);
      const all = this.listWorkspaces();
      const matched = all.find((w) => normalizeWinPath(w.path) === targetNorm);
      if (matched) return { workspaceId: matched.id, cwd: matched.path, workspaceTitle: matched.title };
      return { workspaceId: undefined, cwd: path.resolve(cwd), workspaceTitle: path.basename(path.resolve(cwd)) };
    }
    if (this.store.config.defaultWorkspaceId) {
      const w = workspaceRegistry?.get?.(this.store.config.defaultWorkspaceId);
      if (w) return { workspaceId: w.id, cwd: w.path, workspaceTitle: w.title };
    }
    const first = this.listWorkspaces()[0];
    if (first) return { workspaceId: first.id, cwd: first.path, workspaceTitle: first.title };
    return { workspaceId: undefined, cwd: process.cwd(), workspaceTitle: path.basename(process.cwd()) };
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
    const totalTokens = (Number(task.inputTokens) || 0) + (Number(task.outputTokens) || 0);
    if (cfg.maxTaskTokens > 0 && totalTokens > cfg.maxTaskTokens) {
      return { tripped: true, reason: `token-budget-exceeded (${totalTokens} > ${cfg.maxTaskTokens})` };
    }
    if (cfg.maxTaskTurns > 0 && (Number(task.turns) || 0) > cfg.maxTaskTurns) {
      return { tripped: true, reason: `turn-budget-exceeded (${task.turns} > ${cfg.maxTaskTurns})` };
    }
    const startedMs = task.startedAt ? Date.parse(task.startedAt) : Date.now();
    const elapsedMin = (Date.now() - startedMs) / 60000;
    if (cfg.maxTaskDurationMin > 0 && elapsedMin > cfg.maxTaskDurationMin) {
      return { tripped: true, reason: `duration-budget-exceeded (${elapsedMin.toFixed(1)}m > ${cfg.maxTaskDurationMin}m)` };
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
    this.store.recordMetric({ budgetTripped: 1, failed: 1 });
    this.notify('DSH 指挥中心 · 触发预算熔断', `任务「${task?.title || sessionId}」已自动暂停：${check.reason}`);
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

    return {
      sessionId,
      cursor: state?.cursor ?? -1,
      active: Boolean(state?.active),
      running,
      pendingInput: state?.pendingInput ?? null,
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
          for (let i = events.length - 1; i >= 0; i--) {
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

  async dispatchBatch(params) {
    const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
    if (rawTasks.length === 0) {
      throw Object.assign(new Error('tasks must be a non-empty array'), { statusCode: 400 });
    }
    if (rawTasks.length > 10) {
      throw Object.assign(new Error('Maximum 10 tasks per batch'), { statusCode: 400 });
    }
    const wait = params?.wait !== false;
    const settled = await Promise.all(
      rawTasks.map(async (item, index) => {
        try {
          const res = await this.dispatchTask({ ...item, wait: item.wait ?? wait });
          return { index, ok: true, ...res };
        } catch (err) {
          return {
            index,
            ok: false,
            title: item?.title || `task-${index + 1}`,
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
      concurrency: this.getConcurrencyStatus(),
      results: settled,
    };
  }

  async dispatchTask(params) {
    if (!this.store.config.enabled) {
      throw Object.assign(new Error('DSH Commander is currently disabled in DSH Desktop settings'), { statusCode: 403 });
    }
    const { sessionController } = this.getServices();
    if (!sessionController) {
      throw Object.assign(new Error('DSH sessionController service is unavailable'), { statusCode: 503 });
    }

    const promptText = typeof params.prompt === 'string' ? params.prompt.trim() : '';
    if (!promptText) {
      throw Object.assign(new Error('prompt must be a non-empty string'), { statusCode: 400 });
    }

    // Resolve cwd up-front so per-workspace serial lock protects same-folder edits
    let lockCwdKey = '';
    if (params.cwd) {
      lockCwdKey = normalizeWinPath(params.cwd);
    } else if (params.sessionId) {
      const t = this.store.getTask(params.sessionId);
      if (t?.cwd) lockCwdKey = normalizeWinPath(t.cwd);
    } else if (params.workspaceId) {
      const ws = this.listWorkspaces().find((w) => w.id === params.workspaceId);
      if (ws?.path) lockCwdKey = normalizeWinPath(ws.path);
    }

    return await this.withExecutionSlot(lockCwdKey, () => this._dispatchTaskLocked(params, promptText));
  }

  async _dispatchTaskLocked(params, promptText) {
    const { sessionController } = this.getServices();
    const parsedImages = loadImagesFromParam(params.images);

    let sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    let workspaceMeta = { workspaceId: undefined, cwd: '', workspaceTitle: '' };
    let createdNew = false;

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

      if (params.title && typeof params.title === 'string' && params.title.trim()) {
        try {
          await sessionController.rename({ sessionId, title: params.title.trim().slice(0, 120) });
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
        };
      }
    }

    this.cancelledSessions.delete(sessionId);

    // Pre-task checkpoint for new tasks
    let checkpoint = null;
    if (createdNew && this.store.config.autoCheckpoint && workspaceMeta.cwd) {
      try {
        checkpoint = createCheckpoint(workspaceMeta.cwd, sessionId, this.store.checkpointsDir);
      } catch (err) {
        this.logger?.warn?.(`[dsh-commander] checkpoint creation failed: ${String(err)}`);
      }
    }

    // Apply permission preset
    const requestedPreset = params.permissionPreset || (createdNew ? this.store.config.permissionPreset : '');
    let appliedPreset = '';
    if (requestedPreset) {
      appliedPreset = await this.applyPermissionToSession(sessionId, requestedPreset);
    }

    // Resolve verifyCommand
    const existingPre = this.store.getTask(sessionId);
    const verifyCommand = typeof params.verifyCommand === 'string'
      ? params.verifyCommand.trim()
      : (existingPre?.verifyCommand || (this.store.config.autoVerifyEnabled ? this.store.config.defaultVerifyCommand : ''));

    // Auto-escalate to reasoning role model if followup turn >= 2 and configured
    let roleToUse = typeof params.role === 'string' ? params.role.trim().toLowerCase() : '';
    let escalatedModel = false;
    if (
      !createdNew
      && !roleToUse
      && !(params.provider && params.model)
      && this.store.config.autoEscalateOnRetry !== false
      && this.store.config.roleModels?.reasoning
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
    });

    const workerNote = (createdNew && this.store.config.autoAttachWorkerPrompt && this.store.config.workerDeliveryPrompt)
      ? `${this.store.config.workerDeliveryPrompt}\n\n---\n\n`
      : '';
    const basePromptText = `${workerNote}${promptText}`;

    const fallbackHistory = [];
    let appliedModel = null;
    let modelSource = candidateChain[0]?.source || 'dsh-default';
    let imageAttachStatus = parsedImages.length > 0 ? 'attached' : 'none';
    let lastAfterSeq = -1;
    let finalWaitResult = null;
    const shouldWait = Boolean(params.wait);
    const maxAttempts = (shouldWait && candidateChain.length > 1) ? candidateChain.length : 1;

    if (createdNew) {
      const mKey = candidateChain[0] ? `${candidateChain[0].provider}/${candidateChain[0].model}` : '';
      this.store.recordMetric({ dispatches: 1, modelKey: mKey });
    }

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const candidate = candidateChain[attempt] || null;
      if (candidate && (createdNew || modelOverride || roleToUse || attempt > 0)) {
        try {
          appliedModel = await this.applyModelToSession(sessionId, candidate);
          modelSource = candidate.source || modelSource;
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          fallbackHistory.push({
            attempt: attempt + 1,
            model: `${candidate.provider}/${candidate.model}`,
            reason: `model-select-failed: ${errMsg}`,
            at: new Date().toISOString(),
          });
          if (attempt + 1 < maxAttempts) continue;
          this.notify('DSH 指挥中心 · 模型全部失败', `任务「${params.title || sessionId}」主/备模型均不可用：${errMsg.slice(0, 120)}`);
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
      const mergedFallbacks = [
        ...(existingTask?.fallbackHistory || []),
        ...fallbackHistory,
      ].slice(-10);

      this.store.upsertTask({
        sessionId,
        title: (params.title && params.title.trim()) || existingTask?.title || promptText.slice(0, 60),
        workspaceId: workspaceMeta.workspaceId ?? existingTask?.workspaceId ?? '',
        workspaceTitle: workspaceMeta.workspaceTitle || existingTask?.workspaceTitle || '',
        cwd: workspaceMeta.cwd || existingTask?.cwd || '',
        model: appliedModel || stateBefore.model || candidate,
        modelSource,
        escalatedModel: escalatedModel || Boolean(existingTask?.escalatedModel),
        permissionPreset: appliedPreset || existingTask?.permissionPreset || '',
        verifyCommand,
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
        lastError: '',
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
        if (attempt + 1 < maxAttempts && RECOVERABLE_ERROR_RE.test(errMsg)) {
          fallbackHistory.push({
            attempt: attempt + 1,
            model: candidate ? `${candidate.provider}/${candidate.model}` : 'default',
            reason: errMsg.slice(0, 300),
            at: new Date().toISOString(),
          });
          this.logger?.warn?.(`[dsh-commander] prompt error on attempt ${attempt + 1}, switching to fallback model: ${errMsg}`);
          continue;
        }
        throw err;
      }

      if (!shouldWait) {
        return {
          sessionId,
          createdNew,
          accepted: true,
          afterSeq: lastAfterSeq,
          model: appliedModel || stateBefore.model || candidate,
          modelSource,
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
          maxVerifyRetries: params.maxVerifyRetries,
        });
      } finally {
        this.activeWaitSessions.delete(sessionId);
      }

      if (attempt + 1 < maxAttempts && finalWaitResult.status === 'idle' && !finalWaitResult.assistantText && !finalWaitResult.budgetTripped) {
        const turnErr = await this.inspectTurnErrorAfterSeq(sessionId, lastAfterSeq);
        if (turnErr && RECOVERABLE_ERROR_RE.test(turnErr)) {
          fallbackHistory.push({
            attempt: attempt + 1,
            model: candidate ? `${candidate.provider}/${candidate.model}` : 'default',
            reason: turnErr.slice(0, 300),
            at: new Date().toISOString(),
          });
          this.logger?.warn?.(`[dsh-commander] recoverable turn error (${turnErr.slice(0, 120)}), auto-switching to fallback #${attempt + 1}`);
          continue;
        }
      }
      break;
    }

    const updatedTask = this.store.getTask(sessionId);
    return {
      sessionId,
      createdNew,
      afterSeq: lastAfterSeq,
      model: updatedTask?.model || appliedModel,
      modelSource,
      escalatedModel: Boolean(updatedTask?.escalatedModel),
      permissionPreset: updatedTask?.permissionPreset || appliedPreset,
      workspace: workspaceMeta,
      checkpoint: updatedTask?.checkpoint || checkpoint,
      imageAttachStatus,
      imagesAttached: imageAttachStatus === 'attached' ? parsedImages.length : 0,
      fallbackHistory,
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
    const maxVerifyRetries = Number.isFinite(Number(options.maxVerifyRetries))
      ? Math.max(0, Math.min(5, Number(options.maxVerifyRetries)))
      : (this.store.config.maxVerifyRetries ?? 2);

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
    let verifyAttempt = 0;
    let budgetTripped = false;
    let budgetTripReason = '';

    this.activeWaitSessions.add(sessionId);
    try {
      for (;;) {
        const remainingMs = Math.max(1000, deadlineAt - Date.now());
        const ac = new AbortController();
        let res;
        try {
          res = await sessionController.wait({
            sessionId,
            afterSeq: currentAfterSeq,
            timeoutMs: remainingMs,
            maxMessages,
          }, ac.signal);
        } catch (err) {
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
        }

        reason = res?.reason || 'idle';
        state = res?.state || (await this.readSessionState(sessionId).catch(() => null));
        records = res?.output?.records ?? res?.messages ?? res?.records ?? [];
        assistantText = summarizeAssistantRecords(records);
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
          this.notify('DSH 指挥中心 · 需要确认', `任务「${existing?.title || sessionId}」暂停等待审批或输入。`);
          break;
        }

        if (status !== 'idle' || this.cancelledSessions.has(sessionId)) {
          break;
        }

        // Check premature stop
        const check = detectPrematureStop(assistantText, state?.pendingInput);
        stopReason = check.reason;

        // Don't auto-continue if turn actually failed with recoverable provider error (let fallback handle)
        const turnErr = !assistantText ? await this.inspectTurnErrorAfterSeq(sessionId, currentAfterSeq) : '';
        if (turnErr && RECOVERABLE_ERROR_RE.test(turnErr)) {
          break;
        }

        if (check.premature) {
          if (allowAutoContinue && autoContinueCount < maxContinues && (deadlineAt - Date.now()) > 10000) {
            autoContinueCount += 1;
            this.store.recordMetric({ autoContinues: 1 });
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

        // Auto-Verify Gate: run verifyCommand silently when DSH settles!
        const curTask = this.store.getTask(sessionId);
        if (verifyCommand && curTask?.cwd && this.store.config.autoVerifyEnabled !== false) {
          const vRes = await runVerifyCommand(verifyCommand, curTask.cwd, this.store.config.verifyTimeoutSec || 120);
          verifyAttempt += 1;
          verifyResult = { ...vRes, attempts: verifyAttempt };
          this.store.upsertTask({ sessionId, verifyResult });

          if (vRes.passed) {
            this.store.recordMetric({ verifyPassed: 1 });
            break;
          }
          this.store.recordMetric({ verifyFailed: 1 });

          if (verifyAttempt <= maxVerifyRetries && (deadlineAt - Date.now()) > 15000) {
            // Optional auto-escalation to reasoning model on verify failure
            if (this.store.config.autoEscalateOnRetry !== false && this.store.config.roleModels?.reasoning) {
              try {
                const esc = await this.applyModelToSession(sessionId, this.store.config.roleModels.reasoning);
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
          // Exhausted retries -> mark needsImmediateAction
          stopReason = 'verify-failed';
          this.notify('DSH 指挥中心 · 自动验收未通过', `任务「${curTask.title || sessionId}」验收命令失败（退出码 ${vRes.exitCode}），已交由指挥 AI 介入。`);
          break;
        }

        break;
      }
    } finally {
      this.activeWaitSessions.delete(sessionId);
    }

    // Compute file changes summary when turn settles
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
      const mKey = latestTask.model?.provider && latestTask.model?.model
        ? `${latestTask.model.provider}/${latestTask.model.model}`
        : '';
      if (status === 'idle' && !stoppedEarly && (!verifyResult || verifyResult.passed)) {
        this.store.recordMetric({
          succeeded: 1,
          durationSec: fullState?.liveProgress?.elapsedSec || 0,
          modelKey: mKey,
        });
        this.notify('DSH 指挥中心 · 任务已完成', `「${latestTask.title || sessionId}」已完工${changes?.totalChanged ? `（改动 ${changes.totalChanged} 个文件）` : ''}，等待验收。`);
      }

      this.store.upsertTask({
        sessionId,
        status,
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
    const vRes = await runVerifyCommand(cmd, cwd, this.store.config.verifyTimeoutSec || 120);
    this.store.recordMetric({ verifyPassed: vRes.passed ? 1 : 0, verifyFailed: vRes.passed ? 0 : 1 });
    if (task) {
      this.store.upsertTask({ sessionId, verifyCommand: cmd, verifyResult: { ...vRes, attempts: (task.verifyResult?.attempts || 0) + 1 } });
    }
    return { sessionId, ...vRes };
  }

  getTaskChanges(sessionId) {
    const existing = this.store.getTask(sessionId);
    const changes = computeChanges(existing?.cwd || '', sessionId, this.store.checkpointsDir);
    if (existing && changes.available) {
      this.store.upsertTask({
        sessionId,
        changesSummary: {
          kind: changes.kind,
          canRollback: changes.canRollback,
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

  rollbackTask(sessionId) {
    const result = rollbackCheckpoint(sessionId, this.store.checkpointsDir);
    this.store.recordMetric({ rolledBack: 1 });
    const existing = this.store.getTask(sessionId);
    if (existing) {
      this.store.upsertTask({
        sessionId,
        status: 'rolled-back',
        changesSummary: {
          kind: result.kind,
          canRollback: true,
          totalChanged: 0,
          addedCount: 0,
          modifiedCount: 0,
          deletedCount: 0,
          files: [],
        },
      });
    }
    return { sessionId, ...result };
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
    this.cancelledSessions.delete(sessionId);
    const text = (typeof customPrompt === 'string' && customPrompt.trim())
      ? customPrompt.trim()
      : AUTO_CONTINUE_NUDGE;
    const stateBefore = await this.readSessionState(sessionId);
    const existing = this.store.getTask(sessionId);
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
        lastAfterSeq: stateBefore.cursor,
        turns: (existing.turns || 0) + 1,
      });
    }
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
      const hist = await this.getSessionMessages(sessionId, 4);
      const lastMsg = [...(hist.messages || [])].reverse().find((m) => m.role === 'assistant');
      const check = detectPrematureStop(lastMsg?.text || '', st.pendingInput);
      if (check.doneMarker) {
        this.store.upsertTask({ sessionId, doneMarkerSeen: true, stoppedEarly: false });
        return false;
      }
      if (check.premature && check.reason !== 'input-required') {
        this.logger?.info?.(`[dsh-commander] background watchdog nudging ${sessionId} (${check.reason})`);
        await this.nudgeSession(sessionId);
        return true;
      }
      if (check.premature) {
        this.store.upsertTask({ sessionId, stoppedEarly: true, stopReason: check.reason });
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
    const result = sessionController.cancel({ sessionId });
    const existing = this.store.getTask(sessionId);
    if (existing && existing.status !== 'budget-tripped') {
      this.store.upsertTask({ sessionId, status: 'cancelled' });
    }
    return { sessionId, cancelled: Boolean(result?.accepted ?? true) };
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
          : (['rolled-back', 'budget-tripped', 'cancelled'].includes(t.status) ? t.status : 'idle');
      } else if (t.status === 'running') {
        liveStatus = 'idle';
      }
      if (liveStatus !== t.status && !['cancelled', 'rolled-back', 'budget-tripped'].includes(t.status)) {
        t.status = liveStatus;
        changed = true;
      }
      const startedMs = t.startedAt ? Date.parse(t.startedAt) : Date.parse(t.createdAt || now);
      const lastActMs = t.lastActivityAt ? Date.parse(t.lastActivityAt) : startedMs;
      const endMs = liveStatus === 'running' ? now : Date.parse(t.updatedAt || now);
      const elapsedSec = Math.max(0, Math.round((endMs - startedMs) / 1000));
      const lastActivityAgoSec = Math.max(0, Math.round((now - lastActMs) / 1000));
      const isStalled = liveStatus === 'running' && (now - lastActMs) >= stallMs;

      if (isStalled && !this.stalledNotified.has(t.sessionId)) {
        this.stalledNotified.add(t.sessionId);
        this.notify('DSH 指挥中心 · 疑似卡死提醒', `任务「${t.title || t.sessionId}」已无响应 ${lastActivityAgoSec} 秒，建议查看或介入。`);
      }

      return {
        ...t,
        status: liveStatus,
        elapsedSec,
        lastActivityAgoSec,
        isStalled,
      };
    });

    if (changed) this.store.persistTasks();
    return tasks;
  }
}

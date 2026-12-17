import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLUGIN_ID = 'dsh-commander';
export const PLUGIN_VERSION = '2.2.0';
export const DEFAULT_PORT = 19731;
export const MAX_TASKS = 50;
export const MAX_FALLBACK_MODELS = 3;
export const MAX_FAVORITE_MODELS = 8;

export const DEFAULT_COMMANDER_WORKFLOW_PROMPT = [
  '【DSH 指挥中心协同工作流（所有接入本插件的 AI 必须遵守）】',
  '1. 尊重用户预选模型：派单前先调用 dsh_status 确认 DSH 在线及用户手动选好的接单模型与角色模型；调用 dsh_dispatch_task 时不要随意覆盖 provider/model（可按需传 role: coding/vision/reasoning）。',
  '2. 清晰派单并防打扰用户桌面：整理明确的目标、项目目录、技术约束与验收标准（如有参考截图用 images 透传，如有构建/单测命令用 verifyCommand 走自动验收门禁），派发给 DSH 执行并明确要求无头/命令行/后台接口自测，严禁抢占用户鼠标、键盘或正常使用中的窗口焦点。',
  '3. 全程盯紧防中途偷停：开启自动续推监工（autoContinue）；若 DSH 单轮超时仍在跑就立刻继续 dsh_wait_session；若 DSH 没做完就提前停步或反问“是否继续”，必须第一时间发 dsh_followup_task 或 dsh_nudge_session 催它做完，绝不搁置。',
  '4. 独立审核与无打扰实测：DSH 全部做完后，结合 verifyResult、dsh_get_changes 改动摘要与 dsh_get_session 记录亲自审查产出代码并运行真实无打扰实测，严禁未经检查直接转交半成品。',
  '5. 不对就打回返工：发现 Bug、报错、遗漏或未达预期时，列出具体问题清单与复现证据，通过 dsh_followup_task 打回让 DSH 继续修改并复审（建议最多 2–3 轮；若改乱可用 dsh_rollback_task 回滚到检查点）。',
  '6. 实在没办法再亲自兜底：只有当 DSH 多轮修改仍无法解决关键难题、触发预算熔断或陷入死循环时，才由指挥端 AI 亲自出手修复完善并重测。',
  '7. 全部测通后再交付：确保最终产品完整可用、无报错且符合需求后，再向用户交付成品并简明汇报实测结果。',
].join('\n');

export const DEFAULT_WORKER_DELIVERY_PROMPT = [
  '【DSH 接单通用交付、防偷停与无打扰实测要求】',
  '- 请一次性完整落地全部需求，不要留 TODO、占位符或半成品。',
  '- 【严禁中途停下等待确认】：不要只做完第一步就停下来问“是否需要我继续 / 请确认下一步”，请直接连续把所有开发、修复和自测全部做完；只有全部完成并实测通过后，才在最终回复末尾附上标记 [[TASK_DONE]]。',
  '- 【严禁抢占用户鼠标、键盘与正常使用的窗口】：禁止调用任何全局鼠键注入或窗口抢焦点 API（如 pyautogui、mouse_event、SendInput、SendKeys、SetForegroundWindow、AppActivate 等）；禁止弹出前景测试窗口抢焦点，也不要切换、最小化、关闭或接管用户正在正常使用的浏览器/桌面窗口。',
  '- 【正确的无打扰实测方式】：',
  '  1) Web/前端项目：必须使用隔离的无头浏览器（Playwright/Puppeteer 的 headless: true 模式）或本地 HTTP 请求 + DOM/控制台断言完成自测，绝不弹前景浏览器抢窗口和鼠标。',
  '  2) 后端/API/CLI/脚本：直接用命令行、单测、HTTP 请求（curl/fetch）验证输入输出、状态码与落盘结果。',
  '  3) 桌面端/GUI 程序：优先完成编译构建、单元测试、不抢焦点的后台启动与端口/IPC/日志健康检查；若确需前台人工交互验证，请在回复中说明具体验证点，严禁擅自弹窗抢窗口或接管用户鼠标。',
  '- 最终回复请简明列出：修改/新增的文件路径、实际执行的验证命令与实测结果，并在末尾写上 [[TASK_DONE]]。',
].join('\n');

export function resolveStateDir() {
  if (process.env.DSH_COMMANDER_STATE_DIR) {
    return path.resolve(process.env.DSH_COMMANDER_STATE_DIR);
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'dsh-desktop', 'harness', 'dsh-commander');
}

export function resolveMcpServerPath() {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'dsh-commander', 'server', 'mcp-server.mjs');
}

function sanitizeModelEntry(m) {
  if (!m || typeof m !== 'object') return null;
  const provider = typeof m.provider === 'string' ? m.provider.trim() : '';
  const model = typeof m.model === 'string' ? m.model.trim() : '';
  if (!provider || !model) return null;
  const reasoningEffort = typeof m.reasoningEffort === 'string' ? m.reasoningEffort.trim() : '';
  return { provider, model, reasoningEffort };
}

function sanitizeRoleModels(raw) {
  const base = { coding: null, vision: null, reasoning: null };
  if (!raw || typeof raw !== 'object') return base;
  return {
    coding: sanitizeModelEntry(raw.coding),
    vision: sanitizeModelEntry(raw.vision),
    reasoning: sanitizeModelEntry(raw.reasoning),
  };
}

function sanitizeFavoriteEntry(f, idx) {
  const base = sanitizeModelEntry(f);
  if (!base) return null;
  const id = typeof f.id === 'string' && f.id.trim()
    ? f.id.trim()
    : `fav_${idx}_${base.provider}_${base.model}`;
  const label = typeof f.label === 'string' && f.label.trim()
    ? f.label.trim().slice(0, 32)
    : base.model;
  return { id, label, ...base };
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function defaultConfig() {
  return {
    enabled: true,
    modelMode: 'custom', // 'custom' | 'dsh-default'
    provider: '',
    model: '',
    reasoningEffort: '',
    autoFallbackEnabled: true,
    fallbackModels: [],
    favoriteModels: [],
    roleModels: { coding: null, vision: null, reasoning: null },
    autoVisionSwitch: true,
    autoEscalateOnRetry: true,
    permissionPreset: 'full-access',
    defaultWorkspaceId: '',
    autoCheckpoint: true,
    autoContinueEnabled: true,
    maxAutoContinues: 5,
    autoVerifyEnabled: true,
    defaultVerifyCommand: '',
    maxVerifyRetries: 2,
    verifyTimeoutSec: 120,
    budgetGuardEnabled: true,
    maxTaskTokens: 500000,
    maxTaskTurns: 12,
    maxTaskDurationMin: 45,
    maxConcurrentTasks: 3,
    workspaceSerialLock: true,
    desktopNotificationsEnabled: true,
    notifySound: false,
    stallThresholdSec: 180,
    port: DEFAULT_PORT,
    commanderWorkflowPrompt: DEFAULT_COMMANDER_WORKFLOW_PROMPT,
    workerDeliveryPrompt: DEFAULT_WORKER_DELIVERY_PROMPT,
    autoAttachWorkerPrompt: true,
    updatedAt: new Date().toISOString(),
  };
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export class CommanderStore {
  constructor(stateDir = resolveStateDir()) {
    this.stateDir = stateDir;
    this.configPath = path.join(stateDir, 'config.json');
    this.bridgePath = path.join(stateDir, 'bridge.json');
    this.tasksPath = path.join(stateDir, 'tasks.json');
    this.metricsPath = path.join(stateDir, 'metrics.json');
    this.checkpointsDir = path.join(stateDir, 'checkpoints');
    this.config = this.loadConfig();
    this.tasks = this.loadTasks();
    this.metrics = this.loadMetrics();
    this.token = randomBytes(24).toString('hex');
  }

  loadConfig() {
    const saved = readJsonSafe(this.configPath, null);
    const base = defaultConfig();
    if (!saved) return base;
    const fallbacks = Array.isArray(saved.fallbackModels)
      ? saved.fallbackModels.map(sanitizeModelEntry).filter(Boolean).slice(0, MAX_FALLBACK_MODELS)
      : [];
    const favorites = Array.isArray(saved.favoriteModels)
      ? saved.favoriteModels.map(sanitizeFavoriteEntry).filter(Boolean).slice(0, MAX_FAVORITE_MODELS)
      : [];
    return {
      ...base,
      ...saved,
      enabled: typeof saved.enabled === 'boolean' ? saved.enabled : base.enabled,
      modelMode: saved.modelMode === 'dsh-default' ? 'dsh-default' : 'custom',
      provider: typeof saved.provider === 'string' ? saved.provider : '',
      model: typeof saved.model === 'string' ? saved.model : '',
      reasoningEffort: typeof saved.reasoningEffort === 'string' ? saved.reasoningEffort : '',
      autoFallbackEnabled: typeof saved.autoFallbackEnabled === 'boolean' ? saved.autoFallbackEnabled : true,
      fallbackModels: fallbacks,
      favoriteModels: favorites,
      roleModels: sanitizeRoleModels(saved.roleModels),
      autoVisionSwitch: typeof saved.autoVisionSwitch === 'boolean' ? saved.autoVisionSwitch : true,
      autoEscalateOnRetry: typeof saved.autoEscalateOnRetry === 'boolean' ? saved.autoEscalateOnRetry : true,
      permissionPreset: typeof saved.permissionPreset === 'string' ? saved.permissionPreset : base.permissionPreset,
      defaultWorkspaceId: typeof saved.defaultWorkspaceId === 'string' ? saved.defaultWorkspaceId : '',
      autoCheckpoint: typeof saved.autoCheckpoint === 'boolean' ? saved.autoCheckpoint : true,
      autoContinueEnabled: typeof saved.autoContinueEnabled === 'boolean' ? saved.autoContinueEnabled : true,
      maxAutoContinues: clampInt(saved.maxAutoContinues, 0, 20, 5),
      autoVerifyEnabled: typeof saved.autoVerifyEnabled === 'boolean' ? saved.autoVerifyEnabled : true,
      defaultVerifyCommand: typeof saved.defaultVerifyCommand === 'string' ? saved.defaultVerifyCommand : '',
      maxVerifyRetries: clampInt(saved.maxVerifyRetries, 0, 5, 2),
      verifyTimeoutSec: clampInt(saved.verifyTimeoutSec, 10, 600, 120),
      budgetGuardEnabled: typeof saved.budgetGuardEnabled === 'boolean' ? saved.budgetGuardEnabled : true,
      maxTaskTokens: clampInt(saved.maxTaskTokens, 0, 50000000, 500000),
      maxTaskTurns: clampInt(saved.maxTaskTurns, 0, 100, 12),
      maxTaskDurationMin: clampInt(saved.maxTaskDurationMin, 0, 480, 45),
      maxConcurrentTasks: clampInt(saved.maxConcurrentTasks, 1, 6, 3),
      workspaceSerialLock: typeof saved.workspaceSerialLock === 'boolean' ? saved.workspaceSerialLock : true,
      desktopNotificationsEnabled: typeof saved.desktopNotificationsEnabled === 'boolean' ? saved.desktopNotificationsEnabled : true,
      notifySound: typeof saved.notifySound === 'boolean' ? saved.notifySound : false,
      stallThresholdSec: clampInt(saved.stallThresholdSec, 30, 3600, 180),
      port: Number.isInteger(saved.port) && saved.port >= 0 && saved.port <= 65535 ? saved.port : DEFAULT_PORT,
      commanderWorkflowPrompt:
        typeof saved.commanderWorkflowPrompt === 'string' && saved.commanderWorkflowPrompt.trim()
          ? saved.commanderWorkflowPrompt
          : DEFAULT_COMMANDER_WORKFLOW_PROMPT,
      workerDeliveryPrompt:
        typeof saved.workerDeliveryPrompt === 'string'
          ? saved.workerDeliveryPrompt
          : DEFAULT_WORKER_DELIVERY_PROMPT,
      autoAttachWorkerPrompt: typeof saved.autoAttachWorkerPrompt === 'boolean' ? saved.autoAttachWorkerPrompt : true,
    };
  }

  saveConfig(patch) {
    const next = {
      ...this.config,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    if (typeof next.enabled !== 'boolean') next.enabled = this.config.enabled;
    if (next.modelMode !== 'custom' && next.modelMode !== 'dsh-default') next.modelMode = 'custom';
    next.provider = typeof next.provider === 'string' ? next.provider.trim() : '';
    next.model = typeof next.model === 'string' ? next.model.trim() : '';
    next.reasoningEffort = typeof next.reasoningEffort === 'string' ? next.reasoningEffort.trim() : '';
    next.autoFallbackEnabled = typeof next.autoFallbackEnabled === 'boolean' ? next.autoFallbackEnabled : this.config.autoFallbackEnabled;
    if (Array.isArray(patch?.fallbackModels)) {
      next.fallbackModels = patch.fallbackModels.map(sanitizeModelEntry).filter(Boolean).slice(0, MAX_FALLBACK_MODELS);
    }
    if (Array.isArray(patch?.favoriteModels)) {
      next.favoriteModels = patch.favoriteModels.map(sanitizeFavoriteEntry).filter(Boolean).slice(0, MAX_FAVORITE_MODELS);
    }
    if (patch?.roleModels && typeof patch.roleModels === 'object') {
      next.roleModels = sanitizeRoleModels({ ...this.config.roleModels, ...patch.roleModels });
    }
    next.autoVisionSwitch = typeof next.autoVisionSwitch === 'boolean' ? next.autoVisionSwitch : this.config.autoVisionSwitch;
    next.autoEscalateOnRetry = typeof next.autoEscalateOnRetry === 'boolean' ? next.autoEscalateOnRetry : this.config.autoEscalateOnRetry;
    next.permissionPreset = typeof next.permissionPreset === 'string' ? next.permissionPreset.trim() : '';
    next.defaultWorkspaceId = typeof next.defaultWorkspaceId === 'string' ? next.defaultWorkspaceId.trim() : '';
    next.autoCheckpoint = typeof next.autoCheckpoint === 'boolean' ? next.autoCheckpoint : this.config.autoCheckpoint;
    next.autoContinueEnabled = typeof next.autoContinueEnabled === 'boolean' ? next.autoContinueEnabled : this.config.autoContinueEnabled;
    next.maxAutoContinues = clampInt(next.maxAutoContinues, 0, 20, this.config.maxAutoContinues);
    next.autoVerifyEnabled = typeof next.autoVerifyEnabled === 'boolean' ? next.autoVerifyEnabled : this.config.autoVerifyEnabled;
    next.defaultVerifyCommand = typeof next.defaultVerifyCommand === 'string' ? next.defaultVerifyCommand.trim() : '';
    next.maxVerifyRetries = clampInt(next.maxVerifyRetries, 0, 5, this.config.maxVerifyRetries);
    next.verifyTimeoutSec = clampInt(next.verifyTimeoutSec, 10, 600, this.config.verifyTimeoutSec);
    next.budgetGuardEnabled = typeof next.budgetGuardEnabled === 'boolean' ? next.budgetGuardEnabled : this.config.budgetGuardEnabled;
    next.maxTaskTokens = clampInt(next.maxTaskTokens, 0, 50000000, this.config.maxTaskTokens);
    next.maxTaskTurns = clampInt(next.maxTaskTurns, 0, 100, this.config.maxTaskTurns);
    next.maxTaskDurationMin = clampInt(next.maxTaskDurationMin, 0, 480, this.config.maxTaskDurationMin);
    next.maxConcurrentTasks = clampInt(next.maxConcurrentTasks, 1, 6, this.config.maxConcurrentTasks);
    next.workspaceSerialLock = typeof next.workspaceSerialLock === 'boolean' ? next.workspaceSerialLock : this.config.workspaceSerialLock;
    next.desktopNotificationsEnabled = typeof next.desktopNotificationsEnabled === 'boolean'
      ? next.desktopNotificationsEnabled
      : this.config.desktopNotificationsEnabled;
    next.notifySound = typeof next.notifySound === 'boolean' ? next.notifySound : this.config.notifySound;
    next.stallThresholdSec = clampInt(next.stallThresholdSec, 30, 3600, this.config.stallThresholdSec);
    if (!Number.isInteger(next.port) || next.port < 0 || next.port > 65535) next.port = this.config.port;
    if (typeof next.commanderWorkflowPrompt !== 'string' || !next.commanderWorkflowPrompt.trim()) {
      next.commanderWorkflowPrompt = DEFAULT_COMMANDER_WORKFLOW_PROMPT;
    } else {
      next.commanderWorkflowPrompt = next.commanderWorkflowPrompt.trim();
    }
    next.workerDeliveryPrompt = typeof next.workerDeliveryPrompt === 'string'
      ? next.workerDeliveryPrompt.trim()
      : DEFAULT_WORKER_DELIVERY_PROMPT;
    next.autoAttachWorkerPrompt = typeof next.autoAttachWorkerPrompt === 'boolean'
      ? next.autoAttachWorkerPrompt
      : this.config.autoAttachWorkerPrompt;
    this.config = next;
    atomicWriteJson(this.configPath, this.config);
    return this.config;
  }

  loadTasks() {
    const saved = readJsonSafe(this.tasksPath, null);
    return Array.isArray(saved?.tasks) ? saved.tasks.slice(0, MAX_TASKS) : [];
  }

  persistTasks() {
    atomicWriteJson(this.tasksPath, {
      version: 3,
      updatedAt: new Date().toISOString(),
      tasks: this.tasks.slice(0, MAX_TASKS),
    });
  }

  upsertTask(entry) {
    const now = new Date().toISOString();
    const idx = this.tasks.findIndex((t) => t.sessionId === entry.sessionId);
    if (idx >= 0) {
      const merged = {
        ...this.tasks[idx],
        ...entry,
        updatedAt: now,
      };
      this.tasks.splice(idx, 1);
      this.tasks.unshift(merged);
    } else {
      this.tasks.unshift({
        createdAt: now,
        startedAt: now,
        lastActivityAt: now,
        updatedAt: now,
        turns: 1,
        status: 'running',
        toolCallCount: 0,
        lastToolName: '',
        inputTokens: 0,
        outputTokens: 0,
        fallbackHistory: [],
        autoContinueCount: 0,
        lastAutoContinueAt: '',
        stoppedEarly: false,
        budgetTripped: false,
        budgetTripReason: '',
        verifyCommand: '',
        verifyResult: null,
        checkpoint: null,
        changesSummary: null,
        ...entry,
      });
    }
    if (this.tasks.length > MAX_TASKS) {
      this.tasks.length = MAX_TASKS;
    }
    this.persistTasks();
    return this.tasks[0];
  }

  touchTaskActivity(sessionId, patch = {}) {
    const idx = this.tasks.findIndex((t) => t.sessionId === sessionId);
    if (idx < 0) return null;
    const cur = this.tasks[idx];
    const now = new Date().toISOString();
    this.tasks[idx] = {
      ...cur,
      ...patch,
      lastActivityAt: now,
      updatedAt: now,
    };
    return this.tasks[idx];
  }

  getTask(sessionId) {
    return this.tasks.find((t) => t.sessionId === sessionId) || null;
  }

  clearCompletedTasks() {
    this.tasks = this.tasks.filter((t) => t.status === 'running' || t.status === 'input-required' || t.status === 'queued');
    this.persistTasks();
    return this.tasks;
  }

  loadMetrics() {
    const saved = readJsonSafe(this.metricsPath, null);
    if (saved && saved.days && typeof saved.days === 'object') return saved;
    return { version: 1, days: {} };
  }

  persistMetrics() {
    // Keep last 30 days only
    const keys = Object.keys(this.metrics.days).sort();
    while (keys.length > 30) {
      delete this.metrics.days[keys.shift()];
    }
    atomicWriteJson(this.metricsPath, this.metrics);
  }

  recordMetric({
    dispatches = 0,
    succeeded = 0,
    failed = 0,
    rolledBack = 0,
    autoContinues = 0,
    verifyPassed = 0,
    verifyFailed = 0,
    budgetTripped = 0,
    inputTokens = 0,
    outputTokens = 0,
    durationSec = 0,
    modelKey = '',
  }) {
    const day = todayKey();
    if (!this.metrics.days[day]) {
      this.metrics.days[day] = {
        dispatches: 0,
        succeeded: 0,
        failed: 0,
        rolledBack: 0,
        autoContinues: 0,
        verifyPassed: 0,
        verifyFailed: 0,
        budgetTripped: 0,
        inputTokens: 0,
        outputTokens: 0,
        durationSec: 0,
        byModel: {},
      };
    }
    const d = this.metrics.days[day];
    d.dispatches += dispatches;
    d.succeeded += succeeded;
    d.failed += failed;
    d.rolledBack += rolledBack;
    d.autoContinues += autoContinues;
    d.verifyPassed += verifyPassed;
    d.verifyFailed += verifyFailed;
    d.budgetTripped += budgetTripped;
    d.inputTokens += inputTokens;
    d.outputTokens += outputTokens;
    d.durationSec += durationSec;
    if (modelKey) {
      if (!d.byModel[modelKey]) {
        d.byModel[modelKey] = { dispatches: 0, inputTokens: 0, outputTokens: 0, durationSec: 0 };
      }
      d.byModel[modelKey].dispatches += dispatches;
      d.byModel[modelKey].inputTokens += inputTokens;
      d.byModel[modelKey].outputTokens += outputTokens;
      d.byModel[modelKey].durationSec += durationSec;
    }
    this.persistMetrics();
  }

  getStatsSummary() {
    const today = todayKey();
    const emptyBucket = () => ({
      dispatches: 0,
      succeeded: 0,
      failed: 0,
      rolledBack: 0,
      autoContinues: 0,
      verifyPassed: 0,
      verifyFailed: 0,
      budgetTripped: 0,
      inputTokens: 0,
      outputTokens: 0,
      durationSec: 0,
    });
    const todayStats = { ...emptyBucket(), ...(this.metrics.days[today] || {}) };
    delete todayStats.byModel;

    const last7 = emptyBucket();
    const byModelMap = {};
    const cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
    for (const [dayStr, d] of Object.entries(this.metrics.days || {})) {
      const ts = Date.parse(`${dayStr}T00:00:00Z`);
      if (Number.isFinite(ts) && ts < cutoffMs) continue;
      for (const k of Object.keys(last7)) {
        last7[k] += Number(d[k]) || 0;
      }
      for (const [mk, mv] of Object.entries(d.byModel || {})) {
        if (!byModelMap[mk]) byModelMap[mk] = { model: mk, dispatches: 0, inputTokens: 0, outputTokens: 0, durationSec: 0 };
        byModelMap[mk].dispatches += Number(mv.dispatches) || 0;
        byModelMap[mk].inputTokens += Number(mv.inputTokens) || 0;
        byModelMap[mk].outputTokens += Number(mv.outputTokens) || 0;
        byModelMap[mk].durationSec += Number(mv.durationSec) || 0;
      }
    }

    const byModel = Object.values(byModelMap)
      .sort((a, b) => (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens))
      .slice(0, 8);

    return {
      todayDate: today,
      today: todayStats,
      last7Days: last7,
      byModel,
    };
  }

  writeBridgeInfo(port) {
    const info = {
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      host: '127.0.0.1',
      port,
      url: `http://127.0.0.1:${port}`,
      token: this.token,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.bridgePath, info);
    return info;
  }

  removeBridgeInfo() {
    try {
      const current = readJsonSafe(this.bridgePath, null);
      if (current && current.pid === process.pid) {
        fs.unlinkSync(this.bridgePath);
      }
    } catch {
      // ignore cleanup error
    }
  }
}

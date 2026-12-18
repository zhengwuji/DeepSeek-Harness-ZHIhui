import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLUGIN_ID = 'dsh-commander';
export const PLUGIN_VERSION = '2.4.0';
export const DEFAULT_PORT = 19731;
export const MAX_TASKS = 50;
export const MAX_FALLBACK_MODELS = 3;
export const MAX_FAVORITE_MODELS = 8;
export const MAX_WORKSPACE_PROFILES = 50;

export const PROMPT_TEMPLATE_VERSION = 3;

export const DEFAULT_COMMANDER_WORKFLOW_PROMPT = [
  '【DSH 指挥中心协同工作流（所有接入本插件的 AI 必须遵守）】',
  '1. 尊重用户预选模型：派单前先调用 dsh_status 确认 DSH 在线及用户手动选好的接单模型与角色模型；调用 dsh_dispatch_task 时不要随意覆盖 provider/model（可按需传 role: coding/vision/reasoning）。',
  '2. 清晰派单并防编码期乱抢焦点：整理明确的目标、项目目录、技术约束与验收标准（如有参考截图用 images 透传，如有构建/单测命令用 verifyCommand 走自动验收门禁），派发给 DSH 执行；编码与编译阶段禁止用鼠键注入 API 干扰用户正常操作。',
  '3. 全程盯紧防中途偷停与卡审批：开启自动续推监工（autoContinue）；若 DSH 单轮超时仍在跑就立刻继续 dsh_wait_session；若遇 input-required 等待审批/提问可用 dsh_respond_input 远程批复；若提前停步或反问“是否继续”，立即发 dsh_followup_task 或 dsh_nudge_session 催完。',
  '4. 代码审核与打回返工：DSH 完工后，先结合 verifyResult、dsh_get_changes / dsh_get_diff 补丁与 dsh_get_session 记录亲自逐项审查改动；发现遗漏、缺陷或报错，立即列出问题清单通过 dsh_followup_task 打回让 DSH 修复（建议 2–3 轮；改乱可用 dsh_rollback_task 单文件或全量回滚）；多轮修不好或预算熔断时由总指挥 AI 亲自接手改好。',
  '5. 【强制：总指挥 AI 亲自打开目标软件/游戏真机实测并自愈修复】全部代码完成并编译通过后，严禁只做静态检查/编译，也严禁以“不弹窗/不抢焦点”为由跳过启动就把测试甩给用户！总指挥 AI 必须亲自启动真实的目标软件、游戏客户端、Web 页面或服务端进行实机运行测试（Web 用浏览器实测页面与控制台；服务端真实发请求验证；桌面软件/游戏优先以最小化/后台参数拉起，若软件或游戏无后台模式则直接正常启动客户端，检查进程存活、运行时日志/控制台/Mod 或插件加载日志及核心功能是否真正生效无报错，测完关闭临时测试进程）。一旦发现崩溃、报错日志、加载失败或逻辑问题，必须立即定位并修复（总指挥直接修或派 DSH 返工），修复后重新启动软件/游戏复测，直至真实运行零报错。',
  '6. 自己测通再交由用户：只有当总指挥 AI 自己已经真正启动目标软件/游戏实测通过、确认无报错且功能完整可用后，才允许向用户交付（并在回复中写明你亲手启动了什么软件/游戏、检查了哪些日志或界面、实测结果如何），再请用户做最终体验确认。',
].join('\n');

export const DEFAULT_WORKER_DELIVERY_PROMPT = [
  '【DSH 接单通用交付、防偷停与实测边界要求】',
  '- 请一次性完整落地全部需求，不要留 TODO、占位符或半成品。',
  '- 【严禁中途停下等待确认】：不要只做完第一步就停下来问“是否需要我继续 / 请确认下一步”，请直接连续把所有开发、修复和自测全部做完；只有全部完成并自测通过后，才在最终回复末尾附上标记 [[TASK_DONE]]。',
  '- 【禁止全局鼠键注入】：编码与自测阶段禁止调用全局鼠键劫持 API（如 pyautogui、mouse_event、SendInput、SendKeys、SetForegroundWindow、AppActivate 等），也不要关闭或接管用户正在正常使用的浏览器/工作窗口。',
  '- 【按项目类型的自测方式（不得把本可自动验证的启动测试推给用户）】：',
  '  1) Web/前端项目：使用无头浏览器（Playwright/Puppeteer headless: true）或本地 HTTP 请求 + DOM/控制台断言完成自测。',
  '  2) 后端/API/CLI/脚本：直接用命令行、单测、HTTP 请求（curl/fetch）验证输入输出、状态码与落盘结果。',
  '  3) 桌面端/GUI/游戏与 Mod：完成编译构建与单元/语法校验后，如支持后台/最小化/无头启动，优先静默启动检查进程与运行日志；若需要完整客户端窗口启动，由总指挥 AI 在汇总验收阶段亲自拉起实测。',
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

function sanitizeModelPricing(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = String(key || '').trim();
    if (!cleanKey || !val || typeof val !== 'object') continue;
    const inputPerM = Number(val.inputPerM);
    const outputPerM = Number(val.outputPerM);
    if (!Number.isFinite(inputPerM) && !Number.isFinite(outputPerM)) continue;
    out[cleanKey] = {
      inputPerM: Number.isFinite(inputPerM) && inputPerM >= 0 ? Math.round(inputPerM * 10000) / 10000 : 0,
      outputPerM: Number.isFinite(outputPerM) && outputPerM >= 0 ? Math.round(outputPerM * 10000) / 10000 : 0,
    };
  }
  return out;
}

function normalizePathForMatch(p) {
  if (!p || typeof p !== 'string') return '';
  return path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function sanitizeWorkspaceProfile(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId.trim() : '';
  const matchCwd = typeof raw.matchCwd === 'string' ? raw.matchCwd.trim() : '';
  if (!workspaceId && !matchCwd) return null;
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim().slice(0, 64)
    : `prof_${idx}_${Date.now().toString(36)}`;
  const name = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim().slice(0, 48)
    : (matchCwd ? path.basename(matchCwd) : workspaceId);

  const parseOptionalInt = (val, min, max, sentinel) => {
    if (val === undefined || val === null || val === '') return sentinel;
    const n = Number(val);
    if (!Number.isFinite(n) || n === sentinel || (sentinel < 0 && n < 0)) return sentinel;
    return clampInt(n, min, max, sentinel);
  };

  const profile = {
    id,
    name,
    workspaceId,
    matchCwd,
    verifyCommand: typeof raw.verifyCommand === 'string' ? raw.verifyCommand.trim().slice(0, 500) : '',
    verifyTimeoutSec: parseOptionalInt(raw.verifyTimeoutSec, 10, 600, 0),
    maxVerifyRetries: parseOptionalInt(raw.maxVerifyRetries, 0, 5, -1),
    permissionPreset: typeof raw.permissionPreset === 'string' ? raw.permissionPreset.trim().slice(0, 64) : '',
    provider: typeof raw.provider === 'string' ? raw.provider.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort.trim() : '',
    roleModels: raw.roleModels ? sanitizeRoleModels(raw.roleModels) : null,
    maxTaskTokens: parseOptionalInt(raw.maxTaskTokens, 0, 50000000, -1),
    maxTaskDurationMin: parseOptionalInt(raw.maxTaskDurationMin, 0, 480, -1),
  };
  return profile;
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
    unmatchedWorkspacePolicy: 'auto-create', // 'auto-create' | 'use-default' | 'ungrouped'
    autoTitleEnabled: true,
    autoTitlePrefix: '',
    autoCheckpoint: true,
    checkpointMaxCount: 20,
    checkpointMaxTotalMb: 200,
    autoContinueEnabled: true,
    maxAutoContinues: 5,
    autoVerifyEnabled: true,
    defaultVerifyCommand: '',
    maxVerifyRetries: 2,
    verifyTimeoutSec: 120,
    budgetGuardEnabled: false,
    maxTaskTokens: 500000,
    maxTaskTurns: 12,
    maxTaskDurationMin: 45,
    modelCooldownSec: 240,
    modelPricing: {},
    workspaceProfiles: [],
    maxConcurrentTasks: 3,
    workspaceSerialLock: true,
    desktopNotificationsEnabled: true,
    notifySound: false,
    stallThresholdSec: 180,
    port: DEFAULT_PORT,
    commanderWorkflowPrompt: DEFAULT_COMMANDER_WORKFLOW_PROMPT,
    workerDeliveryPrompt: DEFAULT_WORKER_DELIVERY_PROMPT,
    promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
    autoAttachWorkerPrompt: true,
    updatedAt: new Date().toISOString(),
  };
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const uniq = `${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}`;
  const tmp = `${filePath}.${uniq}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, payload, 'utf8');

  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
        // Brief busy-wait fallback for transient Windows file lock
        const until = Date.now() + 15 * (attempt + 1);
        while (Date.now() < until) { /* spin */ }
        continue;
      }
      break;
    }
  }
  try {
    // Fallback direct write if Windows AV/indexer holds rename lock
    fs.writeFileSync(filePath, payload, 'utf8');
  } catch (writeErr) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw lastErr || writeErr;
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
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

export function loadRepoProfile(cwd) {
  if (!cwd || typeof cwd !== 'string') return null;
  const file = path.join(cwd, '.dsh-commander.json');
  if (!fs.existsSync(file)) return null;
  const raw = readJsonSafe(file, null);
  if (!raw || typeof raw !== 'object') return null;
  const sanitized = sanitizeWorkspaceProfile({ ...raw, matchCwd: cwd, id: 'repo_local', name: path.basename(cwd) });
  return sanitized ? { ...sanitized, source: file } : null;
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
    this._tasksPersistTimer = null;
    this._metricsPersistTimer = null;
    this._tasksDirty = false;
    this._metricsDirty = false;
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
    const profiles = Array.isArray(saved.workspaceProfiles)
      ? saved.workspaceProfiles.map((p, i) => sanitizeWorkspaceProfile(p, i)).filter(Boolean).slice(0, MAX_WORKSPACE_PROFILES)
      : [];
    const isLegacyBuiltinWorkflowPrompt = (txt) => (
      typeof txt === 'string'
      && txt.includes('【DSH 指挥中心协同工作流')
      && txt.includes('1. 尊重用户预选模型')
      && !txt.includes('严禁以“不弹窗/不抢焦点”为由跳过启动')
    );
    const isLegacyWorkerPrompt = (txt) => (
      typeof txt === 'string'
      && (txt.includes('【DSH 接单通用交付') || txt.includes('【DSH 接单'))
      && txt.includes('[[TASK_DONE]]')
      && !txt.includes('不得把本可自动验证的启动测试推给用户')
    );
    const savedPromptVersion = Number(saved.promptTemplateVersion) || 1;
    const resolvedWorkflowPrompt = (
      typeof saved.commanderWorkflowPrompt === 'string'
      && saved.commanderWorkflowPrompt.trim()
      && !(savedPromptVersion < PROMPT_TEMPLATE_VERSION && isLegacyBuiltinWorkflowPrompt(saved.commanderWorkflowPrompt))
    )
      ? saved.commanderWorkflowPrompt
      : DEFAULT_COMMANDER_WORKFLOW_PROMPT;
    const resolvedWorkerPrompt = (
      typeof saved.workerDeliveryPrompt === 'string'
      && !(savedPromptVersion < PROMPT_TEMPLATE_VERSION && isLegacyWorkerPrompt(saved.workerDeliveryPrompt))
    )
      ? saved.workerDeliveryPrompt
      : DEFAULT_WORKER_DELIVERY_PROMPT;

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
      unmatchedWorkspacePolicy: ['auto-create', 'use-default', 'ungrouped'].includes(saved.unmatchedWorkspacePolicy)
        ? saved.unmatchedWorkspacePolicy
        : 'auto-create',
      autoTitleEnabled: typeof saved.autoTitleEnabled === 'boolean' ? saved.autoTitleEnabled : true,
      autoTitlePrefix: typeof saved.autoTitlePrefix === 'string' ? saved.autoTitlePrefix.slice(0, 20) : '',
      autoCheckpoint: typeof saved.autoCheckpoint === 'boolean' ? saved.autoCheckpoint : true,
      checkpointMaxCount: clampInt(saved.checkpointMaxCount, 1, 200, 20),
      checkpointMaxTotalMb: clampInt(saved.checkpointMaxTotalMb, 20, 2048, 200),
      autoContinueEnabled: typeof saved.autoContinueEnabled === 'boolean' ? saved.autoContinueEnabled : true,
      maxAutoContinues: clampInt(saved.maxAutoContinues, 0, 20, 5),
      autoVerifyEnabled: typeof saved.autoVerifyEnabled === 'boolean' ? saved.autoVerifyEnabled : true,
      defaultVerifyCommand: typeof saved.defaultVerifyCommand === 'string' ? saved.defaultVerifyCommand : '',
      maxVerifyRetries: clampInt(saved.maxVerifyRetries, 0, 5, 2),
      verifyTimeoutSec: clampInt(saved.verifyTimeoutSec, 10, 600, 120),
      budgetGuardEnabled: typeof saved.budgetGuardEnabled === 'boolean' ? saved.budgetGuardEnabled : false,
      maxTaskTokens: clampInt(saved.maxTaskTokens, 0, 50000000, 500000),
      maxTaskTurns: clampInt(saved.maxTaskTurns, 0, 100, 12),
      maxTaskDurationMin: clampInt(saved.maxTaskDurationMin, 0, 480, 45),
      modelCooldownSec: clampInt(saved.modelCooldownSec, 0, 1800, 240),
      modelPricing: sanitizeModelPricing(saved.modelPricing),
      workspaceProfiles: profiles,
      maxConcurrentTasks: clampInt(saved.maxConcurrentTasks, 1, 6, 3),
      workspaceSerialLock: typeof saved.workspaceSerialLock === 'boolean' ? saved.workspaceSerialLock : true,
      desktopNotificationsEnabled: typeof saved.desktopNotificationsEnabled === 'boolean' ? saved.desktopNotificationsEnabled : true,
      notifySound: typeof saved.notifySound === 'boolean' ? saved.notifySound : false,
      stallThresholdSec: clampInt(saved.stallThresholdSec, 30, 3600, 180),
      port: Number.isInteger(saved.port) && saved.port >= 0 && saved.port <= 65535 ? saved.port : DEFAULT_PORT,
      commanderWorkflowPrompt: resolvedWorkflowPrompt,
      workerDeliveryPrompt: resolvedWorkerPrompt,
      promptTemplateVersion: Math.max(savedPromptVersion, PROMPT_TEMPLATE_VERSION),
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
    if (patch?.modelPricing && typeof patch.modelPricing === 'object') {
      next.modelPricing = sanitizeModelPricing(patch.modelPricing);
    }
    if (Array.isArray(patch?.workspaceProfiles)) {
      next.workspaceProfiles = patch.workspaceProfiles
        .map((p, i) => sanitizeWorkspaceProfile(p, i))
        .filter(Boolean)
        .slice(0, MAX_WORKSPACE_PROFILES);
    }
    next.autoVisionSwitch = typeof next.autoVisionSwitch === 'boolean' ? next.autoVisionSwitch : this.config.autoVisionSwitch;
    next.autoEscalateOnRetry = typeof next.autoEscalateOnRetry === 'boolean' ? next.autoEscalateOnRetry : this.config.autoEscalateOnRetry;
    next.permissionPreset = typeof next.permissionPreset === 'string' ? next.permissionPreset.trim() : '';
    next.defaultWorkspaceId = typeof next.defaultWorkspaceId === 'string' ? next.defaultWorkspaceId.trim() : '';
    if (!['auto-create', 'use-default', 'ungrouped'].includes(next.unmatchedWorkspacePolicy)) {
      next.unmatchedWorkspacePolicy = this.config.unmatchedWorkspacePolicy || 'auto-create';
    }
    next.autoTitleEnabled = typeof next.autoTitleEnabled === 'boolean' ? next.autoTitleEnabled : this.config.autoTitleEnabled;
    next.autoTitlePrefix = typeof next.autoTitlePrefix === 'string' ? next.autoTitlePrefix.trim().slice(0, 20) : '';
    next.autoCheckpoint = typeof next.autoCheckpoint === 'boolean' ? next.autoCheckpoint : this.config.autoCheckpoint;
    next.checkpointMaxCount = clampInt(next.checkpointMaxCount, 1, 200, this.config.checkpointMaxCount);
    next.checkpointMaxTotalMb = clampInt(next.checkpointMaxTotalMb, 20, 2048, this.config.checkpointMaxTotalMb);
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
    next.modelCooldownSec = clampInt(next.modelCooldownSec, 0, 1800, this.config.modelCooldownSec);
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

  /**
   * Resolve matched project/workspace profile.
   * Priority: repo-local `.dsh-commander.json` > saved `workspaceProfiles` (by workspaceId or longest cwd prefix).
   */
  resolveWorkspaceProfile(cwd, workspaceId = '') {
    const profiles = Array.isArray(this.config.workspaceProfiles) ? this.config.workspaceProfiles : [];
    const normCwd = normalizePathForMatch(cwd);
    let bestConfigProfile = null;
    let bestScore = -1;

    for (const p of profiles) {
      if (workspaceId && p.workspaceId && p.workspaceId === workspaceId) {
        if (10000 > bestScore) {
          bestScore = 10000;
          bestConfigProfile = p;
        }
      }
      if (normCwd && p.matchCwd) {
        const normP = normalizePathForMatch(p.matchCwd);
        if (normCwd === normP || normCwd.startsWith(`${normP}/`)) {
          const score = normP.length;
          if (score > bestScore) {
            bestScore = score;
            bestConfigProfile = p;
          }
        }
      }
    }

    const repoLocal = loadRepoProfile(cwd);
    if (!bestConfigProfile && !repoLocal) return null;
    if (bestConfigProfile && !repoLocal) return { ...bestConfigProfile, source: 'config-profile' };
    if (!bestConfigProfile && repoLocal) return repoLocal;

    // Merge: repo-local overrides config profile where non-empty
    const merged = { ...bestConfigProfile };
    for (const k of ['verifyCommand', 'permissionPreset', 'provider', 'model', 'reasoningEffort']) {
      if (repoLocal[k]) merged[k] = repoLocal[k];
    }
    if (repoLocal.verifyTimeoutSec > 0) merged.verifyTimeoutSec = repoLocal.verifyTimeoutSec;
    if (repoLocal.maxVerifyRetries >= 0) merged.maxVerifyRetries = repoLocal.maxVerifyRetries;
    if (repoLocal.maxTaskTokens >= 0) merged.maxTaskTokens = repoLocal.maxTaskTokens;
    if (repoLocal.maxTaskDurationMin >= 0) merged.maxTaskDurationMin = repoLocal.maxTaskDurationMin;
    if (repoLocal.roleModels) {
      merged.roleModels = {
        coding: repoLocal.roleModels.coding || merged.roleModels?.coding || null,
        vision: repoLocal.roleModels.vision || merged.roleModels?.vision || null,
        reasoning: repoLocal.roleModels.reasoning || merged.roleModels?.reasoning || null,
      };
    }
    merged.source = `${bestConfigProfile.name} + .dsh-commander.json`;
    return merged;
  }

  loadTasks() {
    const saved = readJsonSafe(this.tasksPath, null);
    return Array.isArray(saved?.tasks) ? saved.tasks.slice(0, MAX_TASKS) : [];
  }

  persistTasks() {
    if (this._tasksPersistTimer) {
      clearTimeout(this._tasksPersistTimer);
      this._tasksPersistTimer = null;
    }
    this._tasksDirty = false;
    atomicWriteJson(this.tasksPath, {
      version: 4,
      updatedAt: new Date().toISOString(),
      tasks: this.tasks.slice(0, MAX_TASKS),
    });
  }

  scheduleTasksPersist(delayMs = 600) {
    this._tasksDirty = true;
    if (this._tasksPersistTimer) return;
    this._tasksPersistTimer = setTimeout(() => {
      this._tasksPersistTimer = null;
      if (this._tasksDirty) {
        try { this.persistTasks(); } catch { /* ignore */ }
      }
    }, delayMs);
    this._tasksPersistTimer.unref?.();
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
    let evicted = [];
    if (this.tasks.length > MAX_TASKS) {
      evicted = this.tasks.slice(MAX_TASKS);
      this.tasks.length = MAX_TASKS;
    }
    this.persistTasks();
    if (evicted.length > 0 && typeof this.onTasksEvicted === 'function') {
      try { this.onTasksEvicted(evicted); } catch { /* ignore */ }
    }
    return this.tasks[0];
  }

  touchTaskActivity(sessionId, patch = {}, { persist = false } = {}) {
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
    if (persist) {
      this.persistTasks();
    } else {
      this.scheduleTasksPersist(600);
    }
    return this.tasks[idx];
  }

  getTask(sessionId) {
    return this.tasks.find((t) => t.sessionId === sessionId) || null;
  }

  /**
   * Update non-ordering metadata fields (e.g. changesSummary) in place without reordering
   * the task list or mutating updatedAt / elapsed duration.
   */
  patchTaskInPlace(sessionId, patch = {}) {
    const idx = this.tasks.findIndex((t) => t.sessionId === sessionId);
    if (idx < 0) return null;
    this.tasks[idx] = { ...this.tasks[idx], ...patch };
    this.scheduleTasksPersist(600);
    return this.tasks[idx];
  }

  deleteTask(sessionId) {
    const idx = this.tasks.findIndex((t) => t.sessionId === sessionId);
    if (idx < 0) return false;
    this.tasks.splice(idx, 1);
    this.persistTasks();
    return true;
  }

  clearCompletedTasks() {
    const removed = this.tasks.filter((t) => !['running', 'input-required', 'queued'].includes(t.status));
    this.tasks = this.tasks.filter((t) => ['running', 'input-required', 'queued'].includes(t.status));
    this.persistTasks();
    if (removed.length > 0 && typeof this.onTasksEvicted === 'function') {
      try { this.onTasksEvicted(removed); } catch { /* ignore */ }
    }
    return { remaining: this.tasks, removed };
  }

  loadMetrics() {
    const saved = readJsonSafe(this.metricsPath, null);
    if (saved && saved.days && typeof saved.days === 'object') return saved;
    return { version: 1, days: {} };
  }

  persistMetrics() {
    if (this._metricsPersistTimer) {
      clearTimeout(this._metricsPersistTimer);
      this._metricsPersistTimer = null;
    }
    this._metricsDirty = false;
    const keys = Object.keys(this.metrics.days).sort();
    while (keys.length > 30) {
      delete this.metrics.days[keys.shift()];
    }
    atomicWriteJson(this.metricsPath, this.metrics);
  }

  scheduleMetricsPersist(delayMs = 600) {
    this._metricsDirty = true;
    if (this._metricsPersistTimer) return;
    this._metricsPersistTimer = setTimeout(() => {
      this._metricsPersistTimer = null;
      if (this._metricsDirty) {
        try { this.persistMetrics(); } catch { /* ignore */ }
      }
    }, delayMs);
    this._metricsPersistTimer.unref?.();
  }

  flush() {
    if (this._tasksDirty) {
      try { this.persistTasks(); } catch { /* ignore */ }
    }
    if (this._metricsDirty) {
      try { this.persistMetrics(); } catch { /* ignore */ }
    }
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
    immediate = false,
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
    if (immediate) {
      this.persistMetrics();
    } else {
      this.scheduleMetricsPersist(600);
    }
  }

  estimateModelCost(modelKey, inputTokens, outputTokens) {
    const pricing = this.config.modelPricing || {};
    const entry = pricing[modelKey] || pricing[modelKey.split('/').pop()] || null;
    if (!entry) return null;
    const cost = ((Number(inputTokens) || 0) / 1e6) * (Number(entry.inputPerM) || 0)
      + ((Number(outputTokens) || 0) / 1e6) * (Number(entry.outputPerM) || 0);
    return Math.round(cost * 10000) / 10000;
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
      estimatedCost: 0,
    });
    const todayRaw = this.metrics.days[today] || {};
    const todayStats = { ...emptyBucket(), ...todayRaw };
    delete todayStats.byModel;

    // Estimate today's cost from today's byModel map
    let todayCost = 0;
    let hasCostData = false;
    for (const [mk, mv] of Object.entries(todayRaw.byModel || {})) {
      const c = this.estimateModelCost(mk, mv.inputTokens, mv.outputTokens);
      if (c !== null) {
        todayCost += c;
        hasCostData = true;
      }
    }
    todayStats.estimatedCost = hasCostData ? Math.round(todayCost * 10000) / 10000 : null;

    const last7 = emptyBucket();
    const byModelMap = {};
    const cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
    let last7Cost = 0;
    let last7HasCost = false;

    for (const [dayStr, d] of Object.entries(this.metrics.days || {})) {
      const ts = Date.parse(`${dayStr}T00:00:00Z`);
      if (Number.isFinite(ts) && ts < cutoffMs) continue;
      for (const k of Object.keys(last7)) {
        if (k === 'estimatedCost') continue;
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
      .map((item) => {
        const c = this.estimateModelCost(item.model, item.inputTokens, item.outputTokens);
        if (c !== null) {
          last7Cost += c;
          last7HasCost = true;
        }
        return { ...item, estimatedCost: c };
      })
      .sort((a, b) => (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens))
      .slice(0, 8);

    last7.estimatedCost = last7HasCost ? Math.round(last7Cost * 10000) / 10000 : null;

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

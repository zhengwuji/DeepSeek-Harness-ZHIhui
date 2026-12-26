import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSafetyGlobs } from './safety-guard.js';
import { DEFAULT_WEBHOOK_EVENTS, WEBHOOK_TYPES } from './webhook-notifier.js';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const ARCHIVE_CHUNK_BYTES = 64 * 1024;
export const MAX_BATCH_RECORDS = 100;

export const PLUGIN_ID = 'dsh-commander';
export const PLUGIN_VERSION = '13.0.0';
export const BRIDGE_PROTOCOL_VERSION = 2;
export const DEFAULT_PORT = 19731;
export const MAX_TASKS = 50;
export const MAX_FALLBACK_MODELS = 3;
export const MAX_FAVORITE_MODELS = 8;
export const MAX_WORKSPACE_PROFILES = 50;

export const DEFAULT_MODEL_PRICING = {
  'deepseek-chat': { inputPerM: 0.27, outputPerM: 1.1, cacheReadPer1M: 0.07, cacheWritePer1M: 0.27 },
  'deepseek-reasoner': { inputPerM: 0.55, outputPerM: 2.19, cacheReadPer1M: 0.14, cacheWritePer1M: 0.55 },
  'gpt-4o': { inputPerM: 2.5, outputPerM: 10, cacheReadPer1M: 1.25, cacheWritePer1M: 2.5 },
  'gpt-4.1': { inputPerM: 2, outputPerM: 8, cacheReadPer1M: 0.5, cacheWritePer1M: 2 },
  'gpt-5': { inputPerM: 1.25, outputPerM: 10, cacheReadPer1M: 0.125, cacheWritePer1M: 1.25 },
  'claude-sonnet-4': { inputPerM: 3, outputPerM: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 },
  'claude-opus-4': { inputPerM: 15, outputPerM: 75, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75 },
  'gemini-2.5-pro': { inputPerM: 1.25, outputPerM: 10, cacheReadPer1M: 0.3125, cacheWritePer1M: 1.25 },
  'gemini-2.5-flash': { inputPerM: 0.3, outputPerM: 2.5, cacheReadPer1M: 0.075, cacheWritePer1M: 0.3 },
  'qwen': { inputPerM: 0.4, outputPerM: 1.2, cacheReadPer1M: 0.08, cacheWritePer1M: 0.4 },
  'glm': { inputPerM: 0.5, outputPerM: 2, cacheReadPer1M: 0.1, cacheWritePer1M: 0.5 },
};

export const DEFAULT_TASK_TEMPLATES = [
  {
    id: 'bug-fix',
    name: '缺陷修复',
    description: '定位根因并做最小化外科手术式修复，补充回归测试。',
    promptPrefix: '请先定位根因，再进行最小化、安全且无副作用的修复，并补充或运行相关回归测试确认问题彻底解决。',
    role: 'coding',
    verifyCommand: '',
    priority: 5,
    builtin: true,
  },
  {
    id: 'add-tests',
    name: '补充测试',
    description: '为指定模块补充核心路径与边界条件单元测试。',
    promptPrefix: '请为目标模块补充覆盖正常路径、异常分支与边界条件的单元测试，并确保全部测试通过。',
    role: 'coding',
    verifyCommand: '',
    priority: 0,
    builtin: true,
  },
  {
    id: 'ui-polish',
    name: '界面打磨',
    description: '优化布局、视觉层次、交互反馈与可访问性。',
    promptPrefix: '请在保持现有功能结构的前提下优化界面布局、视觉对比度、交互反馈与窄屏适配，并核查控制台无报错。',
    role: 'vision',
    verifyCommand: '',
    priority: 0,
    builtin: true,
  },
  {
    id: 'code-review',
    name: '代码审查',
    description: '审查安全性、边界条件、性能隐患与可维护性。',
    promptPrefix: '请从正确性、安全性、竞态/资源泄漏、边界条件与可维护性角度深入审查目标代码，给出可执行修复方案并完成关键修复。',
    role: 'reasoning',
    verifyCommand: '',
    priority: 2,
    builtin: true,
  },
];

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

export function resolveLegacyMcpServerPath() {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'dsh-commander', 'server', 'mcp-server.mjs');
}

export function resolveMcpServerPath(stateDir = resolveStateDir()) {
  const staged = path.join(stateDir, 'runtime', 'mcp-server.mjs');
  if (fs.existsSync(staged)) return staged;
  const legacy = resolveLegacyMcpServerPath();
  if (fs.existsSync(legacy)) return legacy;
  return staged;
}

export function resolveReadonlyMcpServerPath(stateDir = resolveStateDir()) {
  return path.join(stateDir, 'runtime', 'mcp-readonly.mjs');
}

export function resolveReadonlyBridgeFile(stateDir = resolveStateDir()) {
  return path.join(stateDir, 'readonly-bridge.json');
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
  const roundRate = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v * 10000) / 10000 : 0);
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = String(key || '').trim();
    if (!cleanKey || !val || typeof val !== 'object') continue;
    const inputPerM = Number(val.inputPerM);
    const outputPerM = Number(val.outputPerM);
    const cacheReadRaw = val.cacheReadPer1M !== undefined ? val.cacheReadPer1M : val.cacheReadPerM;
    const cacheWriteRaw = val.cacheWritePer1M !== undefined ? val.cacheWritePer1M : val.cacheWritePerM;
    const cacheReadPer1M = Number(cacheReadRaw);
    const cacheWritePer1M = Number(cacheWriteRaw);
    if (
      !Number.isFinite(inputPerM)
      && !Number.isFinite(outputPerM)
      && !Number.isFinite(cacheReadPer1M)
      && !Number.isFinite(cacheWritePer1M)
    ) continue;
    const entry = {
      inputPerM: roundRate(inputPerM),
      outputPerM: roundRate(outputPerM),
    };
    if (Number.isFinite(cacheReadPer1M) && cacheReadPer1M >= 0) {
      entry.cacheReadPer1M = roundRate(cacheReadPer1M);
    }
    if (Number.isFinite(cacheWritePer1M) && cacheWritePer1M >= 0) {
      entry.cacheWritePer1M = roundRate(cacheWritePer1M);
    }
    out[cleanKey] = entry;
  }
  return out;
}

function sanitizeTemplate(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim().slice(0, 64)
    : `tpl_${idx}_${Date.now().toString(36)}`;
  const name = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim().slice(0, 48)
    : id;
  const role = ['coding', 'vision', 'reasoning', ''].includes(raw.role) ? raw.role : '';
  return {
    id,
    name,
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '',
    promptPrefix: typeof raw.promptPrefix === 'string' ? raw.promptPrefix.trim().slice(0, 2000) : '',
    role,
    verifyCommand: typeof raw.verifyCommand === 'string' ? raw.verifyCommand.trim().slice(0, 500) : '',
    priority: clampInt(raw.priority, -10, 10, 0),
    builtin: Boolean(raw.builtin),
  };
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
    fastVerifyCommand: typeof raw.fastVerifyCommand === 'string' ? raw.fastVerifyCommand.trim().slice(0, 500) : '',
    fullVerifyCommand: typeof raw.fullVerifyCommand === 'string' ? raw.fullVerifyCommand.trim().slice(0, 500) : '',
    verifyTimeoutSec: parseOptionalInt(raw.verifyTimeoutSec, 10, 600, 0),
    maxVerifyRetries: parseOptionalInt(raw.maxVerifyRetries, 0, 5, -1),
    blockedPathGlobs: normalizeSafetyGlobs(raw.blockedPathGlobs),
    maxChangedFiles: parseOptionalInt(raw.maxChangedFiles, 0, 5000, -1),
    safetyMode: raw.safetyMode === 'block' || raw.safetyMode === 'warn' ? raw.safetyMode : '',
    permissionPreset: typeof raw.permissionPreset === 'string' ? raw.permissionPreset.trim().slice(0, 64) : '',
    provider: typeof raw.provider === 'string' ? raw.provider.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort.trim() : '',
    roleModels: raw.roleModels ? sanitizeRoleModels(raw.roleModels) : null,
    maxTaskTokens: parseOptionalInt(raw.maxTaskTokens, 0, 50000000, -1),
    maxTaskTurns: parseOptionalInt(raw.maxTaskTurns, 0, 100, -1),
    maxTaskDurationMin: parseOptionalInt(raw.maxTaskDurationMin, 0, 480, -1),
    autoVerifyEnabled: typeof raw.autoVerifyEnabled === 'boolean' ? raw.autoVerifyEnabled : null,
    priority: raw.priority === undefined || raw.priority === null || raw.priority === ''
      ? 0
      : clampInt(raw.priority, -10, 10, 0),
    defaultTemplateId: typeof raw.defaultTemplateId === 'string' ? raw.defaultTemplateId.trim().slice(0, 64) : '',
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

export function parseLocalDayStartMs(dayStr) {
  if (typeof dayStr !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayStr.trim());
  if (!m) return NaN;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return NaN;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return NaN;
  return dt.getTime();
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
    fastVerifyCommand: '',
    fullVerifyCommand: '',
    maxVerifyRetries: 2,
    verifyTimeoutSec: 120,
    safetyGuardEnabled: false,
    safetyMode: 'warn', // 'warn' | 'block'
    blockedPathGlobs: [],
    maxChangedFiles: 0,
    budgetGuardEnabled: false,
    maxTaskTokens: 500000,
    maxTaskTurns: 12,
    maxTaskDurationMin: 45,
    modelCooldownSec: 240,
    modelPricing: {},
    workspaceProfiles: [],
    maxConcurrentTasks: 3,
    workspaceSerialLock: true,
    queuePaused: false,
    autoResumeOnRestart: false,
    desktopNotificationsEnabled: true,
    notifySound: false,
    webhookEnabled: false,
    webhookType: 'generic', // 'generic' | 'feishu' | 'dingtalk' | 'wecom' | 'telegram'
    webhookUrl: '',
    webhookSecret: '',
    webhookTelegramChatId: '',
    webhookEvents: [...DEFAULT_WEBHOOK_EVENTS],
    stallThresholdSec: 180,
    approvalTimeoutSec: 600,
    readonlyEnabled: false,
    readonlyAllowedProjects: [],
    port: DEFAULT_PORT,
    commanderWorkflowPrompt: DEFAULT_COMMANDER_WORKFLOW_PROMPT,
    workerDeliveryPrompt: DEFAULT_WORKER_DELIVERY_PROMPT,
    promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
    autoAttachWorkerPrompt: true,
    updatedAt: new Date().toISOString(),
  };
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const uniq = `${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}`;
  const tmp = `${filePath}.${uniq}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, payload, 'utf8');

  const maxRetries = 6;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && attempt < maxRetries) {
        sleepSync(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  const code = lastErr?.code ? ` [${lastErr.code}]` : '';
  throw new Error(`Atomic write failed for ${filePath}${code}: ${lastErr?.message || String(lastErr)}`);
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
    this.readonlyBridgePath = path.join(stateDir, 'readonly-bridge.json');
    this.runtimeDir = path.join(stateDir, 'runtime');
    this.runtimeManifestPath = path.join(this.runtimeDir, 'runtime-manifest.json');
    this.tasksPath = path.join(stateDir, 'tasks.json');
    this.tasksArchivePath = path.join(stateDir, 'tasks-archive.jsonl');
    this.modelHealthPath = path.join(stateDir, 'model-health.json');
    this.metricsPath = path.join(stateDir, 'metrics.json');
    this.templatesPath = path.join(stateDir, 'templates.json');
    this.worktreesPath = path.join(stateDir, 'worktrees.json');
    this.activeTasksPath = path.join(stateDir, 'active-tasks.json');
    this.idempotencyPath = path.join(stateDir, 'idempotency-keys.json');
    this.batchesPath = path.join(stateDir, 'batches.json');
    this.checkpointsDir = path.join(stateDir, 'checkpoints');
    this.config = this.loadConfig();
    this.tasks = this.loadTasks();
    this.metrics = this.loadMetrics();
    this.templates = this._loadCustomTemplates();
    this.token = randomBytes(24).toString('hex');
    this.readonlyToken = '';
    this.expectedMcpHash = '';
    this.expectedReadonlyMcpHash = '';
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
      fastVerifyCommand: typeof saved.fastVerifyCommand === 'string' ? saved.fastVerifyCommand : '',
      fullVerifyCommand: typeof saved.fullVerifyCommand === 'string' ? saved.fullVerifyCommand : '',
      maxVerifyRetries: clampInt(saved.maxVerifyRetries, 0, 5, 2),
      verifyTimeoutSec: clampInt(saved.verifyTimeoutSec, 10, 600, 120),
      safetyGuardEnabled: typeof saved.safetyGuardEnabled === 'boolean' ? saved.safetyGuardEnabled : false,
      safetyMode: saved.safetyMode === 'block' ? 'block' : 'warn',
      blockedPathGlobs: normalizeSafetyGlobs(saved.blockedPathGlobs),
      maxChangedFiles: clampInt(saved.maxChangedFiles, 0, 5000, 0),
      budgetGuardEnabled: typeof saved.budgetGuardEnabled === 'boolean' ? saved.budgetGuardEnabled : false,
      maxTaskTokens: clampInt(saved.maxTaskTokens, 0, 50000000, 500000),
      maxTaskTurns: clampInt(saved.maxTaskTurns, 0, 100, 12),
      maxTaskDurationMin: clampInt(saved.maxTaskDurationMin, 0, 480, 45),
      modelCooldownSec: clampInt(saved.modelCooldownSec, 0, 1800, 240),
      modelPricing: sanitizeModelPricing(saved.modelPricing),
      workspaceProfiles: profiles,
      maxConcurrentTasks: clampInt(saved.maxConcurrentTasks, 1, 6, 3),
      workspaceSerialLock: typeof saved.workspaceSerialLock === 'boolean' ? saved.workspaceSerialLock : true,
      queuePaused: typeof saved.queuePaused === 'boolean' ? saved.queuePaused : false,
      autoResumeOnRestart: typeof saved.autoResumeOnRestart === 'boolean' ? saved.autoResumeOnRestart : false,
      desktopNotificationsEnabled: typeof saved.desktopNotificationsEnabled === 'boolean' ? saved.desktopNotificationsEnabled : true,
      notifySound: typeof saved.notifySound === 'boolean' ? saved.notifySound : false,
      webhookEnabled: typeof saved.webhookEnabled === 'boolean' ? saved.webhookEnabled : false,
      webhookType: WEBHOOK_TYPES.includes(saved.webhookType) ? saved.webhookType : 'generic',
      webhookUrl: typeof saved.webhookUrl === 'string' ? saved.webhookUrl.trim().slice(0, 1024) : '',
      webhookSecret: typeof saved.webhookSecret === 'string' ? saved.webhookSecret.slice(0, 256) : '',
      webhookTelegramChatId: typeof saved.webhookTelegramChatId === 'string' ? saved.webhookTelegramChatId.trim().slice(0, 128) : '',
      webhookEvents: Array.isArray(saved.webhookEvents)
        ? saved.webhookEvents.filter((e) => typeof e === 'string' && DEFAULT_WEBHOOK_EVENTS.includes(e))
        : [...DEFAULT_WEBHOOK_EVENTS],
      stallThresholdSec: clampInt(saved.stallThresholdSec, 30, 3600, 180),
      approvalTimeoutSec: clampInt(saved.approvalTimeoutSec, 60, 7200, 600),
      readonlyEnabled: typeof saved.readonlyEnabled === 'boolean' ? saved.readonlyEnabled : false,
      readonlyAllowedProjects: Array.isArray(saved.readonlyAllowedProjects)
        ? saved.readonlyAllowedProjects.map((p) => String(p || '').trim()).filter(Boolean).slice(0, 100)
        : [],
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
    next.fastVerifyCommand = typeof next.fastVerifyCommand === 'string' ? next.fastVerifyCommand.trim() : '';
    next.fullVerifyCommand = typeof next.fullVerifyCommand === 'string' ? next.fullVerifyCommand.trim() : '';
    next.maxVerifyRetries = clampInt(next.maxVerifyRetries, 0, 5, this.config.maxVerifyRetries);
    next.verifyTimeoutSec = clampInt(next.verifyTimeoutSec, 10, 600, this.config.verifyTimeoutSec);
    next.safetyGuardEnabled = typeof next.safetyGuardEnabled === 'boolean' ? next.safetyGuardEnabled : this.config.safetyGuardEnabled;
    next.safetyMode = next.safetyMode === 'block' ? 'block' : 'warn';
    if (patch?.blockedPathGlobs !== undefined) {
      next.blockedPathGlobs = normalizeSafetyGlobs(patch.blockedPathGlobs);
    } else {
      next.blockedPathGlobs = normalizeSafetyGlobs(this.config.blockedPathGlobs);
    }
    next.maxChangedFiles = clampInt(next.maxChangedFiles, 0, 5000, this.config.maxChangedFiles);
    next.budgetGuardEnabled = typeof next.budgetGuardEnabled === 'boolean' ? next.budgetGuardEnabled : this.config.budgetGuardEnabled;
    next.maxTaskTokens = clampInt(next.maxTaskTokens, 0, 50000000, this.config.maxTaskTokens);
    next.maxTaskTurns = clampInt(next.maxTaskTurns, 0, 100, this.config.maxTaskTurns);
    next.maxTaskDurationMin = clampInt(next.maxTaskDurationMin, 0, 480, this.config.maxTaskDurationMin);
    next.modelCooldownSec = clampInt(next.modelCooldownSec, 0, 1800, this.config.modelCooldownSec);
    next.maxConcurrentTasks = clampInt(next.maxConcurrentTasks, 1, 6, this.config.maxConcurrentTasks);
    next.workspaceSerialLock = typeof next.workspaceSerialLock === 'boolean' ? next.workspaceSerialLock : this.config.workspaceSerialLock;
    next.queuePaused = typeof next.queuePaused === 'boolean' ? next.queuePaused : this.config.queuePaused;
    next.autoResumeOnRestart = typeof next.autoResumeOnRestart === 'boolean' ? next.autoResumeOnRestart : this.config.autoResumeOnRestart;
    next.desktopNotificationsEnabled = typeof next.desktopNotificationsEnabled === 'boolean'
      ? next.desktopNotificationsEnabled
      : this.config.desktopNotificationsEnabled;
    next.notifySound = typeof next.notifySound === 'boolean' ? next.notifySound : this.config.notifySound;
    next.webhookEnabled = typeof next.webhookEnabled === 'boolean' ? next.webhookEnabled : this.config.webhookEnabled;
    next.webhookType = WEBHOOK_TYPES.includes(next.webhookType) ? next.webhookType : (this.config.webhookType || 'generic');
    next.webhookUrl = typeof next.webhookUrl === 'string' ? next.webhookUrl.trim().slice(0, 1024) : '';
    next.webhookSecret = typeof next.webhookSecret === 'string' ? next.webhookSecret.slice(0, 256) : '';
    next.webhookTelegramChatId = typeof next.webhookTelegramChatId === 'string' ? next.webhookTelegramChatId.trim().slice(0, 128) : '';
    if (Array.isArray(patch?.webhookEvents)) {
      next.webhookEvents = patch.webhookEvents.filter((e) => typeof e === 'string' && DEFAULT_WEBHOOK_EVENTS.includes(e));
    } else if (!Array.isArray(next.webhookEvents)) {
      next.webhookEvents = [...DEFAULT_WEBHOOK_EVENTS];
    }
    next.stallThresholdSec = clampInt(next.stallThresholdSec, 30, 3600, this.config.stallThresholdSec);
    next.approvalTimeoutSec = clampInt(next.approvalTimeoutSec, 60, 7200, this.config.approvalTimeoutSec ?? 600);
    next.readonlyEnabled = typeof next.readonlyEnabled === 'boolean' ? next.readonlyEnabled : Boolean(this.config.readonlyEnabled);
    if (Array.isArray(patch?.readonlyAllowedProjects)) {
      next.readonlyAllowedProjects = patch.readonlyAllowedProjects
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .slice(0, 100);
    } else if (!Array.isArray(next.readonlyAllowedProjects)) {
      next.readonlyAllowedProjects = [];
    }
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
    let bestCwdLen = -1;
    let bestWsMatched = false;

    for (const p of profiles) {
      let cwdLen = 0;
      let wsMatched = false;
      if (workspaceId && p.workspaceId && p.workspaceId === workspaceId) {
        wsMatched = true;
      }
      if (normCwd && p.matchCwd) {
        const normP = normalizePathForMatch(p.matchCwd);
        if (normCwd === normP || normCwd.startsWith(`${normP}/`)) {
          cwdLen = normP.length;
        }
      }
      if (cwdLen === 0 && !wsMatched) continue;
      // Prefer longest normalized matchCwd over generic workspaceId match; break ties with workspaceId match.
      if (
        bestConfigProfile === null
        || cwdLen > bestCwdLen
        || (cwdLen === bestCwdLen && wsMatched && !bestWsMatched)
      ) {
        bestCwdLen = cwdLen;
        bestWsMatched = wsMatched;
        bestConfigProfile = p;
      }
    }

    const repoLocal = loadRepoProfile(cwd);
    if (!bestConfigProfile && !repoLocal) return null;
    if (bestConfigProfile && !repoLocal) return { ...bestConfigProfile, source: 'config-profile' };
    if (!bestConfigProfile && repoLocal) return repoLocal;

    // Merge: repo-local overrides config profile where non-empty
    const merged = { ...bestConfigProfile };
    for (const k of ['verifyCommand', 'permissionPreset', 'provider', 'model', 'reasoningEffort', 'defaultTemplateId']) {
      if (repoLocal[k]) merged[k] = repoLocal[k];
    }
    if (repoLocal.verifyTimeoutSec > 0) merged.verifyTimeoutSec = repoLocal.verifyTimeoutSec;
    if (repoLocal.maxVerifyRetries >= 0) merged.maxVerifyRetries = repoLocal.maxVerifyRetries;
    if (repoLocal.maxTaskTokens >= 0) merged.maxTaskTokens = repoLocal.maxTaskTokens;
    if (repoLocal.maxTaskTurns >= 0) merged.maxTaskTurns = repoLocal.maxTaskTurns;
    if (repoLocal.maxTaskDurationMin >= 0) merged.maxTaskDurationMin = repoLocal.maxTaskDurationMin;
    if (typeof repoLocal.autoVerifyEnabled === 'boolean') merged.autoVerifyEnabled = repoLocal.autoVerifyEnabled;
    if (repoLocal.priority !== 0) merged.priority = repoLocal.priority;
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
      this.appendArchivedTasks(evicted);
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
    cacheReadTokens = 0,
    cacheWriteTokens = 0,
    durationSec = 0,
    modelKey = '',
    projectKey = '',
    cwd = '',
    title = '',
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
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        durationSec: 0,
        byModel: {},
        byProject: {},
      };
    }
    const d = this.metrics.days[day];
    if (!d.byModel || typeof d.byModel !== 'object') d.byModel = {};
    if (!d.byProject || typeof d.byProject !== 'object') d.byProject = {};
    d.cacheReadTokens = Number(d.cacheReadTokens) || 0;
    d.cacheWriteTokens = Number(d.cacheWriteTokens) || 0;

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
    d.cacheReadTokens += cacheReadTokens;
    d.cacheWriteTokens += cacheWriteTokens;
    d.durationSec += durationSec;
    if (modelKey) {
      if (!d.byModel[modelKey]) {
        d.byModel[modelKey] = {
          dispatches: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          durationSec: 0,
        };
      }
      const m = d.byModel[modelKey];
      m.dispatches += dispatches;
      m.inputTokens += inputTokens;
      m.outputTokens += outputTokens;
      m.cacheReadTokens = (Number(m.cacheReadTokens) || 0) + cacheReadTokens;
      m.cacheWriteTokens = (Number(m.cacheWriteTokens) || 0) + cacheWriteTokens;
      m.durationSec += durationSec;
    }
    const resolvedProject = String(projectKey || cwd || title || '').trim();
    if (resolvedProject) {
      if (!d.byProject[resolvedProject]) {
        d.byProject[resolvedProject] = {
          dispatches: 0,
          succeeded: 0,
          failed: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          durationSec: 0,
        };
      }
      const p = d.byProject[resolvedProject];
      p.dispatches += dispatches;
      p.succeeded += succeeded;
      p.failed += failed;
      p.inputTokens += inputTokens;
      p.outputTokens += outputTokens;
      p.cacheReadTokens = (Number(p.cacheReadTokens) || 0) + cacheReadTokens;
      p.cacheWriteTokens = (Number(p.cacheWriteTokens) || 0) + cacheWriteTokens;
      p.durationSec += durationSec;
    }
    if (immediate) {
      this.persistMetrics();
    } else {
      this.scheduleMetricsPersist(600);
    }
  }

  recordUsage(opts = {}) {
    return this.recordMetric(opts);
  }

  resolveModelPricing(modelKey) {
    if (!modelKey || typeof modelKey !== 'string') return null;
    const keyLower = modelKey.toLowerCase();
    const baseKey = modelKey.split('/').pop();
    const baseLower = baseKey.toLowerCase();
    const userPricing = this.config.modelPricing || {};

    if (userPricing[modelKey]) return { entry: userPricing[modelKey], isDefault: false };
    if (userPricing[baseKey]) return { entry: userPricing[baseKey], isDefault: false };

    const userSubKeys = Object.keys(userPricing).sort((a, b) => b.length - a.length);
    for (const k of userSubKeys) {
      const kl = k.toLowerCase();
      if (keyLower.includes(kl) || baseLower.includes(kl)) {
        return { entry: userPricing[k], isDefault: false };
      }
    }

    if (DEFAULT_MODEL_PRICING[modelKey]) return { entry: DEFAULT_MODEL_PRICING[modelKey], isDefault: true };
    if (DEFAULT_MODEL_PRICING[baseKey]) return { entry: DEFAULT_MODEL_PRICING[baseKey], isDefault: true };

    const defaultSubKeys = Object.keys(DEFAULT_MODEL_PRICING).sort((a, b) => b.length - a.length);
    for (const k of defaultSubKeys) {
      const kl = k.toLowerCase();
      if (keyLower.includes(kl) || baseLower.includes(kl)) {
        return { entry: DEFAULT_MODEL_PRICING[k], isDefault: true };
      }
    }
    return null;
  }

  estimateCost(modelKey, usage = {}) {
    const resolved = this.resolveModelPricing(modelKey);
    if (!resolved) return null;
    const { entry } = resolved;
    const inputTokens = Number(usage?.inputTokens) || 0;
    const outputTokens = Number(usage?.outputTokens) || 0;
    const cacheReadTokens = Number(usage?.cacheReadTokens) || 0;
    const cacheWriteTokens = Number(usage?.cacheWriteTokens) || 0;
    const cacheReadRate = entry.cacheReadPer1M !== undefined ? Number(entry.cacheReadPer1M) : 0;
    const cacheWriteRate = entry.cacheWritePer1M !== undefined ? Number(entry.cacheWritePer1M) : 0;
    const cost = (inputTokens / 1e6) * (Number(entry.inputPerM) || 0)
      + (outputTokens / 1e6) * (Number(entry.outputPerM) || 0)
      + (cacheReadTokens / 1e6) * (Number.isFinite(cacheReadRate) ? cacheReadRate : 0)
      + (cacheWriteTokens / 1e6) * (Number.isFinite(cacheWriteRate) ? cacheWriteRate : 0);
    return Math.round(cost * 10000) / 10000;
  }

  estimateModelCost(modelKey, inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0) {
    return this.estimateCost(modelKey, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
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
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      durationSec: 0,
      estimatedCost: 0,
    });
    const todayRaw = this.metrics.days[today] || {};
    const todayStats = { ...emptyBucket(), ...todayRaw };
    delete todayStats.byModel;
    delete todayStats.byProject;

    const estimatedModelsSet = new Set();

    // Estimate today's cost from today's byModel map
    let todayCost = 0;
    let hasCostData = false;
    for (const [mk, mv] of Object.entries(todayRaw.byModel || {})) {
      const resolved = this.resolveModelPricing(mk);
      const c = this.estimateCost(mk, mv);
      if (c !== null) {
        todayCost += c;
        hasCostData = true;
        if (resolved?.isDefault) estimatedModelsSet.add(mk);
      }
    }
    todayStats.estimatedCost = hasCostData ? Math.round(todayCost * 10000) / 10000 : null;

    const last7 = emptyBucket();
    const byModelMap = {};
    const byProjectMap = {};
    const cutoffDate = new Date();
    cutoffDate.setHours(0, 0, 0, 0);
    cutoffDate.setDate(cutoffDate.getDate() - 6);
    const cutoffMs = cutoffDate.getTime();
    let last7Cost = 0;
    let last7HasCost = false;

    for (const [dayStr, d] of Object.entries(this.metrics.days || {})) {
      const ts = parseLocalDayStartMs(dayStr);
      if (Number.isFinite(ts) && ts < cutoffMs) continue;
      for (const k of Object.keys(last7)) {
        if (k === 'estimatedCost') continue;
        last7[k] += Number(d[k]) || 0;
      }
      for (const [mk, mv] of Object.entries(d.byModel || {})) {
        if (!byModelMap[mk]) {
          byModelMap[mk] = {
            model: mk,
            dispatches: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            durationSec: 0,
          };
        }
        byModelMap[mk].dispatches += Number(mv.dispatches) || 0;
        byModelMap[mk].inputTokens += Number(mv.inputTokens) || 0;
        byModelMap[mk].outputTokens += Number(mv.outputTokens) || 0;
        byModelMap[mk].cacheReadTokens += Number(mv.cacheReadTokens) || 0;
        byModelMap[mk].cacheWriteTokens += Number(mv.cacheWriteTokens) || 0;
        byModelMap[mk].durationSec += Number(mv.durationSec) || 0;
      }
      for (const [pk, pv] of Object.entries(d.byProject || {})) {
        if (!byProjectMap[pk]) {
          byProjectMap[pk] = {
            project: pk,
            dispatches: 0,
            succeeded: 0,
            failed: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            durationSec: 0,
          };
        }
        byProjectMap[pk].dispatches += Number(pv.dispatches) || 0;
        byProjectMap[pk].succeeded += Number(pv.succeeded) || 0;
        byProjectMap[pk].failed += Number(pv.failed) || 0;
        byProjectMap[pk].inputTokens += Number(pv.inputTokens) || 0;
        byProjectMap[pk].outputTokens += Number(pv.outputTokens) || 0;
        byProjectMap[pk].cacheReadTokens += Number(pv.cacheReadTokens) || 0;
        byProjectMap[pk].cacheWriteTokens += Number(pv.cacheWriteTokens) || 0;
        byProjectMap[pk].durationSec += Number(pv.durationSec) || 0;
      }
    }

    const byModel = Object.values(byModelMap)
      .map((item) => {
        const resolved = this.resolveModelPricing(item.model);
        const c = this.estimateCost(item.model, item);
        if (c !== null) {
          last7Cost += c;
          last7HasCost = true;
          if (resolved?.isDefault) estimatedModelsSet.add(item.model);
        }
        return { ...item, estimatedCost: c, costEstimated: Boolean(resolved?.isDefault) };
      })
      .sort((a, b) => (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens))
      .slice(0, 8);

    const byProject = Object.values(byProjectMap)
      .sort((a, b) => ((b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens)) || (b.dispatches - a.dispatches))
      .slice(0, 8);

    last7.estimatedCost = last7HasCost ? Math.round(last7Cost * 10000) / 10000 : null;

    return {
      todayDate: today,
      today: todayStats,
      last7Days: last7,
      byModel,
      byProject,
      costEstimatedModels: [...estimatedModelsSet],
    };
  }

  exportReport(format = 'json') {
    const summary = this.getStatsSummary();
    const normalized = String(format || 'json').toLowerCase();
    if (normalized === 'markdown' || normalized === 'md') {
      const fmtCost = (v) => (v === null || v === undefined ? 'N/A' : `$${Number(v).toFixed(4)}`);
      const lines = [
        `# DSH Commander Usage Report (${summary.todayDate})`,
        '',
        '## Summary',
        '',
        '| Window | Dispatches | Succeeded | Failed | Input Tokens | Output Tokens | Est. Cost |',
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
        `| Today | ${summary.today.dispatches} | ${summary.today.succeeded} | ${summary.today.failed} | ${summary.today.inputTokens} | ${summary.today.outputTokens} | ${fmtCost(summary.today.estimatedCost)} |`,
        `| Last 7 Days | ${summary.last7Days.dispatches} | ${summary.last7Days.succeeded} | ${summary.last7Days.failed} | ${summary.last7Days.inputTokens} | ${summary.last7Days.outputTokens} | ${fmtCost(summary.last7Days.estimatedCost)} |`,
      ];
      if (summary.byModel.length > 0) {
        lines.push('', '## By Model (Last 7 Days)', '', '| Model | Dispatches | Input Tokens | Output Tokens | Est. Cost |', '| --- | ---: | ---: | ---: | ---: |');
        for (const m of summary.byModel) {
          lines.push(`| ${m.model} | ${m.dispatches} | ${m.inputTokens} | ${m.outputTokens} | ${fmtCost(m.estimatedCost)} |`);
        }
      }
      if (summary.byProject.length > 0) {
        lines.push('', '## By Project (Last 7 Days)', '', '| Project | Dispatches | Succeeded | Failed | Input Tokens | Output Tokens |', '| --- | ---: | ---: | ---: | ---: | ---: |');
        for (const p of summary.byProject) {
          lines.push(`| ${p.project} | ${p.dispatches} | ${p.succeeded} | ${p.failed} | ${p.inputTokens} | ${p.outputTokens} |`);
        }
      }
      if (summary.costEstimatedModels.length > 0) {
        lines.push('', `> Note: Default reference pricing used for: ${summary.costEstimatedModels.join(', ')}`);
      }
      return `${lines.join('\n')}\n`;
    }
    return JSON.stringify({ exportedAt: new Date().toISOString(), ...summary }, null, 2);
  }

  _loadCustomTemplates() {
    const saved = readJsonSafe(this.templatesPath, null);
    if (!Array.isArray(saved?.templates)) return [];
    return saved.templates.map((t, i) => sanitizeTemplate({ ...t, builtin: false }, i)).filter(Boolean);
  }

  _persistTemplates() {
    atomicWriteJson(this.templatesPath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      templates: this.templates,
    });
  }

  listTemplates() {
    const map = new Map();
    for (const tpl of DEFAULT_TASK_TEMPLATES) {
      map.set(tpl.id, { ...tpl });
    }
    for (const tpl of this.templates) {
      map.set(tpl.id, { ...tpl });
    }
    return [...map.values()];
  }

  upsertTemplate(tpl) {
    const sanitized = sanitizeTemplate({ ...tpl, builtin: false }, this.templates.length);
    if (!sanitized) return null;
    const idx = this.templates.findIndex((t) => t.id === sanitized.id);
    if (idx >= 0) {
      this.templates[idx] = sanitized;
    } else {
      this.templates.push(sanitized);
    }
    this._persistTemplates();
    return sanitized;
  }

  deleteTemplate(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return false;
    const idx = this.templates.findIndex((t) => t.id === targetId);
    if (idx < 0) return false;
    this.templates.splice(idx, 1);
    this._persistTemplates();
    return true;
  }

  _readWorktreesDoc() {
    const saved = readJsonSafe(this.worktreesPath, null);
    return saved && saved.items && typeof saved.items === 'object' ? saved : { version: 1, items: {} };
  }

  saveWorktreeMeta(meta) {
    if (!meta || typeof meta !== 'object') return null;
    const id = String(meta.id || meta.worktreeId || '').trim();
    if (!id) throw new Error('saveWorktreeMeta requires meta.id');
    const doc = this._readWorktreesDoc();
    const record = { ...meta, id, updatedAt: new Date().toISOString() };
    doc.items[id] = record;
    atomicWriteJson(this.worktreesPath, doc);
    return record;
  }

  getWorktreeMeta(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    const doc = this._readWorktreesDoc();
    return doc.items[key] || null;
  }

  removeWorktreeMeta(id) {
    const key = String(id || '').trim();
    if (!key) return false;
    const doc = this._readWorktreesDoc();
    if (!Object.prototype.hasOwnProperty.call(doc.items, key)) return false;
    delete doc.items[key];
    atomicWriteJson(this.worktreesPath, doc);
    return true;
  }

  listWorktreeMetas() {
    const doc = this._readWorktreesDoc();
    return Object.values(doc.items);
  }

  _readActiveTasksDoc() {
    const saved = readJsonSafe(this.activeTasksPath, null);
    return saved && saved.active && typeof saved.active === 'object' ? saved : { version: 1, active: {} };
  }

  markTaskActive(sessionId, info = {}) {
    const key = String(sessionId || '').trim();
    if (!key) return null;
    const doc = this._readActiveTasksDoc();
    const record = {
      ...info,
      sessionId: key,
      status: info.status || 'running',
      markedAt: new Date().toISOString(),
    };
    doc.active[key] = record;
    atomicWriteJson(this.activeTasksPath, doc);
    return record;
  }

  clearTaskActive(sessionId) {
    const key = String(sessionId || '').trim();
    if (!key) return false;
    const doc = this._readActiveTasksDoc();
    if (!Object.prototype.hasOwnProperty.call(doc.active, key)) return false;
    delete doc.active[key];
    atomicWriteJson(this.activeTasksPath, doc);
    return true;
  }

  appendArchivedTasks(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return 0;
    try {
      fs.mkdirSync(this.stateDir, { recursive: true });
      const archivedAt = new Date().toISOString();
      const lines = entries.map((t) => JSON.stringify({
        archivedAt,
        sessionId: t.sessionId || '',
        title: t.title || '',
        cwd: t.cwd || '',
        workspaceId: t.workspaceId || '',
        status: t.status || '',
        model: t.model || null,
        turns: t.turns || 0,
        inputTokens: t.inputTokens || 0,
        outputTokens: t.outputTokens || 0,
        createdAt: t.createdAt || '',
        updatedAt: t.updatedAt || '',
        verifyCommand: t.verifyCommand || '',
        fastVerifyCommand: t.fastVerifyCommand || '',
        fullVerifyCommand: t.fullVerifyCommand || '',
        verifyOk: t.verifyResult ? Boolean(t.verifyResult.ok) : null,
        safetyOk: t.safetyResult ? Boolean(t.safetyResult.ok) : null,
        autoContinueCount: t.autoContinueCount || 0,
        promptPreview: String(t.prompt || t.promptPreview || '').slice(0, 400),
        timeline: Array.isArray(t.timeline) ? t.timeline.slice(-20) : [],
      })).join('\n') + '\n';
      fs.appendFileSync(this.tasksArchivePath, lines, 'utf8');
      return entries.length;
    } catch {
      return 0;
    }
  }

  getArchiveStats() {
    if (!fs.existsSync(this.tasksArchivePath)) {
      return { count: 0, sizeBytes: 0, sizeKb: 0 };
    }
    try {
      const stat = fs.statSync(this.tasksArchivePath);
      const raw = fs.readFileSync(this.tasksArchivePath, 'utf8');
      const count = raw ? raw.split(/\r?\n/).filter((l) => l.trim()).length : 0;
      return { count, sizeBytes: stat.size, sizeKb: Math.round((stat.size / 1024) * 10) / 10 };
    } catch {
      return { count: 0, sizeBytes: 0, sizeKb: 0 };
    }
  }

  _makeArchiveFilterHash(query, status, project) {
    return createHash('sha256')
      .update(JSON.stringify({ q: query, st: status, proj: project }))
      .digest('hex')
      .slice(0, 16);
  }

  _encodeArchiveCursor(payload) {
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  }

  _decodeArchiveCursor(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      const offset = Number(parsed.offset);
      const snapshotSize = Number(parsed.snapshotSize);
      if (!Number.isInteger(offset) || offset < 0) return null;
      if (!Number.isInteger(snapshotSize) || snapshotSize < 0) return null;
      return {
        offset,
        snapshotSize,
        fileId: String(parsed.fileId || ''),
        filterHash: String(parsed.filterHash || ''),
      };
    } catch {
      return null;
    }
  }

  async searchArchivedTasks({ query = '', status = '', project = '', limit = 50, mode = '', cursor = '', chunkSize = ARCHIVE_CHUNK_BYTES } = {}) {
    const isPage = String(mode || '').toLowerCase() === 'page';
    if (!fs.existsSync(this.tasksArchivePath)) {
      return isPage
        ? { mode: 'page', items: [], hasMore: false, nextCursor: null, snapshotSize: 0, total: null }
        : { total: 0, items: [] };
    }
    const q = String(query || '').trim().toLowerCase();
    const st = String(status || '').trim().toLowerCase();
    const proj = String(project || '').trim().toLowerCase();
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    const readBlockSize = Math.max(64, Math.min(4 * 1024 * 1024, Math.floor(Number(chunkSize) || ARCHIVE_CHUNK_BYTES)));
    const filterHash = this._makeArchiveFilterHash(q, st, proj);

    let fh = null;
    try {
      fh = await fs.promises.open(this.tasksArchivePath, 'r');
      const stat = await fh.stat();
      const fileId = `${stat.dev}:${stat.ino}:${Math.floor(stat.birthtimeMs || 0)}`;
      let snapshotSize = stat.size;
      let startOffset = stat.size;

      if (isPage && cursor) {
        const decoded = this._decodeArchiveCursor(cursor);
        if (!decoded) {
          throw Object.assign(new Error('Invalid archive cursor. Please re-query without cursor.'), {
            statusCode: 400,
            code: 'ARCHIVE_CURSOR_INVALID',
          });
        }
        if (decoded.filterHash !== filterHash) {
          throw Object.assign(new Error('Archive cursor does not match current filter parameters. Please re-query.'), {
            statusCode: 400,
            code: 'ARCHIVE_CURSOR_FILTER_MISMATCH',
          });
        }
        if (decoded.fileId !== fileId || stat.size < decoded.snapshotSize || decoded.offset > stat.size) {
          throw Object.assign(new Error('Archive file was truncated or replaced since cursor was issued. Please re-query.'), {
            statusCode: 409,
            code: 'ARCHIVE_CURSOR_STALE',
          });
        }
        snapshotSize = decoded.snapshotSize;
        startOffset = Math.min(decoded.offset, snapshotSize);
      }

      const items = [];
      let total = 0;
      let pos = startOffset;
      let carryBuf = Buffer.alloc(0);
      let carryEndOffset = startOffset;
      let nextCursorOffset = 0;
      let hasMore = false;

      const matchesRow = (row) => {
        if (st && String(row.status || '').toLowerCase() !== st) return false;
        if (proj && !String(row.cwd || '').toLowerCase().includes(proj) && !String(row.workspaceId || '').toLowerCase().includes(proj)) return false;
        if (q) {
          const hay = `${row.sessionId || ''} ${row.title || ''} ${row.cwd || ''} ${row.promptPreview || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      };

      const processLine = (lineBuf, lineStartOffset) => {
        if (!lineBuf || lineBuf.length === 0) return false;
        // Strip trailing CR from CRLF
        const end = lineBuf[lineBuf.length - 1] === 0x0d ? lineBuf.length - 1 : lineBuf.length;
        if (end === 0) return false;
        const text = lineBuf.subarray(0, end).toString('utf8');
        if (!text.trim()) return false;
        let row;
        try {
          row = JSON.parse(text);
        } catch {
          return false;
        }
        if (!matchesRow(row)) return false;
        total += 1;
        if (isPage) {
          if (items.length < cap) {
            items.push(row);
            nextCursorOffset = lineStartOffset;
            return false;
          }
          // Found cap + 1 matching record -> signal more pages exist
          hasMore = true;
          return true;
        }
        if (items.length < cap) items.push(row);
        return false;
      };

      let stop = false;
      while (pos > 0 && !stop) {
        const readLen = Math.min(readBlockSize, pos);
        const readStart = pos - readLen;
        const buf = Buffer.allocUnsafe(readLen);
        const { bytesRead } = await fh.read(buf, 0, readLen, readStart);
        if (bytesRead <= 0) break;
        const chunk = bytesRead === readLen ? buf : buf.subarray(0, bytesRead);
        const combined = carryBuf.length > 0 ? Buffer.concat([chunk, carryBuf]) : chunk;
        let lineEnd = combined.length;
        let idx = combined.length - 1;
        while (idx >= 0) {
          if (combined[idx] === 0x0a) {
            const lineBuf = combined.subarray(idx + 1, lineEnd);
            const lineStartOffset = readStart + idx + 1;
            if (processLine(lineBuf, lineStartOffset)) {
              stop = true;
              break;
            }
            lineEnd = idx;
          }
          idx -= 1;
        }
        if (!stop) {
          carryBuf = combined.subarray(0, lineEnd);
          carryEndOffset = readStart + lineEnd;
          pos = readStart;
        }
      }

      if (!stop && pos === 0 && carryBuf.length > 0) {
        processLine(carryBuf, 0);
      }

      if (isPage) {
        return {
          mode: 'page',
          items,
          hasMore,
          nextCursor: hasMore
            ? this._encodeArchiveCursor({
              offset: nextCursorOffset,
              snapshotSize,
              fileId,
              filterHash,
            })
            : null,
          snapshotSize,
          total: null,
        };
      }
      return { total, items };
    } catch (err) {
      if (err?.code === 'ARCHIVE_CURSOR_STALE' || err?.code === 'ARCHIVE_CURSOR_INVALID' || err?.code === 'ARCHIVE_CURSOR_FILTER_MISMATCH') {
        throw err;
      }
      return isPage
        ? { mode: 'page', items: [], hasMore: false, nextCursor: null, snapshotSize: 0, total: null }
        : { total: 0, items: [] };
    } finally {
      if (fh) {
        try { await fh.close(); } catch { /* ignore */ }
      }
    }
  }

  _readIdempotencyDoc() {
    const saved = readJsonSafe(this.idempotencyPath, null);
    if (!saved || typeof saved !== 'object' || !saved.records || typeof saved.records !== 'object') {
      return { version: 1, records: {} };
    }
    return { version: 1, records: saved.records };
  }

  _pruneIdempotencyDoc(doc, nowMs = Date.now()) {
    let changed = false;
    for (const [k, rec] of Object.entries(doc.records)) {
      if (!rec || typeof rec !== 'object') {
        delete doc.records[k];
        changed = true;
        continue;
      }
      const isTerminal = rec.status === 'completed' || rec.status === 'failed';
      const ts = Date.parse(rec.finishedAt || rec.updatedAt || rec.createdAt || '');
      if (isTerminal && Number.isFinite(ts) && (nowMs - ts) > IDEMPOTENCY_TTL_MS) {
        delete doc.records[k];
        changed = true;
      }
    }
    return changed;
  }

  _writeIdempotencyDocStrict(doc) {
    // Throws on persistence failure so keyed dispatch refuses unguarded execution
    atomicWriteJson(this.idempotencyPath, doc);
  }

  getIdempotencyRecord(key) {
    const doc = this._readIdempotencyDoc();
    return doc.records[key] || null;
  }

  reserveIdempotencyKey({ key, source = 'default', requestKey, fingerprint }) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const doc = this._readIdempotencyDoc();
    this._pruneIdempotencyDoc(doc, nowMs);

    const existing = doc.records[key];
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw Object.assign(
          new Error(`requestKey "${requestKey}" was already used with different request parameters`),
          { statusCode: 409, code: 'REQUEST_KEY_CONFLICT' },
        );
      }
      return { reused: true, record: { ...existing } };
    }

    const record = {
      key,
      source: String(source || 'default'),
      requestKey: String(requestKey),
      fingerprint: String(fingerprint),
      status: 'pending',
      resultStatus: '',
      sessionId: '',
      errorCode: '',
      createdAt: nowIso,
      updatedAt: nowIso,
      finishedAt: '',
    };
    doc.records[key] = record;
    this._writeIdempotencyDocStrict(doc);
    return { reused: false, record: { ...record } };
  }

  updateIdempotencyRecord(key, patch = {}) {
    if (!key) return null;
    const doc = this._readIdempotencyDoc();
    const existing = doc.records[key];
    if (!existing) return null;
    const nowIso = new Date().toISOString();
    const next = {
      ...existing,
      ...(patch.status !== undefined ? { status: String(patch.status) } : {}),
      ...(patch.resultStatus !== undefined ? { resultStatus: String(patch.resultStatus) } : {}),
      ...(patch.sessionId !== undefined ? { sessionId: String(patch.sessionId || '') } : {}),
      ...(patch.errorCode !== undefined ? { errorCode: String(patch.errorCode || '') } : {}),
      updatedAt: nowIso,
      ...(patch.finishedAt !== undefined ? { finishedAt: String(patch.finishedAt || '') } : {}),
    };
    doc.records[key] = next;
    this._writeIdempotencyDocStrict(doc);
    return { ...next };
  }

  reconcileIdempotencyOnStartup(activeSessionIds = new Set()) {
    const doc = this._readIdempotencyDoc();
    let changed = this._pruneIdempotencyDoc(doc);
    const activeSet = activeSessionIds instanceof Set ? activeSessionIds : new Set(activeSessionIds || []);
    const nowIso = new Date().toISOString();
    let markedUnknown = 0;

    for (const [k, rec] of Object.entries(doc.records)) {
      if (rec?.status === 'pending') {
        if (rec.sessionId && activeSet.has(rec.sessionId)) {
          doc.records[k] = { ...rec, status: 'running', updatedAt: nowIso };
        } else {
          doc.records[k] = {
            ...rec,
            status: 'unknown',
            resultStatus: 'unknown',
            errorCode: 'RESTART_UNCONFIRMED',
            updatedAt: nowIso,
          };
          markedUnknown += 1;
        }
        changed = true;
      } else if (rec?.status === 'running' && rec.sessionId && !activeSet.has(rec.sessionId)) {
        const knownTask = this.getTask(rec.sessionId);
        if (knownTask) {
          const st = String(knownTask.status || '').toLowerCase();
          if (['idle', 'done', 'succeeded', 'completed'].includes(st)) {
            doc.records[k] = { ...rec, status: 'completed', resultStatus: st, finishedAt: knownTask.updatedAt || nowIso, updatedAt: nowIso };
            changed = true;
          } else if (['error', 'failed', 'cancelled', 'canceled', 'budget-tripped'].includes(st)) {
            doc.records[k] = { ...rec, status: 'failed', resultStatus: st, finishedAt: knownTask.updatedAt || nowIso, updatedAt: nowIso };
            changed = true;
          }
        }
      }
    }

    if (changed) {
      try {
        atomicWriteJson(this.idempotencyPath, doc);
      } catch { /* ignore best-effort startup reconcile error */ }
    }
    return { markedUnknown };
  }

  loadBatchesSnapshot() {
    const saved = readJsonSafe(this.batchesPath, null);
    return Array.isArray(saved?.items) ? saved.items : [];
  }

  saveBatchesSnapshot(items = []) {
    try {
      const list = Array.isArray(items) ? items.slice(-MAX_BATCH_RECORDS) : [];
      atomicWriteJson(this.batchesPath, {
        updatedAt: new Date().toISOString(),
        items: list,
      });
      return true;
    } catch {
      return false;
    }
  }

  loadModelHealthSnapshot() {
    return readJsonSafe(this.modelHealthPath, { items: [] });
  }

  saveModelHealthSnapshot(snapshot) {
    try {
      atomicWriteJson(this.modelHealthPath, snapshot || { updatedAt: new Date().toISOString(), items: [] });
      return true;
    } catch {
      return false;
    }
  }

  getCrashRecoveryCandidates() {
    const doc = this._readActiveTasksDoc();
    return Object.values(doc.active);
  }

  writeBridgeInfo(port) {
    const info = {
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      host: '127.0.0.1',
      port,
      url: `http://127.0.0.1:${port}`,
      token: this.token,
      pid: process.pid,
      expectedMcpHash: this.expectedMcpHash || '',
      startedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.bridgePath, info);
    if (this.config.readonlyEnabled) {
      if (!this.readonlyToken) {
        this.readonlyToken = randomBytes(24).toString('hex');
      }
      this.writeReadonlyBridgeInfo(port);
    } else {
      this.removeReadonlyBridgeInfo();
    }
    return info;
  }

  writeReadonlyBridgeInfo(port) {
    if (!this.readonlyToken) {
      this.readonlyToken = randomBytes(24).toString('hex');
    }
    const info = {
      plugin: PLUGIN_ID,
      scope: 'readonly',
      version: PLUGIN_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      host: '127.0.0.1',
      port,
      url: `http://127.0.0.1:${port}`,
      token: this.readonlyToken,
      allowedProjects: Array.isArray(this.config.readonlyAllowedProjects) ? [...this.config.readonlyAllowedProjects] : [],
      pid: process.pid,
      expectedReadonlyMcpHash: this.expectedReadonlyMcpHash || '',
      startedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.readonlyBridgePath, info);
    return info;
  }

  rotateReadonlyToken(port = null) {
    this.readonlyToken = randomBytes(24).toString('hex');
    const resolvedPort = Number.isInteger(port) ? port : (readJsonSafe(this.bridgePath, null)?.port ?? this.config.port);
    if (this.config.readonlyEnabled && Number.isInteger(resolvedPort)) {
      this.writeReadonlyBridgeInfo(resolvedPort);
    }
    return { tokenIssued: true, readonlyEnabled: Boolean(this.config.readonlyEnabled) };
  }

  revokeReadonlyToken() {
    this.readonlyToken = '';
    this.removeReadonlyBridgeInfo();
    return { revoked: true };
  }

  removeReadonlyBridgeInfo() {
    try {
      if (fs.existsSync(this.readonlyBridgePath)) {
        fs.unlinkSync(this.readonlyBridgePath);
      }
    } catch { /* ignore */ }
  }

  stageRuntimeFiles(runtimeSrcDir) {
    if (!runtimeSrcDir || !fs.existsSync(runtimeSrcDir)) return null;
    fs.mkdirSync(this.runtimeDir, { recursive: true });
    const files = ['mcp-server.mjs', 'mcp-readonly.mjs', 'dashboard.html'];
    const hashes = {};
    for (const file of files) {
      const src = path.join(runtimeSrcDir, file);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(this.runtimeDir, file);
      const buf = fs.readFileSync(src);
      const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, dst);
      hashes[file] = createHash('sha256').update(buf).digest('hex').slice(0, 16);
    }
    this.expectedMcpHash = hashes['mcp-server.mjs'] || '';
    this.expectedReadonlyMcpHash = hashes['mcp-readonly.mjs'] || '';
    const manifest = {
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      mcpHash: this.expectedMcpHash,
      readonlyMcpHash: this.expectedReadonlyMcpHash,
      stagedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.runtimeManifestPath, manifest);
    return manifest;
  }

  finalizeIdempotencyForSession(sessionId, terminalStatus = 'completed', errorCode = '') {
    if (!sessionId) return 0;
    const doc = this._readIdempotencyDoc();
    const nowIso = new Date().toISOString();
    let updated = 0;
    for (const [k, rec] of Object.entries(doc.records)) {
      if (!rec || rec.sessionId !== sessionId) continue;
      if (rec.status === 'pending' || rec.status === 'running') {
        doc.records[k] = {
          ...rec,
          status: terminalStatus === 'failed' || terminalStatus === 'error' ? 'failed' : 'completed',
          resultStatus: String(terminalStatus || 'completed'),
          errorCode: String(errorCode || rec.errorCode || ''),
          updatedAt: nowIso,
          finishedAt: nowIso,
        };
        updated += 1;
      }
    }
    if (updated > 0) {
      try {
        atomicWriteJson(this.idempotencyPath, doc);
      } catch { /* ignore */ }
    }
    return updated;
  }

  removeBridgeInfo() {
    this.removeReadonlyBridgeInfo();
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

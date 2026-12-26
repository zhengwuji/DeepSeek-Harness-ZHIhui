#!/usr/bin/env node
/**
 * Zero-dependency MCP stdio server for DSH Commander (v13).
 * Connects to the local DSH Desktop `dsh-commander` plugin bridge
 * via `%APPDATA%/dsh-desktop/harness/dsh-commander/bridge.json`.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_NAME = 'dsh-commander';
const SERVER_VERSION = '13.0.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const __selfPath = fileURLToPath(import.meta.url);
const SERVER_SHA256 = (() => {
  try {
    return createHash('sha256').update(fs.readFileSync(__selfPath)).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
})();
const CALLER_ID = String(process.env.DSH_COMMANDER_CALLER || '').trim();

const FALLBACK_WORKFLOW_PROMPT = [
  '【DSH 指挥中心协同工作流（所有接入本插件的 AI 必须遵守）】',
  '1. 尊重用户预选模型：派单前先调用 dsh_status 确认 DSH 在线及用户手动选好的接单模型与角色模型；调用 dsh_dispatch_task 时不要随意覆盖 provider/model（可按需传 role: coding/vision/reasoning）。',
  '2. 清晰派单并防编码期乱抢焦点：整理明确的目标、项目目录、技术约束与验收标准（如有参考截图用 images 透传，如有构建/单测命令用 verifyCommand 走自动验收门禁），派发给 DSH 执行；编码与编译阶段禁止用鼠键注入 API 干扰用户正常操作。',
  '3. 全程盯紧防中途偷停与卡审批：开启自动续推监工（autoContinue）；若 DSH 单轮超时仍在跑就立刻继续 dsh_wait_session；若遇 input-required 等待审批/提问可用 dsh_respond_input 远程批复；若提前停步或反问“是否继续”，立即发 dsh_followup_task 或 dsh_nudge_session 催完。',
  '4. 代码审核与打回返工：DSH 完工后，先结合 verifyResult、dsh_get_changes / dsh_get_diff 补丁与 dsh_get_session 记录亲自逐项审查改动；发现遗漏、缺陷或报错，立即列出问题清单通过 dsh_followup_task 打回让 DSH 修复（建议 2–3 轮；改乱可用 dsh_rollback_task 单文件或全量回滚）；多轮修不好或预算熔断时由总指挥 AI 亲自接手改好。',
  '5. 【强制：总指挥 AI 亲自打开目标软件/游戏真机实测并自愈修复】全部代码完成并编译通过后，严禁只做静态检查/编译，也严禁以“不弹窗/不抢焦点”为由跳过启动就把测试甩给用户！总指挥 AI 必须亲自启动真实的目标软件、游戏客户端、Web 页面或服务端进行实机运行测试（Web 用浏览器实测页面与控制台；服务端真实发请求验证；桌面软件/游戏优先以最小化/后台参数拉起，若软件或游戏无后台模式则直接正常启动客户端，检查进程存活、运行时日志/控制台/Mod 或插件加载日志及核心功能是否真正生效无报错，测完关闭临时测试进程）。一旦发现崩溃、报错日志、加载失败或逻辑问题，必须立即定位并修复（总指挥直接修或派 DSH 返工），修复后重新启动软件/游戏复测，直至真实运行零报错。',
  '6. 自己测通再交由用户：只有当总指挥 AI 自己已经真正启动目标软件/游戏实测通过、确认无报错且功能完整可用后，才允许向用户交付（并在回复中写明你亲手启动了什么软件/游戏、检查了哪些日志或界面、实测结果如何），再请用户做最终体验确认。',
].join('\n');

const TURN_DONE_REMINDER =
  'DSH 已完成本轮执行。请先确认是否已彻底完成目标（未做完或仍在问“是否继续”立即调用 dsh_followup_task/dsh_nudge_session 催完）；若已完成，请用 dsh_get_diff / dsh_get_changes 与 verifyResult 亲自审核，再由你【亲自启动目标软件/游戏/应用真机实测】（禁止只测编译或以不弹窗为由把测试甩给用户），发现问题立即修复并重启复测，测通后才能交付给用户。';

const EARLY_STOP_URGENT_REMINDER =
  '【紧急提醒：DSH 提前停步 / 验收失败 / 预算熔断 / 等待审批！】请立刻检查 stopReason / pendingInput / verifyResult / budgetTripReason：若为 input-required 可用 dsh_respond_input 远程批复；若提前停步马上发 dsh_followup_task/dsh_nudge_session；若验收屡败或预算熔断，请决定是否亲自接手兜底。';

const STILL_RUNNING_REMINDER =
  'DSH 仍在执行中（单次等待超时）。请立即继续调用 dsh_wait_session 盯紧进度（若 liveProgress.isStalled 为 true 则检查并介入），不要中途放弃监控。';

const inFlightControllers = new Map();

function resolveBridgeFile() {
  if (process.env.DSH_COMMANDER_BRIDGE_FILE) return path.resolve(process.env.DSH_COMMANDER_BRIDGE_FILE);
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'dsh-desktop', 'harness', 'dsh-commander', 'bridge.json');
}

function loadBridgeInfo() {
  const file = resolveBridgeFile();
  if (!fs.existsSync(file)) {
    throw new Error(`未找到 DSH Commander 桥接文件 (${file})。请确认 DSH Desktop 已启动，且插件 dsh-commander 处于启用状态。`);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed?.url || !parsed?.token) throw new Error(`桥接文件内容不完整 (${file})，请重启 DSH Desktop。`);
  return parsed;
}

async function callBridge(method, endpoint, body = undefined, timeoutMs = 310000, externalSignal = null) {
  const bridge = loadBridgeInfo();
  const ac = new AbortController();
  const onExtAbort = () => ac.abort();
  if (externalSignal) {
    if (externalSignal.aborted) throw new Error('请求已被客户端取消');
    externalSignal.addEventListener('abort', onExtAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(`${bridge.url}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        ...(CALLER_ID ? { 'x-dsh-caller': CALLER_ID } : {}),
        'x-dsh-mcp-version': SERVER_VERSION,
        ...(SERVER_SHA256 ? { 'x-dsh-mcp-hash': SERVER_SHA256 } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await resp.text();
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const isJson = contentType.includes('application/json') || contentType.includes('+json');
    let data;
    if (resp.ok && text && !isJson) {
      return {
        ok: true,
        format: contentType.includes('markdown') ? 'markdown' : 'text',
        content: text,
      };
    }
    try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text || `HTTP ${resp.status}` }; }
    if (!resp.ok || data.ok === false) throw new Error(data.error || `DSH bridge returned HTTP ${resp.status}`);
    return data;
  } catch (err) {
    if (externalSignal?.aborted) throw new Error('请求已被客户端取消');
    if (err?.name === 'AbortError') throw new Error(`调用 DSH 桥接超时 (${Math.round(timeoutMs / 1000)}s)`);
    if (err?.cause?.code === 'ECONNREFUSED' || String(err).includes('ECONNREFUSED')) {
      throw new Error(`无法连接到 DSH Desktop 桥接服务 (${bridge.url})，请确认 DSH Desktop 正在运行。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExtAbort);
  }
}

function emitProgress(progressToken, progress, message, total = undefined) {
  if (progressToken === undefined || progressToken === null) return;
  const params = {
    progressToken,
    progress,
    message: String(message || ''),
  };
  if (typeof total === 'number' && Number.isFinite(total)) params.total = total;
  writeMessage({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params,
  });
}

function startProgressTicker(progressToken, label, state = { step: 0 }, intervalMs = 5000) {
  if (progressToken === undefined || progressToken === null) return () => {};
  const startedAt = Date.now();
  const timer = setInterval(() => {
    state.step += 1;
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    emitProgress(progressToken, state.step, `${label} (${elapsedSec}s)`);
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

function parseSseFrame(rawFrame) {
  const lines = rawFrame.split(/\r?\n/);
  let eventType = '';
  const dataLines = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventType = line.slice(6).replace(/^ /, '');
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  if (dataLines.length === 0) return null;
  return { eventType, data: dataLines.join('\n') };
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Subscribe to the bridge SSE stream (per-session or global `/v1/stream`)
 * and forward events as MCP `notifications/progress`.
 * Returns a stop() function that cleanly aborts the SSE connection.
 */
function startSseProgressBridge(sessionId, progressToken, state = { step: 0 }) {
  if (progressToken === undefined || progressToken === null) {
    return () => {};
  }
  const ac = new AbortController();
  let stopped = false;
  const streamPath = sessionId
    ? `/v1/session/${encodeURIComponent(sessionId)}/stream`
    : '/v1/stream';

  const forwardFrame = (rawFrame) => {
    const parsedFrame = parseSseFrame(rawFrame);
    if (!parsedFrame) return;
    try {
      const ev = JSON.parse(parsedFrame.data);
      if (ev && ev.replayed) return;
      state.step += 1;
      const type = (ev && ev.type) || parsedFrame.eventType || 'activity';
      const detail = (ev && (ev.summary || ev.toolName || ev.status || ev.sessionId)) || '';
      emitProgress(progressToken, state.step, `[${type}] ${detail}`.trim());
    } catch { /* ignore malformed frame */ }
  };

  (async () => {
    const maxAttempts = 5;
    let attempt = 0;
    while (!stopped && !ac.signal.aborted && attempt < maxAttempts) {
      let opened = false;
      try {
        const bridge = loadBridgeInfo();
        const resp = await fetch(`${bridge.url}${streamPath}`, {
          headers: {
            Authorization: `Bearer ${bridge.token}`,
            Accept: 'text/event-stream',
          },
          signal: ac.signal,
        });
        if (!resp.ok || !resp.body) {
          // Stop cleanly on non-retryable responses (e.g. older bridge without global /v1/stream)
          if (resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status === 405) {
            break;
          }
          attempt += 1;
          if (!stopped && !ac.signal.aborted && attempt < maxAttempts) {
            await sleepAbortable(Math.min(500 * (2 ** (attempt - 1)), 5000), ac.signal);
          }
          continue;
        }
        opened = true;
        attempt = 0;
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            buf += dec.decode();
            break;
          }
          buf += dec.decode(value, { stream: true });
          const frames = buf.split(/\r?\n\r?\n/);
          buf = frames.pop() ?? '';
          for (const frame of frames) {
            if (frame) forwardFrame(frame);
          }
        }
        // Flush any trailing partial buffer left at stream EOF
        if (buf.trim()) {
          for (const frame of buf.split(/\r?\n\r?\n/)) {
            if (frame.trim()) forwardFrame(frame);
          }
        }
        if (stopped || ac.signal.aborted) break;
        attempt += 1;
        if (attempt < maxAttempts) {
          await sleepAbortable(Math.min(500 * (2 ** (attempt - 1)), 5000), ac.signal);
        }
      } catch {
        if (stopped || ac.signal.aborted) break;
        attempt += opened ? 1 : 1;
        if (attempt < maxAttempts) {
          await sleepAbortable(Math.min(500 * (2 ** (attempt - 1)), 5000), ac.signal);
        }
      }
    }
  })();

  return () => {
    stopped = true;
    try { ac.abort(); } catch { /* ignore */ }
  };
}

async function loadLiveWorkflowPrompt() {
  try {
    const data = await callBridge('GET', '/v1/prompt', undefined, 3000);
    if (typeof data?.workflowPrompt === 'string' && data.workflowPrompt.trim()) return data.workflowPrompt.trim();
  } catch { /* ignore */ }
  return FALLBACK_WORKFLOW_PROMPT;
}

const TOOLS = [
  {
    name: 'dsh_status',
    description:
      '检查本机 DSH Desktop 远程指挥桥接状态、用户手动选好的接单模型、角色模型、备用模型链、模型健康度断路器、检查点占用、自动验收门禁、预算熔断、并行槽位、协同工作流规范（workflowPrompt）及近期派单任务实时进度。派单前必须先调用本工具。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_get_stats',
    description: '获取指挥中心今日与近 7 天统计看板（派单数、完成数、Token 消耗、估算费用、验收通过率、自动续推次数、预算熔断次数、按模型分布与检查点占用）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_list_models',
    description: '列出 DSH Desktop 可用模型目录（含视觉识图支持标记、推理强度及健康度断路器状态）、当前主/备/角色模型配置。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_list_workspaces',
    description: '列出 DSH Desktop 已有工作区（含项目路径与 ID）及可用权限预设列表。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_dispatch_task',
    description:
      '向 DSH Desktop 派发开发/修改任务。默认严格使用用户在 DSH 界面手动选定的模型（支持 role: coding/vision/reasoning 与项目级 Profile 自动覆盖）。支持 images 截图透传、verifyCommand 自动验收门禁（Windows 原生兼容 &&）、自动检查点、防偷停自动续推监工、模型健康断路器自动绕行冷却模型。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '发给 DSH 的完整任务需求、技术约束、禁止抢鼠键/窗口约束与验收标准。' },
        cwd: { type: 'string', description: '目标项目本地绝对路径（如 F:\\源码\\my-app）。' },
        workspaceId: { type: 'string', description: '可选：DSH 已有工作区 ID（与 cwd 二选一）。' },
        title: { type: 'string', description: '可选：会话标题（留空则自动根据 prompt 智能提炼）。' },
        role: { type: 'string', enum: ['coding', 'vision', 'reasoning'], description: '可选：按任务类型自动路由到用户绑定的角色模型。' },
        images: { type: 'array', items: { type: 'string' }, description: '可选：本地参考截图绝对路径数组（最多 4 张，支持 png/jpg/webp/gif）。' },
        verifyCommand: { type: 'string', description: '可选：DSH 完工后自动在后台无打扰执行的验收命令（如 npm run build && npm test），失败将把报错自动打回 DSH 修复。' },
        fastVerifyCommand: { type: 'string', description: '可选：分层验收——快速检查命令（每轮优先执行，通过后再跑 fullVerifyCommand）。' },
        fullVerifyCommand: { type: 'string', description: '可选：分层验收——完整检查命令（在 fastVerifyCommand 通过后执行）。' },
        blockedPathGlobs: { type: 'array', items: { type: 'string' }, description: '可选：安全护栏——禁改路径 glob 列表（如 .env*、**/*.pem）。' },
        maxChangedFiles: { type: 'integer', minimum: 0, description: '可选：安全护栏——单任务最大改动文件数上限（0 表示不限）。' },
        safetyMode: { type: 'string', enum: ['warn', 'block'], description: '可选：安全护栏触发策略（warn 仅提醒，block 阻断并打回修复）。' },
        maxVerifyRetries: { type: 'number', description: '可选：验收失败自动打回 DSH 修复的最大次数（0-5，默认读 Profile 或面板配置）。' },
        wait: { type: 'boolean', description: '是否等待 DSH 执行并完成自动验收，默认 true。' },
        autoContinue: { type: 'boolean', description: '是否启用防中途偷停自动续推监工，默认 true。' },
        timeoutSec: { type: 'number', description: '最长等待秒数（5-300，默认 180）。' },
        permissionPreset: { type: 'string', description: '可选：覆盖默认权限预设。' },
        provider: { type: 'string', description: '仅在用户明确要求临时覆盖模型时填写，默认留空。' },
        model: { type: 'string', description: '仅在用户明确要求临时覆盖模型时填写，默认留空。' },
        reasoningEffort: { type: 'string', description: '可选：覆盖推理强度。' },
        templateId: { type: 'string', description: '可选：任务模板 ID（可通过 dsh_manage_templates 查询）。' },
        priority: { type: 'integer', minimum: -10, maximum: 10, description: '可选：任务排队优先级（-10 到 10，数值越大越优先，默认 0）。' },
        requestKey: { type: 'string', description: '可选：幂等请求键。断线重试传相同 requestKey 和相同内容会复用原会话而不重复派单；同键不同内容返回 409。' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_preview_dispatch',
    description: '只读预览单任务派单的最终生效配置（含 cwd、模型与健康冷却快照、角色、权限、验收命令、护栏、预算及每项来源），不创建会话/工作树/检查点，也不消耗半开探测名额。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '可选：任务提示词（用于模板前缀与摘要计算）。' },
        cwd: { type: 'string', description: '可选：目标项目目录。' },
        workspaceId: { type: 'string', description: '可选：工作区 ID。' },
        sessionId: { type: 'string', description: '可选：追问既有会话时传入。' },
        title: { type: 'string' },
        role: { type: 'string', enum: ['coding', 'vision', 'reasoning'] },
        images: { type: 'array', items: { type: 'string' } },
        verifyCommand: { type: 'string' },
        fastVerifyCommand: { type: 'string' },
        fullVerifyCommand: { type: 'string' },
        blockedPathGlobs: { type: 'array', items: { type: 'string' } },
        maxChangedFiles: { type: 'integer', minimum: 0 },
        safetyMode: { type: 'string', enum: ['warn', 'block'] },
        maxVerifyRetries: { type: 'number' },
        permissionPreset: { type: 'string' },
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoningEffort: { type: 'string' },
        autoContinue: { type: 'boolean' },
        templateId: { type: 'string' },
        priority: { type: 'integer', minimum: -10, maximum: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_dispatch_batch',
    description:
      '一次派发多个任务（最多 10 个）。支持 id + dependsOn DAG 依赖编排（前置未完成/等待审批时暂停下游）；设置 isolateWorktree=true 可创建独立 Git worktree；设置 requireIsolation=true 严格隔离（创建失败则停止该项不回退原目录）；设置 async=true 立即返回 batchId 供 dsh_get_batch / dsh_cancel_batch 查询与取消。',
    inputSchema: {
      type: 'object',
      properties: {
        wait: { type: 'boolean', description: '是否等待全部任务完成，默认 true（有 DAG 依赖或任一子项 wait=true 时按有效等待计算超时）。' },
        async: { type: 'boolean', description: '可选：异步启动整批任务并立即返回 batchId（走 POST /v1/batches），默认 false。' },
        isolateWorktree: { type: 'boolean', description: '可选：为同仓库并行任务自动创建独立 Git worktree 隔离分支并发执行，默认 false。' },
        requireIsolation: { type: 'boolean', description: '可选：严格隔离模式。为 true 时隐含 isolateWorktree=true（显式传 false 返回 400），创建隔离失败直接停止该项不回退原目录。' },
        tasks: {
          type: 'array',
          description: '子任务列表（1-10 个）。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '可选：DAG 节点唯一 ID（用于 dependsOn 引用）。' },
              dependsOn: { type: 'array', items: { type: 'string' }, description: '可选：前置依赖节点 ID 列表；全部成功后自动触发本任务。' },
              allowOnFailure: { type: 'boolean', description: '可选：前置依赖失败时是否仍允许执行本任务，默认 false。' },
              prompt: { type: 'string' },
              cwd: { type: 'string' },
              workspaceId: { type: 'string' },
              title: { type: 'string' },
              role: { type: 'string', enum: ['coding', 'vision', 'reasoning'] },
              images: { type: 'array', items: { type: 'string' } },
              verifyCommand: { type: 'string' },
              fastVerifyCommand: { type: 'string' },
              fullVerifyCommand: { type: 'string' },
              maxVerifyRetries: { type: 'number' },
              blockedPathGlobs: { type: 'array', items: { type: 'string' } },
              maxChangedFiles: { type: 'integer', minimum: 0 },
              safetyMode: { type: 'string', enum: ['warn', 'block'] },
              autoContinue: { type: 'boolean' },
              permissionPreset: { type: 'string' },
              provider: { type: 'string' },
              model: { type: 'string' },
              reasoningEffort: { type: 'string' },
              timeoutSec: { type: 'number' },
              wait: { type: 'boolean' },
            },
            required: ['prompt'],
          },
        },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_wait_session',
    description: '等待指定 DSH 会话完成当前执行（含实时进度流转发、防偷停自动续推与自动验收门禁）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        afterSeq: { type: 'number', description: '可选：从此事件序号后收集输出。' },
        verifyCommand: { type: 'string', description: '可选：本次等待结束后的验收命令。' },
        timeoutSec: { type: 'number', description: '最长等待秒数（5-300，默认 180）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_respond_input',
    description: '远程审批或回复处于 input-required 状态的 DSH 会话（批准/拒绝工具权限申请，或发送文本回复让任务继续无人值守执行）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        decision: { type: 'string', enum: ['approve', 'deny', 'always', 'reply'], description: '审批决策（approve/deny/always）或普通文字回复（reply）。' },
        reply: { type: 'string', description: '可选：回复内容或拒绝理由。' },
        requestId: { type: 'string', description: '可选：待审批项 ID（留空自动匹配当前 pendingInput）。' },
        wait: { type: 'boolean', description: '批复后是否等待本轮继续执行完成，默认 false。' },
        timeoutSec: { type: 'number', description: 'wait=true 时的最长等待秒数（默认 120）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_verify_task',
    description: '手动触发指定会话目录的后台无打扰验收命令（构建/测试/检查），不抢焦点，返回真实退出码与截断日志。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        verifyCommand: { type: 'string', description: '可选：临时覆盖验收命令。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_session',
    description: '读取指定 DSH 会话的最新状态、实时进度（耗时/工具数/Token/是否疑似卡死）与近期对话记录。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        limit: { type: 'number', description: '返回最近消息条数（1-100，默认 20）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_changes',
    description: '获取指定 DSH 任务自派单前检查点以来的所有新增、修改、删除文件清单与 diff 统计（支持 Git 与非 Git 目录，兼容中文路径）。',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: 'DSH 会话 ID。' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_diff',
    description: '获取指定 DSH 任务的 Unified Diff 代码补丁预览（带长度截断保护与按文件过滤），便于指挥 AI 一步审核代码改动、节省逐文件读盘 Token。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        files: { type: 'array', items: { type: 'string' }, description: '可选：仅返回指定相对路径文件的 diff。' },
        maxChars: { type: 'number', description: '可选：最大返回字符数（1000-64000，默认 16000）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_rollback_task',
    description: '将指定 DSH 任务回滚到派单前检查点。不传 files 时全量回滚；传入 files 数组时支持单文件粒度精准回滚。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        files: { type: 'array', items: { type: 'string' }, description: '可选：仅回滚指定相对路径文件（留空则全量回滚）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_switch_model',
    description: '中途为指定 DSH 会话切换另一个 AI 模型（无需重开会话，保留已有上下文）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        provider: { type: 'string', description: '目标模型提供方 ID。' },
        model: { type: 'string', description: '目标模型 ID。' },
        reasoningEffort: { type: 'string', description: '可选：推理强度。' },
      },
      required: ['sessionId', 'provider', 'model'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_model_health',
    description: '查看模型健康度断路器状态（哪些模型因 429/403/5xx 正在冷却），或手动复位单个/全部冷却中的模型。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'reset'], description: 'status=查看健康状态（默认），reset=手动复位冷却。' },
        modelKey: { type: 'string', description: 'action=reset 时可选指定 provider/model；留空复位全部。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_manage_profiles',
    description: '查询或配置项目/工作区级 Profile（为不同目录绑定独立 verifyCommand、角色模型、权限与预算；也可直接在项目根目录放 .dsh-commander.json）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'upsert', 'delete'], description: '操作类型，默认 list。' },
        id: { type: 'string', description: 'action=delete 时的 Profile ID。' },
        profile: {
          type: 'object',
          description: 'action=upsert 时的 Profile 对象。',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            matchCwd: { type: 'string' },
            workspaceId: { type: 'string' },
            verifyCommand: { type: 'string' },
            verifyTimeoutSec: { type: 'number' },
            maxVerifyRetries: { type: 'number' },
            permissionPreset: { type: 'string' },
            provider: { type: 'string' },
            model: { type: 'string' },
            maxTaskTokens: { type: 'number' },
            maxTaskDurationMin: { type: 'number' },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cleanup_checkpoints',
    description: '查看检查点磁盘占用，或执行垃圾回收清理过期检查点快照（自动保护运行中的任务）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'gc'], description: 'status=查看占用（默认），gc=执行清理。' },
        maxCount: { type: 'number', description: '可选：本次清理保留最大份数。' },
        maxTotalMb: { type: 'number', description: '可选：本次清理最大总容量 MB。' },
        forceAll: { type: 'boolean', description: '可选：清空全部非活跃检查点，默认 false。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cleanup_worktree',
    description: '列出或清理 dsh_dispatch_batch(isolateWorktree=true) 创建的隔离 Git Worktree 及临时分支。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'remove'], description: 'list=列出（默认），remove=清理指定 worktree。' },
        id: { type: 'string', description: 'action=remove 时的 worktree ID。' },
        worktreeRoot: { type: 'string', description: '可选：worktree 绝对路径。' },
        deleteBranch: { type: 'boolean', description: '清理目录后是否同步删除临时分支，默认 false。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_followup_task',
    description: '向已有 DSH 会话发送打回返工、报错日志或追加开发指令；第 2 轮起若配置了疑难深思模型将自动升级。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '已有 DSH 会话 ID。' },
        prompt: { type: 'string', description: '问题清单、报错日志或追加指令。' },
        images: { type: 'array', items: { type: 'string' }, description: '可选：补充问题截图路径数组。' },
        verifyCommand: { type: 'string', description: '可选：更新本轮验收命令。' },
        role: { type: 'string', enum: ['coding', 'vision', 'reasoning'], description: '可选：指定本轮角色模型。' },
        requestKey: { type: 'string', description: '可选：幂等请求键，防止网络重试导致重复跟进。' },
        forceTakeover: { type: 'boolean', description: '可选：任务已移交其他端时，传 true 强制接管写入。' },
        resetBudget: { type: 'boolean', description: '可选：若会话此前触发预算熔断，传 true 追加 3 轮宽限继续执行。' },
        wait: { type: 'boolean', description: '是否等待本轮完成，默认 true。' },
        timeoutSec: { type: 'number', description: '最长等待秒数（5-300，默认 180）。' },
      },
      required: ['sessionId', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_nudge_session',
    description: '催促提前停步的 DSH 会话继续把剩余任务做完（不需重写完整需求）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        prompt: { type: 'string', description: '可选：自定义催促指令，留空使用内置标准续推指令。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cancel_session',
    description: '中止正在执行的 DSH 会话。',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: 'DSH 会话 ID。' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_delete_session',
    description: '彻底删除指定 DSH 会话记录，或传 deleteCompleted=true 一键批量删除所有已完工远程会话（自动跳过运行中/待审批会话，并连同 DSH 左侧栏列表、指挥中心记录与本地检查点快照一并移除）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '要删除的单个 DSH 会话 ID（当 deleteCompleted=true 时可省略）。' },
        deleteCompleted: { type: 'boolean', description: '可选：传 true 一键批量删除所有已完工/非活跃远程会话。' },
        sessionIds: { type: 'array', items: { type: 'string' }, description: '可选：配合 deleteCompleted=true 限定待清理的会话 ID 列表。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_logs',
    description: '获取指定 DSH 会话的增量运行日志流（支持 afterSeq 游标翻页与 limit 限制）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        afterSeq: { type: 'integer', minimum: 0, description: '可选：仅返回序号大于 afterSeq 的日志。' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: '可选：最多返回日志条数（默认 100）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_merge_worktree',
    description: '将指定隔离 Git Worktree 的分支改动合并回目标分支（支持 dryRun 预检、自动提交、合并后清理与删除临时分支）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要合并的 worktree ID（可通过 dsh_cleanup_worktree list 获取）。' },
        targetBranch: { type: 'string', description: '可选：目标合并分支。' },
        dryRun: { type: 'boolean', description: '可选：仅执行合并与冲突预检，不改动目标分支。' },
        autoCommit: { type: 'boolean', description: '可选：合并前若存在未提交改动是否自动提交。' },
        autoCommitMessage: { type: 'string', description: '可选：autoCommit 为 true 时的提交说明。' },
        cleanup: { type: 'boolean', description: '可选：合并成功后是否清理 worktree 目录。' },
        deleteBranch: { type: 'boolean', description: '可选：合并并清理后是否删除临时分支。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_manage_templates',
    description: '管理可复用任务模板（list 查看、upsert 新建/更新、delete 删除）。派单时可在 dsh_dispatch_task 传入 templateId 自动套用。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'upsert', 'delete'], description: '操作类型，默认 list。' },
        id: { type: 'string', description: 'action=delete 时的模板 ID。' },
        template: {
          type: 'object',
          description: 'action=upsert 时的模板对象。',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            promptPrefix: { type: 'string' },
            role: { type: 'string', enum: ['coding', 'vision', 'reasoning', ''] },
            verifyCommand: { type: 'string' },
            priority: { type: 'integer', minimum: -10, maximum: 10 },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_queue_control',
    description: '查看或控制任务调度队列（status 查看队列、pause 暂停派发、resume 恢复派发、priority 调整排队任务优先级 -10..10）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'pause', 'resume', 'priority'], description: '操作类型，默认 status。' },
        sessionId: { type: 'string', description: 'action=priority 时的目标会话 ID。' },
        priority: { type: 'integer', minimum: -10, maximum: 10, description: 'action=priority 时的目标优先级（-10 到 10）。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_recovery',
    description: '管理异常中断/重启后待恢复的任务（list 查看、resume 恢复续跑、dismiss 忽略移除）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'dismiss', 'resume'], description: '操作类型，默认 list。' },
        sessionId: { type: 'string', description: 'action=dismiss 或 resume 时的目标会话 ID（dismiss 留空可忽略全部）。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_export_report',
    description: '导出指挥中心统计与运行报告（支持 json 或 markdown 格式）。',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['json', 'markdown'], description: '导出格式，默认 json。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_batch',
    description: '查询批量任务（batchId）的实时进度、各节点 sessionId、取消状态与分类统计明细。',
    inputSchema: {
      type: 'object',
      properties: {
        batchId: { type: 'string', description: '批量任务 ID。' },
      },
      required: ['batchId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cancel_batch',
    description: '显式取消整批任务（batchId）：阻止未开始/排队中子任务启动，并对已启动节点调用取消，逐项报告取消状态；重复取消幂等。',
    inputSchema: {
      type: 'object',
      properties: {
        batchId: { type: 'string', description: '批量任务 ID。' },
      },
      required: ['batchId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_search_archive',
    description: '检索从热列表淘汰到冷归档（tasks-archive.jsonl）的历史任务记录；支持 mode="page" 尾部按块游标翻页。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词（匹配标题、sessionId、目录或 prompt 预览）。' },
        status: { type: 'string', description: '按状态筛选（如 idle / error / budget-tripped）。' },
        project: { type: 'string', description: '按项目路径或工作区 ID 筛选。' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回最大条数，默认 50。' },
        mode: { type: 'string', enum: ['page'], description: '可选：设为 "page" 启用尾部按块读取与游标翻页（返回 hasMore 与 nextCursor）。' },
        cursor: { type: 'string', description: '可选：翻页游标（与 mode="page" 配合使用）。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_test_webhook',
    description: '发送一条测试 Webhook 通知，验证通用/飞书/钉钉/企业微信/Telegram 远程推送配置是否连通。',
    inputSchema: {
      type: 'object',
      properties: {
        webhookType: { type: 'string', enum: ['generic', 'feishu', 'dingtalk', 'wecom', 'telegram'] },
        webhookUrl: { type: 'string' },
        webhookSecret: { type: 'string' },
        webhookTelegramChatId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_promote_task',
    description: '将指定任务一键沉淀为可复用模板（template）、全局项目 Profile（profile）或项目根目录 .dsh-commander.json（repo-file）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标任务的会话 ID。' },
        target: { type: 'string', enum: ['template', 'profile', 'repo-file'], description: '沉淀目标，默认 template。' },
        id: { type: 'string', description: '可选：模板自定义 ID。' },
        name: { type: 'string', description: '可选：模板或 Profile 名称。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_handoff_session',
    description: '显式将指定任务的所有权移交给另一客户端（如 antigravity ↔ codex），原端退为只读观察者，并返回包含进度、改动、验收与下一步建议的结构化交接包。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '要移交的任务会话 ID。' },
        toClient: { type: 'string', description: '接收所有权的目标客户端 ID（如 codex / antigravity）。' },
        fromClient: { type: 'string', description: '可选：发起移交的当前客户端 ID。' },
        expectedOwner: { type: 'string', description: '可选：乐观锁校验当前 ownerClient，防止并发错交。' },
        reason: { type: 'string', description: '移交原因。' },
        note: { type: 'string', description: '补充给接收方的上下文说明。' },
        force: { type: 'boolean', description: '为 true 时强制移交，跳过 expectedOwner 校验。' },
      },
      required: ['sessionId', 'toClient'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_doctor',
    description: '执行指挥中心诊断：返回桥接协议版本、权威 MCP 哈希、升级后未重启的旧调用方警告、各客户端 4 级接入状态与只读隧道隔离状态。',
    inputSchema: {
      type: 'object',
      properties: {
        probe: { type: 'boolean', description: '是否同时启动权威 MCP 脚本实测 initialize + tools/list。' },
      },
      additionalProperties: false,
    },
  },
];

const PROMPTS = [
  {
    name: 'dsh_commander_workflow',
    description: '读取用户在 DSH 指挥中心设置的协同工作流规范（派单、防偷停、远程审批、自动验收、审核、打回返工、兜底交付）。',
    arguments: [],
  },
];

function attachNextStepReminder(res) {
  if (!res || typeof res !== 'object') return res;
  if (res.needsImmediateAction || res.stoppedEarly || res.budgetTripped || res.status === 'input-required' || (res.verifyResult && !res.verifyResult.passed)) {
    return { ...res, nextStepReminder: EARLY_STOP_URGENT_REMINDER };
  }
  if (res.status === 'running' || res.reason === 'timeout') {
    return { ...res, nextStepReminder: STILL_RUNNING_REMINDER };
  }
  return { ...res, nextStepReminder: TURN_DONE_REMINDER };
}

async function executeTool(name, args = {}, ctx = {}) {
  const signal = ctx.signal || null;
  const progressToken = ctx.progressToken;

  switch (name) {
    case 'dsh_status': {
      const health = await callBridge('GET', '/v1/health?includeTasks=1', undefined, 15000, signal);
      return { ...health, recentTasks: health.tasks || [] };
    }

    case 'dsh_get_stats':
      return await callBridge('GET', '/v1/stats', undefined, 15000, signal);

    case 'dsh_list_models':
      return await callBridge('GET', '/v1/models', undefined, 20000, signal);

    case 'dsh_list_workspaces':
      return await callBridge('GET', '/v1/workspaces', undefined, 15000, signal);

    case 'dsh_dispatch_task': {
      const wait = args.wait !== false;
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 180, 5), 300);
      const payload = {
        prompt: args.prompt, cwd: args.cwd, workspaceId: args.workspaceId, title: args.title,
        role: args.role, images: args.images,
        verifyCommand: args.verifyCommand,
        fastVerifyCommand: args.fastVerifyCommand,
        fullVerifyCommand: args.fullVerifyCommand,
        blockedPathGlobs: args.blockedPathGlobs,
        maxChangedFiles: args.maxChangedFiles,
        safetyMode: args.safetyMode,
        maxVerifyRetries: args.maxVerifyRetries,
        permissionPreset: args.permissionPreset, provider: args.provider, model: args.model,
        reasoningEffort: args.reasoningEffort, wait, autoContinue: args.autoContinue,
        templateId: args.templateId,
        priority: args.priority !== undefined && args.priority !== null ? Number(args.priority) : undefined,
        ...(args.requestKey ? { requestKey: String(args.requestKey) } : {}),
        timeoutMs: timeoutSec * 1000,
      };
      // Allow extra headroom for verify retries on top of wait timeout
      const httpTimeout = (timeoutSec + 90) * 1000;
      const progressState = { step: 0 };
      const stopSse = wait ? startSseProgressBridge(null, progressToken, progressState) : () => {};
      try {
        return attachNextStepReminder(await callBridge('POST', '/v1/dispatch', payload, httpTimeout, signal));
      } finally {
        stopSse();
      }
    }

    case 'dsh_preview_dispatch': {
      return await callBridge('POST', '/v1/dispatch/preview', { ...args }, 15000, signal);
    }

    case 'dsh_dispatch_batch': {
      const wait = args.wait !== false;
      const runAsync = Boolean(args.async);
      const isolateWorktree = args.isolateWorktree;
      const requireIsolation = args.requireIsolation;
      const tasks = (args.tasks || []).map((t) => ({
        ...t,
        timeoutMs: Math.min(Math.max(Number(t.timeoutSec) || 180, 5), 300) * 1000,
      }));
      const batchPayload = {
        tasks,
        wait,
        ...(isolateWorktree !== undefined ? { isolateWorktree: Boolean(isolateWorktree) } : {}),
        ...(requireIsolation !== undefined ? { requireIsolation: Boolean(requireIsolation) } : {}),
      };
      if (runAsync) {
        return await callBridge('POST', '/v1/batches', batchPayload, 30000, signal);
      }
      // Unified effectiveWait: DAG edges or any child with wait=true require waiting timeout sizing
      const hasDag = tasks.some((t) => Array.isArray(t?.dependsOn) && t.dependsOn.length > 0);
      const effectiveWait = hasDag || wait || tasks.some((t) => t?.wait === true);
      // Dynamically size HTTP timeout for serial / queued batches up to 30 minutes
      const sumTimeoutMs = tasks.reduce((acc, t) => acc + t.timeoutMs, 0);
      const httpTimeout = effectiveWait ? Math.min(Math.max(sumTimeoutMs + 60000, 180000), 1800000) : 60000;
      const progressState = { step: 0 };
      if (progressToken !== undefined && progressToken !== null) {
        progressState.step += 1;
        emitProgress(progressToken, progressState.step, `正在派发批量任务（共 ${tasks.length} 项）...`);
      }
      const stopSse = effectiveWait ? startSseProgressBridge(null, progressToken, progressState) : () => {};
      const stopTicker = effectiveWait ? startProgressTicker(progressToken, `批量任务执行中（${tasks.length} 项）`, progressState) : () => {};
      try {
        const res = await callBridge('POST', '/v1/dispatch-batch', batchPayload, httpTimeout, signal);
        if (progressToken !== undefined && progressToken !== null) {
          progressState.step += 1;
          emitProgress(progressToken, progressState.step, effectiveWait ? `批量任务已返回（${tasks.length} 项）` : `批量任务已入队（${tasks.length} 项）`);
        }
        return res;
      } finally {
        stopTicker();
        stopSse();
      }
    }

    case 'dsh_get_batch': {
      return await callBridge('GET', `/v1/batches/${encodeURIComponent(String(args.batchId))}`, undefined, 15000, signal);
    }

    case 'dsh_cancel_batch': {
      return await callBridge('POST', `/v1/batches/${encodeURIComponent(String(args.batchId))}/cancel`, {}, 30000, signal);
    }

    case 'dsh_wait_session': {
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 180, 5), 300);
      const stopSse = startSseProgressBridge(args.sessionId, progressToken);
      try {
        return attachNextStepReminder(await callBridge(
          'POST',
          `/v1/session/${encodeURIComponent(args.sessionId)}/wait`,
          { afterSeq: args.afterSeq, verifyCommand: args.verifyCommand, timeoutMs: timeoutSec * 1000 },
          (timeoutSec + 90) * 1000,
          signal,
        ));
      } finally {
        stopSse();
      }
    }

    case 'dsh_respond_input': {
      const wait = Boolean(args.wait);
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 120, 5), 300);
      const res = await callBridge(
        'POST',
        `/v1/session/${encodeURIComponent(args.sessionId)}/respond`,
        {
          decision: args.decision || '',
          reply: args.reply || '',
          requestId: args.requestId || '',
          wait,
          timeoutMs: timeoutSec * 1000,
        },
        wait ? (timeoutSec + 45) * 1000 : 20000,
        signal,
      );
      return res.waitResult ? { ...res, waitResult: attachNextStepReminder(res.waitResult) } : res;
    }

    case 'dsh_verify_task':
      return await callBridge(
        'POST',
        `/v1/session/${encodeURIComponent(args.sessionId)}/verify`,
        { verifyCommand: args.verifyCommand || '' },
        610000,
        signal,
      );

    case 'dsh_get_session': {
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
      return await callBridge('GET', `/v1/session/${encodeURIComponent(args.sessionId)}/messages?limit=${limit}`, undefined, 20000, signal);
    }

    case 'dsh_get_changes':
      return await callBridge('GET', `/v1/session/${encodeURIComponent(args.sessionId)}/changes`, undefined, 20000, signal);

    case 'dsh_get_diff': {
      const qs = new URLSearchParams();
      if (Array.isArray(args.files) && args.files.length > 0) qs.set('files', args.files.join(','));
      if (args.maxChars) qs.set('maxChars', String(args.maxChars));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return await callBridge('GET', `/v1/session/${encodeURIComponent(args.sessionId)}/diff${suffix}`, undefined, 25000, signal);
    }

    case 'dsh_rollback_task':
      return await callBridge(
        'POST',
        `/v1/session/${encodeURIComponent(args.sessionId)}/rollback`,
        { files: Array.isArray(args.files) ? args.files : [] },
        30000,
        signal,
      );

    case 'dsh_switch_model':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/switch-model`, {
        provider: args.provider, model: args.model, reasoningEffort: args.reasoningEffort || '',
      }, 15000, signal);

    case 'dsh_model_health': {
      if (args.action === 'reset') {
        return await callBridge('POST', '/v1/model-health/reset', { modelKey: args.modelKey || '' }, 10000, signal);
      }
      return await callBridge('GET', '/v1/model-health', undefined, 10000, signal);
    }

    case 'dsh_manage_profiles': {
      const action = args.action || 'list';
      if (action === 'list') {
        return await callBridge('GET', '/v1/profiles', undefined, 10000, signal);
      }
      return await callBridge('POST', '/v1/profiles', { action, id: args.id, profile: args.profile }, 15000, signal);
    }

    case 'dsh_cleanup_checkpoints': {
      if (args.action === 'gc') {
        return await callBridge('POST', '/v1/checkpoints/gc', {
          maxCount: args.maxCount,
          maxTotalMb: args.maxTotalMb,
          forceAll: Boolean(args.forceAll),
        }, 30000, signal);
      }
      return await callBridge('GET', '/v1/checkpoints', undefined, 15000, signal);
    }

    case 'dsh_cleanup_worktree': {
      if (args.action === 'remove') {
        return await callBridge('POST', '/v1/worktree/cleanup', {
          id: args.id,
          worktreeRoot: args.worktreeRoot,
          deleteBranch: Boolean(args.deleteBranch),
        }, 30000, signal);
      }
      return await callBridge('GET', '/v1/worktrees', undefined, 15000, signal);
    }

    case 'dsh_followup_task': {
      const wait = args.wait !== false;
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 180, 5), 300);
      const progressState = { step: 0 };
      if (progressToken !== undefined && progressToken !== null) {
        progressState.step += 1;
        emitProgress(progressToken, progressState.step, `正在向会话 ${args.sessionId} 发送跟进指令...`);
      }
      const stopSse = wait ? startSseProgressBridge(args.sessionId, progressToken, progressState) : () => {};
      const stopTicker = wait ? startProgressTicker(progressToken, `等待会话 ${args.sessionId} 跟进执行`, progressState) : () => {};
      try {
        const res = attachNextStepReminder(await callBridge('POST', '/v1/followup', {
          sessionId: args.sessionId, prompt: args.prompt, images: args.images,
          verifyCommand: args.verifyCommand, role: args.role, resetBudget: Boolean(args.resetBudget),
          ...(args.requestKey ? { requestKey: String(args.requestKey) } : {}),
          ...(args.forceTakeover === true ? { forceTakeover: true } : {}),
          wait, timeoutMs: timeoutSec * 1000,
        }, (timeoutSec + 90) * 1000, signal));
        if (progressToken !== undefined && progressToken !== null) {
          progressState.step += 1;
          emitProgress(progressToken, progressState.step, wait ? `会话 ${args.sessionId} 跟进轮次已完成` : `会话 ${args.sessionId} 跟进指令已发送`);
        }
        return res;
      } finally {
        stopTicker();
        stopSse();
      }
    }

    case 'dsh_nudge_session':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/nudge`, { prompt: args.prompt || '' }, 15000, signal);

    case 'dsh_cancel_session':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/cancel`, {}, 15000, signal);

    case 'dsh_delete_session': {
      if (args.deleteCompleted) {
        return await callBridge('POST', '/v1/sessions/delete-completed', {
          sessionIds: Array.isArray(args.sessionIds) ? args.sessionIds : [],
        }, 60000, signal);
      }
      if (!args.sessionId) {
        throw new Error('请传入 sessionId，或设置 deleteCompleted: true 批量删除已完工会话');
      }
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/delete`, {}, 15000, signal);
    }

    case 'dsh_get_logs': {
      const qs = new URLSearchParams();
      if (args.afterSeq !== undefined && args.afterSeq !== null) qs.set('afterSeq', String(Number(args.afterSeq)));
      if (args.limit !== undefined && args.limit !== null) qs.set('limit', String(Math.min(Math.max(Number(args.limit) || 100, 1), 500)));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return await callBridge('GET', `/v1/session/${encodeURIComponent(args.sessionId)}/logs${suffix}`, undefined, 20000, signal);
    }

    case 'dsh_merge_worktree':
      return await callBridge('POST', '/v1/worktrees/merge', {
        id: args.id,
        targetBranch: args.targetBranch,
        dryRun: args.dryRun !== undefined ? Boolean(args.dryRun) : undefined,
        autoCommit: args.autoCommit !== undefined ? Boolean(args.autoCommit) : undefined,
        autoCommitMessage: args.autoCommitMessage,
        cleanup: args.cleanup !== undefined ? Boolean(args.cleanup) : undefined,
        deleteBranch: args.deleteBranch !== undefined ? Boolean(args.deleteBranch) : undefined,
      }, 60000, signal);

    case 'dsh_manage_templates': {
      const action = args.action || 'list';
      if (action === 'list') {
        return await callBridge('GET', '/v1/templates', undefined, 15000, signal);
      }
      if (action === 'delete') {
        if (!args.id) throw new Error('action=delete 时必须传入模板 id');
        return await callBridge('DELETE', `/v1/templates/${encodeURIComponent(args.id)}`, undefined, 15000, signal);
      }
      if (action === 'upsert') {
        if (!args.template || typeof args.template !== 'object') throw new Error('action=upsert 时必须传入 template 对象');
        const payload = {
          ...args.template,
          ...(args.id && !args.template.id ? { id: args.id } : {}),
        };
        return await callBridge('POST', '/v1/templates', payload, 15000, signal);
      }
      throw new Error(`不支持的 template action: ${action}`);
    }

    case 'dsh_queue_control': {
      const action = args.action || 'status';
      if (action === 'pause') return await callBridge('POST', '/v1/queue/pause', {}, 15000, signal);
      if (action === 'resume') return await callBridge('POST', '/v1/queue/resume', {}, 15000, signal);
      if (action === 'priority') {
        if (!args.sessionId) throw new Error('action=priority 时必须传入 sessionId');
        if (args.priority === undefined || args.priority === null) throw new Error('action=priority 时必须传入 priority');
        return await callBridge('POST', '/v1/queue/priority', {
          sessionId: args.sessionId,
          priority: Number(args.priority),
        }, 15000, signal);
      }
      return await callBridge('GET', '/v1/queue', undefined, 15000, signal);
    }

    case 'dsh_recovery': {
      const action = args.action || 'list';
      if (action === 'dismiss') {
        return await callBridge('POST', '/v1/recovery/dismiss', args.sessionId ? { sessionId: args.sessionId } : {}, 15000, signal);
      }
      if (action === 'resume') {
        if (!args.sessionId) throw new Error('action=resume 时必须传入 sessionId');
        return await callBridge('POST', '/v1/recovery/resume', { sessionId: args.sessionId }, 30000, signal);
      }
      return await callBridge('GET', '/v1/recovery', undefined, 15000, signal);
    }

    case 'dsh_export_report': {
      const format = args.format === 'markdown' ? 'markdown' : 'json';
      return await callBridge('GET', `/v1/stats/export?format=${encodeURIComponent(format)}`, undefined, 20000, signal);
    }

    case 'dsh_search_archive': {
      const qs = new URLSearchParams();
      if (args.query) qs.set('query', String(args.query));
      if (args.status) qs.set('status', String(args.status));
      if (args.project) qs.set('project', String(args.project));
      if (args.limit) qs.set('limit', String(args.limit));
      if (args.mode) qs.set('mode', String(args.mode));
      if (args.cursor) qs.set('cursor', String(args.cursor));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return await callBridge('GET', `/v1/archive${suffix}`, undefined, 15000, signal);
    }

    case 'dsh_test_webhook': {
      return await callBridge('POST', '/v1/webhook/test', {
        ...(args.webhookType ? { webhookType: args.webhookType } : {}),
        ...(args.webhookUrl !== undefined ? { webhookUrl: args.webhookUrl } : {}),
        ...(args.webhookSecret !== undefined ? { webhookSecret: args.webhookSecret } : {}),
        ...(args.webhookTelegramChatId !== undefined ? { webhookTelegramChatId: args.webhookTelegramChatId } : {}),
      }, 15000, signal);
    }

    case 'dsh_promote_task': {
      return await callBridge('POST', '/v1/task/promote', {
        sessionId: args.sessionId,
        target: args.target || 'template',
        ...(args.id ? { id: args.id } : {}),
        ...(args.name ? { name: args.name } : {}),
      }, 15000, signal);
    }

    case 'dsh_handoff_session': {
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/handoff`, {
        toClient: args.toClient,
        ...(args.fromClient ? { fromClient: args.fromClient } : {}),
        ...(args.expectedOwner ? { expectedOwner: args.expectedOwner } : {}),
        ...(args.reason ? { reason: args.reason } : {}),
        ...(args.note ? { note: args.note } : {}),
        ...(args.force === true ? { force: true } : {}),
      }, 15000, signal);
    }

    case 'dsh_doctor': {
      const qs = args.probe ? '?probe=1' : '';
      return await callBridge('GET', `/v1/doctor${qs}`, undefined, 20000, signal);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

let responseMode = 'newline';
function writeMessage(msg) {
  const json = JSON.stringify(msg);
  if (responseMode === 'content-length') {
    process.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + '\n');
  }
}

async function handleRpc(req) {
  if (!req || typeof req !== 'object') return;
  const { id, method, params } = req;

  // Handle JSON-RPC notifications (no `id`)
  if (id === undefined || id === null) {
    if (method === 'notifications/cancelled' && params?.requestId !== undefined) {
      const ac = inFlightControllers.get(String(params.requestId));
      if (ac) {
        try { ac.abort(); } catch { /* ignore */ }
      }
    }
    return;
  }

  try {
    if (method === 'initialize') {
      const clientProto = typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
      const instructions = await loadLiveWorkflowPrompt();
      return writeMessage({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions,
        },
      });
    }
    if (method === 'ping') return writeMessage({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'prompts/list') return writeMessage({ jsonrpc: '2.0', id, result: { prompts: PROMPTS } });
    if (method === 'prompts/get') {
      if (params?.name !== 'dsh_commander_workflow') {
        return writeMessage({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${params?.name}` } });
      }
      const text = await loadLiveWorkflowPrompt();
      return writeMessage({
        jsonrpc: '2.0', id,
        result: { description: 'DSH 指挥中心协同工作流规范', messages: [{ role: 'user', content: { type: 'text', text } }] },
      });
    }
    if (method === 'tools/call') {
      const reqKey = String(id);
      const ac = new AbortController();
      inFlightControllers.set(reqKey, ac);
      try {
        const result = await executeTool(params?.name, params?.arguments || {}, {
          signal: ac.signal,
          progressToken: params?._meta?.progressToken,
        });
        return writeMessage({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
      } catch (err) {
        return writeMessage({
          jsonrpc: '2.0', id,
          result: { isError: true, content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }] },
        });
      } finally {
        inFlightControllers.delete(reqKey);
      }
    }
    return writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    return writeMessage({ jsonrpc: '2.0', id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } });
  }
}

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;

function sendJsonRpcError(id, code, message) {
  writeMessage({
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  });
}

let buffer = Buffer.alloc(0);
let fatalInputError = false;
function pumpBuffer() {
  if (fatalInputError) return;
  while (buffer.length > 0) {
    let start = 0;
    while (start < buffer.length && (buffer[start] === 0x0a || buffer[start] === 0x0d)) start += 1;
    if (start > 0) buffer = buffer.subarray(start);
    if (buffer.length === 0) return;

    const headPreview = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
    if (/^Content-Length:/i.test(headPreview)) {
      responseMode = 'content-length';
      const sepIdx = buffer.indexOf('\r\n\r\n');
      if (sepIdx === -1) {
        if (buffer.length > MAX_HEADER_BYTES) {
          sendJsonRpcError(null, -32600, `Invalid Request: header exceeds ${MAX_HEADER_BYTES} bytes`);
          buffer = Buffer.alloc(0);
          fatalInputError = true;
          process.stdin.destroy();
        }
        return;
      }
      const headerText = buffer.subarray(0, sepIdx).toString('ascii');
      const m = headerText.match(/^Content-Length:\s*([^\r\n]+)$/im);
      const rawLen = m ? m[1].trim() : '';
      if (!m || !/^\d+$/.test(rawLen)) {
        sendJsonRpcError(null, -32600, 'Invalid Request: malformed Content-Length header');
        buffer = Buffer.alloc(0);
        fatalInputError = true;
        process.stdin.destroy();
        return;
      }
      const contentLen = Number(rawLen);
      if (!Number.isSafeInteger(contentLen) || contentLen < 0 || contentLen > MAX_MESSAGE_BYTES) {
        sendJsonRpcError(null, -32600, `Invalid Request: Content-Length ${rawLen} exceeds max ${MAX_MESSAGE_BYTES} bytes`);
        buffer = Buffer.alloc(0);
        fatalInputError = true;
        process.stdin.destroy();
        return;
      }
      const bodyStart = sepIdx + 4;
      if (buffer.length < bodyStart + contentLen) return;
      const bodyText = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
      buffer = buffer.subarray(bodyStart + contentLen);
      let parsed;
      try {
        parsed = JSON.parse(bodyText);
      } catch (err) {
        sendJsonRpcError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      void handleRpc(parsed);
      continue;
    }

    const nlIdx = buffer.indexOf(0x0a);
    if (nlIdx === -1) {
      if (buffer.length > MAX_MESSAGE_BYTES) {
        sendJsonRpcError(null, -32600, `Invalid Request: message exceeds max ${MAX_MESSAGE_BYTES} bytes`);
        buffer = Buffer.alloc(0);
        fatalInputError = true;
        process.stdin.destroy();
      }
      return;
    }
    if (nlIdx > MAX_MESSAGE_BYTES) {
      sendJsonRpcError(null, -32600, `Invalid Request: message exceeds max ${MAX_MESSAGE_BYTES} bytes`);
      buffer = buffer.subarray(nlIdx + 1);
      continue;
    }
    const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
    buffer = buffer.subarray(nlIdx + 1);
    if (!line) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      sendJsonRpcError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    void handleRpc(parsed);
  }
}

process.stdin.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); pumpBuffer(); });
process.stdin.on('end', () => process.exit(0));

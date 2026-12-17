#!/usr/bin/env node
/**
 * Zero-dependency MCP stdio server for DSH Commander (v2.2.0).
 * Connects to the local DSH Desktop `dsh-commander` plugin bridge
 * via `%APPDATA%/dsh-desktop/harness/dsh-commander/bridge.json`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVER_NAME = 'dsh-commander';
const SERVER_VERSION = '2.2.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

const FALLBACK_WORKFLOW_PROMPT = [
  '【DSH 指挥中心协同工作流（所有接入本插件的 AI 必须遵守）】',
  '1. 尊重用户预选模型：派单前先调用 dsh_status 确认 DSH 在线及用户手动选好的接单模型与角色模型；调用 dsh_dispatch_task 时不要随意覆盖 provider/model（可按需传 role: coding/vision/reasoning）。',
  '2. 清晰派单并防打扰用户桌面：整理明确的目标、项目目录、技术约束与验收标准（如有参考截图用 images 透传，如有构建/单测命令用 verifyCommand 走自动验收门禁），派发给 DSH 执行并明确要求无头/命令行/后台接口自测，严禁抢占用户鼠标、键盘或正常使用中的窗口焦点。',
  '3. 全程盯紧防中途偷停：开启自动续推监工（autoContinue）；若 DSH 单轮超时仍在跑就立刻继续 dsh_wait_session；若 DSH 没做完就提前停步或反问“是否继续”，必须第一时间发 dsh_followup_task 或 dsh_nudge_session 催它做完，绝不搁置。',
  '4. 独立审核与无打扰实测：DSH 全部做完后，结合 verifyResult、dsh_get_changes 改动摘要与 dsh_get_session 记录亲自审查产出代码并运行真实无打扰实测，严禁未经检查直接转交半成品。',
  '5. 不对就打回返工：发现 Bug、报错、遗漏或未达预期时，列出具体问题清单与复现证据，通过 dsh_followup_task 打回让 DSH 继续修改并复审（建议最多 2–3 轮；若改乱可用 dsh_rollback_task 回滚到检查点）。',
  '6. 实在没办法再亲自兜底：只有当 DSH 多轮修改仍无法解决关键难题、触发预算熔断或陷入死循环时，才由指挥端 AI 亲自出手修复完善并重测。',
  '7. 全部测通后再交付：确保最终产品完整可用、无报错且符合需求后，再向用户交付成品并简明汇报实测结果。',
].join('\n');

const TURN_DONE_REMINDER =
  'DSH 已完成本轮执行。按用户协同规范：先确认是否已彻底完成全部目标（若未做完或仍在问“是否继续”，立即调用 dsh_followup_task/dsh_nudge_session 催它继续）；若已全部完成，请结合 verifyResult 与 changes 改动摘要亲自审核并执行无打扰真实实测（禁止抢鼠键/窗口），发现问题就打回返工，多轮改不好再亲自兜底完善，测通后交付。';

const EARLY_STOP_URGENT_REMINDER =
  '【紧急提醒：DSH 提前停步 / 验收失败 / 预算熔断 / 等待确认！】请立刻检查返回中的 stopReason / verifyResult / budgetTripReason / assistantText：若未完工就停步则马上发 dsh_followup_task 或 dsh_nudge_session 催干完；若验收屡次失败或触发预算熔断，请决定是否由你亲自接手兜底修复！';

const STILL_RUNNING_REMINDER =
  'DSH 仍在执行中（单次等待超时）。请立即继续调用 dsh_wait_session 盯紧进度（若 liveProgress.isStalled 为 true 则检查并介入），不要中途放弃监控。';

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

async function callBridge(method, endpoint, body = undefined, timeoutMs = 310000) {
  const bridge = loadBridgeInfo();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(`${bridge.url}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await resp.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text || `HTTP ${resp.status}` }; }
    if (!resp.ok || data.ok === false) throw new Error(data.error || `DSH bridge returned HTTP ${resp.status}`);
    return data;
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`调用 DSH 桥接超时 (${Math.round(timeoutMs / 1000)}s)`);
    if (err?.cause?.code === 'ECONNREFUSED' || String(err).includes('ECONNREFUSED')) {
      throw new Error(`无法连接到 DSH Desktop 桥接服务 (${bridge.url})，请确认 DSH Desktop 正在运行。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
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
      '检查本机 DSH Desktop 远程指挥桥接状态、用户手动选好的接单模型、角色模型、备用模型链、自动验收门禁、预算熔断、并行槽位、协同工作流规范（workflowPrompt）及近期派单任务实时进度。派单前必须先调用本工具。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_get_stats',
    description: '获取今日与近 7 天的派单次数、Token 消耗、验收通过/失败数、自动续推次数、熔断次数、各模型消耗分布及当前并发状态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_list_models',
    description: '查看 DSH Desktop 中已配置的提供方和模型目录（含是否支持视觉图片输入），以及当前生效的接单模型、角色模型与备用链。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选过滤词（按 provider 或 model ID 模糊匹配）。' },
        limit: { type: 'integer', description: '最多返回的模型条目数（默认 40）。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_list_workspaces',
    description: '列出 DSH Desktop 已配置的工作区列表（id/title/path）以及可用的权限预设档位。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: '可选工作区名称或路径关键词过滤。' } },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_dispatch_task',
    description:
      '向 DSH Desktop 派发开发/制作/修改任务。默认严格使用用户选好的模型（支持 role 路由、视觉自动切换、遇错自动切备用链），派单前自动建立检查点，支持 images 截图透传、verifyCommand 自动验收门禁（失败自动把报错打回给 DSH 修）、防中途偷停自动续推和同目录防冲突串行锁。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '简短清晰的任务标题。' },
        prompt: { type: 'string', description: '完整任务指令（包含目标、目录、技术约束、交付物和验收标准）。' },
        cwd: { type: 'string', description: '目标项目绝对路径（自动匹配既有工作区，同目录自动防冲突排队）。' },
        workspaceId: { type: 'string', description: '可选：直接指定 DSH 工作区 ID（与 cwd 二选一）。' },
        sessionId: { type: 'string', description: '可选：复用已有 DSH 会话；省略则新建会话。' },
        images: { type: 'array', items: { type: 'string' }, description: '可选：本地参考截图绝对路径数组（最多 4 张，png/jpg/webp/gif）。' },
        role: { type: 'string', enum: ['coding', 'vision', 'reasoning'], description: '可选：按任务角色使用用户在指挥中心绑定的对应角色模型（未绑定则沿用主模型）。' },
        verifyCommand: { type: 'string', description: '可选：DSH 完工后自动在后台无打扰执行的验收命令（如 "npm run build && npm test"），失败将自动把真实报错打回给 DSH 修复！' },
        maxVerifyRetries: { type: 'integer', description: '可选：验收失败自动打回 DSH 修复的最大次数（0–5，默认跟随指挥中心配置）。' },
        permissionPreset: { type: 'string', description: '可选：权限预设；省略则按 DSH 指挥中心配置。' },
        provider: { type: 'string', description: '仅当用户明确要求临时覆盖模型时才填；默认留空。' },
        model: { type: 'string', description: '仅当用户明确要求临时覆盖模型时才填；默认留空。' },
        reasoningEffort: { type: 'string', description: '可选推理强度覆盖；默认留空。' },
        wait: { type: 'boolean', description: '是否等待本轮执行完成（默认 true）。' },
        autoContinue: { type: 'boolean', description: '是否开启防中途偷停自动续推监工（默认跟随配置 true）。' },
        timeoutSec: { type: 'integer', description: 'wait=true 时的等待超时秒数（默认 180，最大 300）。' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_dispatch_batch',
    description:
      '批量派发多个独立任务给 DSH Desktop：不同项目目录（cwd）自动并发执行（受最大并发数保护），相同目录自动串行排队防改冲突，支持统一等待全部完成并汇总结果。',
    inputSchema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: '任务数组（最多 10 个），每项字段与 dsh_dispatch_task 相同（title/prompt/cwd/verifyCommand/role/images 等）。',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              prompt: { type: 'string' },
              cwd: { type: 'string' },
              workspaceId: { type: 'string' },
              role: { type: 'string', enum: ['coding', 'vision', 'reasoning'] },
              verifyCommand: { type: 'string' },
              images: { type: 'array', items: { type: 'string' } },
              timeoutSec: { type: 'integer' },
            },
            required: ['prompt'],
          },
        },
        wait: { type: 'boolean', description: '是否等待本批全部任务执行完成（默认 true）。' },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_wait_session',
    description: '等待指定 DSH 会话完成当前轮次（含自动续推与自动验收门禁），返回最新回复、实时进度、验收结果与改动摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        afterSeq: { type: 'integer', description: '可选：仅收集该 seq 之后的助手输出。' },
        verifyCommand: { type: 'string', description: '可选：覆盖本次等待结束后的自动验收命令。' },
        timeoutSec: { type: 'integer', description: '等待超时秒数（默认 180，最大 300）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_verify_task',
    description: '在指定 DSH 会话对应的项目目录中，无打扰后台执行一次构建/测试验收命令（windowsHide），返回退出码、耗时与输出日志。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        verifyCommand: { type: 'string', description: '可选：要运行的验收命令（省略则使用该任务或指挥中心默认验收命令）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_session',
    description: '读取指定 DSH 会话的实时状态、当前模型、看门狗进度（elapsedSec/lastToolName/isStalled）及最近的消息与错误记录。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        limit: { type: 'integer', description: '最多返回最近多少条消息（默认 20，最大 100）。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_changes',
    description: '查看指定 DSH 会话自派单前检查点以来的精确文件改动（新增/修改/删除列表与 diff 统计）。',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: 'DSH 会话 ID。' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_rollback_task',
    description: '将指定 DSH 会话的目标目录一键安全回滚到派单前自动建立的检查点。',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: '要回滚的 DSH 会话 ID。' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_switch_model',
    description: '中途手动切换指定 DSH 会话所使用的 AI 模型（不修改全局默认模型）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        provider: { type: 'string', description: '目标提供方 ID。' },
        model: { type: 'string', description: '目标模型 ID。' },
        reasoningEffort: { type: 'string', description: '可选推理强度。' },
      },
      required: ['sessionId', 'provider', 'model'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_followup_task',
    description: '向原 DSH 会话发送审核问题清单与返工要求（支持附带报错截图 images 与 verifyCommand；多轮返工时可自动升级至深思模型）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '原 DSH 会话 ID。' },
        prompt: { type: 'string', description: '审核问题清单与具体返工要求。' },
        images: { type: 'array', items: { type: 'string' }, description: '可选：附带报错或对比截图路径数组。' },
        verifyCommand: { type: 'string', description: '可选：返工后自动运行的验收命令。' },
        role: { type: 'string', enum: ['coding', 'vision', 'reasoning'], description: '可选：指定本轮返工的角色模型。' },
        wait: { type: 'boolean', description: '是否等待本轮返工完成（默认 true）。' },
        timeoutSec: { type: 'integer', description: 'wait=true 时的等待超时秒数（默认 180，最大 300）。' },
      },
      required: ['sessionId', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_nudge_session',
    description: '立即催促停下来或暂停等待确认的 DSH 会话继续把剩余任务一口气做完（防中途偷停）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'DSH 会话 ID。' },
        prompt: { type: 'string', description: '可选：自定义催促/继续指令；留空则用默认防偷停续推指令。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cancel_session',
    description: '立即停止正在运行的 DSH 会话。',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: '要停止的 DSH 会话 ID。' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
];

const PROMPTS = [
  {
    name: 'dsh_commander_workflow',
    description: '获取用户配置在 DSH 指挥中心的协同工作流规范。',
    arguments: [],
  },
];

function attachNextStepReminder(res) {
  if (!res) return res;
  if (res.needsImmediateAction || res.stoppedEarly || res.budgetTripped || res.status === 'input-required' || (res.verifyResult && !res.verifyResult.passed)) {
    return { ...res, nextStepReminder: EARLY_STOP_URGENT_REMINDER };
  }
  if (res.status === 'running' && res.reason === 'timeout') {
    return { ...res, nextStepReminder: STILL_RUNNING_REMINDER };
  }
  if (res.status === 'idle') {
    return { ...res, nextStepReminder: TURN_DONE_REMINDER };
  }
  return res;
}

async function executeTool(name, args = {}) {
  switch (name) {
    case 'dsh_status': {
      const [health, tasksResp] = await Promise.all([
        callBridge('GET', '/v1/health', undefined, 15000),
        callBridge('GET', '/v1/tasks', undefined, 15000),
      ]);
      return {
        ...health,
        workflowPrompt: health.workflowPrompt || FALLBACK_WORKFLOW_PROMPT,
        recentTasks: (tasksResp.tasks || []).slice(0, 10),
      };
    }

    case 'dsh_get_stats':
      return await callBridge('GET', '/v1/stats', undefined, 15000);

    case 'dsh_list_models': {
      const data = await callBridge('GET', '/v1/models', undefined, 20000);
      const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const limit = Math.min(Math.max(Number(args.limit) || 40, 1), 200);
      const matched = [];
      for (const g of (data.catalog?.groups || [])) {
        for (const m of (g.models || [])) {
          const hay = `${g.id} ${g.label} ${m.id} ${m.label}`.toLowerCase();
          if (q && !hay.includes(q)) continue;
          matched.push({
            provider: g.id, providerLabel: g.label, model: m.id, modelLabel: m.label,
            supportsImage: m.supportsImage, reasoningEfforts: m.reasoningEfforts,
          });
        }
      }
      return { effective: data.effective, dshDefault: data.dshDefault, config: data.config, totalMatched: matched.length, models: matched.slice(0, limit) };
    }

    case 'dsh_list_workspaces': {
      const data = await callBridge('GET', '/v1/workspaces', undefined, 15000);
      const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const list = (data.workspaces || []).filter((w) => !q || `${w.id} ${w.title} ${w.path}`.toLowerCase().includes(q));
      return { total: list.length, defaultWorkspaceId: data.defaultWorkspaceId, permissionPresets: data.permissionPresets, workspaces: list };
    }

    case 'dsh_dispatch_task': {
      const wait = args.wait !== false;
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 180, 5), 300);
      const payload = {
        title: args.title, prompt: args.prompt, cwd: args.cwd, workspaceId: args.workspaceId,
        sessionId: args.sessionId, images: args.images, role: args.role,
        verifyCommand: args.verifyCommand, maxVerifyRetries: args.maxVerifyRetries,
        permissionPreset: args.permissionPreset, provider: args.provider, model: args.model,
        reasoningEffort: args.reasoningEffort, wait, autoContinue: args.autoContinue,
        timeoutMs: timeoutSec * 1000,
      };
      return attachNextStepReminder(await callBridge('POST', '/v1/dispatch', payload, (timeoutSec + 25) * 1000));
    }

    case 'dsh_dispatch_batch': {
      const wait = args.wait !== false;
      const tasks = (args.tasks || []).map((t) => ({
        ...t,
        timeoutMs: Math.min(Math.max(Number(t.timeoutSec) || 180, 5), 300) * 1000,
      }));
      return await callBridge('POST', '/v1/dispatch-batch', { tasks, wait }, 320000);
    }

    case 'dsh_wait_session': {
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 180, 5), 300);
      return attachNextStepReminder(await callBridge(
        'POST',
        `/v1/session/${encodeURIComponent(args.sessionId)}/wait`,
        { afterSeq: args.afterSeq, verifyCommand: args.verifyCommand, timeoutMs: timeoutSec * 1000 },
        (timeoutSec + 25) * 1000,
      ));
    }

    case 'dsh_verify_task':
      return await callBridge(
        'POST',
        `/v1/session/${encodeURIComponent(args.sessionId)}/verify`,
        { verifyCommand: args.verifyCommand || '' },
        180000,
      );

    case 'dsh_get_session': {
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
      return await callBridge('GET', `/v1/session/${encodeURIComponent(args.sessionId)}/messages?limit=${limit}`, undefined, 20000);
    }

    case 'dsh_get_changes':
      return await callBridge('GET', `/v1/session/${encodeURIComponent(args.sessionId)}/changes`, undefined, 20000);

    case 'dsh_rollback_task':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/rollback`, {}, 30000);

    case 'dsh_switch_model':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/switch-model`, {
        provider: args.provider, model: args.model, reasoningEffort: args.reasoningEffort || '',
      }, 15000);

    case 'dsh_followup_task': {
      const wait = args.wait !== false;
      const timeoutSec = Math.min(Math.max(Number(args.timeoutSec) || 180, 5), 300);
      return attachNextStepReminder(await callBridge('POST', '/v1/followup', {
        sessionId: args.sessionId, prompt: args.prompt, images: args.images,
        verifyCommand: args.verifyCommand, role: args.role, wait, timeoutMs: timeoutSec * 1000,
      }, (timeoutSec + 25) * 1000));
    }

    case 'dsh_nudge_session':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/nudge`, { prompt: args.prompt || '' }, 15000);

    case 'dsh_cancel_session':
      return await callBridge('POST', `/v1/session/${encodeURIComponent(args.sessionId)}/cancel`, {}, 15000);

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
  if (id === undefined || id === null) return;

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
      try {
        const result = await executeTool(params?.name, params?.arguments || {});
        return writeMessage({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] } });
      } catch (err) {
        return writeMessage({
          jsonrpc: '2.0', id,
          result: { isError: true, content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }] },
        });
      }
    }
    return writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    return writeMessage({ jsonrpc: '2.0', id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } });
  }
}

let buffer = Buffer.alloc(0);
function pumpBuffer() {
  while (buffer.length > 0) {
    let start = 0;
    while (start < buffer.length && (buffer[start] === 0x0a || buffer[start] === 0x0d)) start++;
    if (start > 0) buffer = buffer.subarray(start);
    if (buffer.length === 0) return;

    const headPreview = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
    if (/^Content-Length:/i.test(headPreview)) {
      responseMode = 'content-length';
      const sepIdx = buffer.indexOf('\r\n\r\n');
      if (sepIdx === -1) return;
      const m = buffer.subarray(0, sepIdx).toString('ascii').match(/Content-Length:\s*(\d+)/i);
      if (!m) { buffer = buffer.subarray(sepIdx + 4); continue; }
      const contentLen = Number(m[1]);
      const bodyStart = sepIdx + 4;
      if (buffer.length < bodyStart + contentLen) return;
      const bodyText = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
      buffer = buffer.subarray(bodyStart + contentLen);
      try { void handleRpc(JSON.parse(bodyText)); } catch { /* ignore */ }
      continue;
    }

    const nlIdx = buffer.indexOf(0x0a);
    if (nlIdx === -1) return;
    const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
    buffer = buffer.subarray(nlIdx + 1);
    if (!line) continue;
    try { void handleRpc(JSON.parse(line)); } catch { /* ignore */ }
  }
}

process.stdin.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); pumpBuffer(); });
process.stdin.on('end', () => process.exit(0));

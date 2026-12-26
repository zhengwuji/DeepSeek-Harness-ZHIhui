#!/usr/bin/env node
/**
 * Dedicated READ-ONLY stdio MCP server for DSH Commander (v14).
 *
 * Security isolation guarantees:
 * 1. NEVER reads the full-privilege `bridge.json` file.
 * 2. Reads ONLY `DSH_COMMANDER_READONLY_BRIDGE_FILE` or
 *    `%APPDATA%/dsh-desktop/harness/dsh-commander/readonly-bridge.json`.
 * 3. Exposes strictly 3 read-only, sanitized tools (no dispatch, approve,
 *    followup, rollback, cancel, config, or diff tools).
 * 4. Server-side bridge enforces the matching `readonly` scoped token and
 *    project allowlist (`readonlyAllowedProjects`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVER_NAME = 'dsh-commander-readonly';
const SERVER_VERSION = '14.0.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;

function resolveReadonlyBridgeFile() {
  if (process.env.DSH_COMMANDER_READONLY_BRIDGE_FILE) {
    return path.resolve(process.env.DSH_COMMANDER_READONLY_BRIDGE_FILE);
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'dsh-desktop', 'harness', 'dsh-commander', 'readonly-bridge.json');
}

function loadReadonlyBridgeInfo() {
  const file = resolveReadonlyBridgeFile();
  if (!fs.existsSync(file)) {
    throw new Error(`未启用 DSH Commander 只读桥接 (${file})。请在 DSH 指挥中心启用只读凭据并配置允许项目。`);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (parsed?.scope !== 'readonly' || !parsed?.url || !parsed?.token) {
    throw new Error(`只读桥接文件无效或权限标识非 readonly (${file})，已拒绝加载。`);
  }
  return parsed;
}

async function callReadonlyBridge(endpoint, timeoutMs = 15000) {
  const bridge = loadReadonlyBridgeInfo();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(`${bridge.url}${endpoint}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        'x-dsh-caller': 'chatgpt-readonly',
        'x-dsh-mcp-version': SERVER_VERSION,
      },
      signal: ac.signal,
    });
    const text = await resp.text();
    const data = text ? JSON.parse(text) : {};
    if (!resp.ok) {
      throw new Error(data?.error || `HTTP ${resp.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

const TOOLS = [
  {
    name: 'dsh_readonly_health',
    description: '查看 DSH Commander 只读桥接在线状态、版本和授权项目数量（脱敏，不含写入能力）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_readonly_list_tasks',
    description: '列出授权项目下已脱敏的任务状态、耗时、是否等待审批与验收通过状态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_readonly_get_task',
    description: '查询指定授权任务的脱敏进度与验收摘要（不含源码 diff、路径隐私或密钥）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标任务会话 ID。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'dsh_readonly_health':
      return await callReadonlyBridge('/v1/health');
    case 'dsh_readonly_list_tasks':
      return await callReadonlyBridge('/v1/readonly/tasks');
    case 'dsh_readonly_get_task': {
      const sid = String(args?.sessionId || '').trim();
      if (!sid) throw new Error('sessionId is required');
      return await callReadonlyBridge(`/v1/readonly/task/${encodeURIComponent(sid)}`);
    }
    default:
      throw new Error(`Read-only server does not expose tool: ${name}`);
  }
}

let useContentLength = false;
let recvBuffer = Buffer.alloc(0);

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  if (useContentLength) {
    const bytes = Buffer.from(json, 'utf8');
    process.stdout.write(`Content-Length: ${bytes.length}\r\n\r\n`);
    process.stdout.write(bytes);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function dispatchRpc(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    if (method === 'initialize') {
      const protocolVersion = params?.protocolVersion || DEFAULT_PROTOCOL_VERSION;
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }
    if (method === 'ping') {
      if (!isNotification) sendMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/list') {
      sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }
    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: false,
        },
      });
      return;
    }
    if (!isNotification) {
      sendMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (!isNotification) {
      if (method === 'tools/call') {
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: String(err?.message || err) }],
            isError: true,
          },
        });
      } else {
        sendMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: String(err?.message || err) },
        });
      }
    }
  }
}

function processBuffer() {
  while (recvBuffer.length > 0) {
    const asStr = recvBuffer.toString('utf8', 0, Math.min(recvBuffer.length, 64));
    if (/^content-length:/i.test(asStr)) {
      useContentLength = true;
      const headerEnd = recvBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const header = recvBuffer.toString('utf8', 0, headerEnd);
      const m = header.match(/content-length:\s*(\d+)/i);
      const len = m ? Number(m[1]) : 0;
      if (!Number.isFinite(len) || len <= 0 || len > MAX_MESSAGE_BYTES) {
        recvBuffer = Buffer.alloc(0);
        return;
      }
      const total = headerEnd + 4 + len;
      if (recvBuffer.length < total) return;
      const payload = recvBuffer.toString('utf8', headerEnd + 4, total);
      recvBuffer = recvBuffer.subarray(total);
      try { void dispatchRpc(JSON.parse(payload)); } catch { /* ignore */ }
      continue;
    }
    const nl = recvBuffer.indexOf('\n');
    if (nl === -1) return;
    const line = recvBuffer.toString('utf8', 0, nl).trim();
    recvBuffer = recvBuffer.subarray(nl + 1);
    if (!line) continue;
    try { void dispatchRpc(JSON.parse(line)); } catch { /* ignore */ }
  }
}

process.stdin.on('data', (chunk) => {
  recvBuffer = Buffer.concat([recvBuffer, chunk]);
  if (recvBuffer.length > MAX_MESSAGE_BYTES * 2) {
    recvBuffer = Buffer.alloc(0);
    return;
  }
  processBuffer();
});
process.stdin.resume();

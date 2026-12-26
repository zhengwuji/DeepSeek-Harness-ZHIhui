/**
 * Antigravity native Sidecar Web UI for DSH Commander (v12).
 * Renders inside Antigravity's top-right `插件` menu (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`).
 * Self-contained: uses only Node built-ins + `sidecar_sdk` so it works without the source repo.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Response, SidecarApp } from 'sidecar_sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const DASHBOARD_HTML = path.join(PLUGIN_ROOT, 'ui', 'dashboard.html');

function resolveStateDir() {
  if (process.env.DSH_COMMANDER_STATE_DIR) return path.resolve(process.env.DSH_COMMANDER_STATE_DIR);
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'dsh-desktop', 'harness', 'dsh-commander');
}

function resolveBridgeFile() {
  if (process.env.DSH_COMMANDER_BRIDGE_FILE) return path.resolve(process.env.DSH_COMMANDER_BRIDGE_FILE);
  return path.join(resolveStateDir(), 'bridge.json');
}

function resolveMcpServerPath() {
  const staged = path.join(resolveStateDir(), 'runtime', 'mcp-server.mjs');
  if (fs.existsSync(staged)) return staged;
  const local = path.join(PLUGIN_ROOT, 'server', 'mcp-server.mjs');
  if (fs.existsSync(local)) return local;
  return staged;
}

function sha16(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

function resolveVsCodeGlobalStorage(homeDir = os.homedir()) {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Code', 'User', 'globalStorage');
  }
  if (process.platform === 'darwin') return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'globalStorage');
  return path.join(homeDir, '.config', 'Code', 'User', 'globalStorage');
}

function getClientDefs(homeDir = os.homedir()) {
  const vs = resolveVsCodeGlobalStorage(homeDir);
  return [
    { id: 'antigravity', name: 'Antigravity', kind: 'antigravity-plugin', dirPath: path.join(homeDir, '.gemini', 'config', 'plugins', 'dsh-commander'), configPath: path.join(homeDir, '.gemini', 'config', 'plugins', 'dsh-commander', 'mcp_config.json'), serverKey: 'commander', writable: false },
    { id: 'claude-code', name: 'Claude Code', kind: 'json-mcpServers', dirPath: path.join(homeDir, '.claude'), configPath: path.join(homeDir, '.claude.json'), serverKey: 'dsh-commander', writable: true },
    { id: 'cursor', name: 'Cursor', kind: 'json-mcpServers', dirPath: path.join(homeDir, '.cursor'), configPath: path.join(homeDir, '.cursor', 'mcp.json'), serverKey: 'dsh-commander', writable: true },
    { id: 'windsurf', name: 'Windsurf', kind: 'json-mcpServers', dirPath: path.join(homeDir, '.codeium', 'windsurf'), configPath: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'), serverKey: 'dsh-commander', writable: true },
    { id: 'codex', name: 'Codex', kind: 'toml-codex', dirPath: path.join(homeDir, '.codex'), configPath: path.join(homeDir, '.codex', 'config.toml'), serverKey: 'dsh-commander', writable: true },
    { id: 'vscode-cline', name: 'VS Code Cline', kind: 'json-mcpServers', dirPath: path.join(vs, 'saoudrizwan.claude-dev'), configPath: path.join(vs, 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'), serverKey: 'dsh-commander', writable: true },
    { id: 'vscode-roo', name: 'VS Code Roo Code', kind: 'json-mcpServers', dirPath: path.join(vs, 'rooveterinaryinc.roo-cline'), configPath: path.join(vs, 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json'), serverKey: 'dsh-commander', writable: true },
    { id: 'opencode', name: 'OpenCode', kind: 'json-opencode', dirPath: path.join(homeDir, '.config', 'opencode'), configPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'), serverKey: 'dsh-commander', writable: true },
  ];
}

function extractCodexScript(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const hRe = /^\s*\[mcp_servers\.["']?dsh-commander["']?\]\s*(?:#.*)?$/i;
  const tRe = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;
  const start = lines.findIndex((l) => hRe.test(l));
  if (start < 0) return { configured: false, scriptPath: '' };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (tRe.test(lines[i])) { end = i; break; }
  }
  const m = lines.slice(start + 1, end).join('\n').match(/^\s*args\s*=\s*\[([\s\S]*?)\]/m);
  const first = m ? m[1].match(/["']([^"']+)["']/) : null;
  return { configured: true, scriptPath: first ? first[1] : '' };
}

function inspectClients(mcpServerPath) {
  const expectedHash = sha16(mcpServerPath);
  return getClientDefs().map((def) => {
    const dirExists = fs.existsSync(def.dirPath);
    const configExists = fs.existsSync(def.configPath);
    let configured = false;
    let scriptPath = '';
    if (configExists) {
      try {
        const raw = fs.readFileSync(def.configPath, 'utf8');
        if (def.kind === 'toml-codex') {
          const r = extractCodexScript(raw);
          configured = r.configured;
          scriptPath = r.scriptPath;
        } else {
          const parsed = JSON.parse(raw);
          if (def.kind === 'antigravity-plugin') {
            const entry = parsed?.mcpServers?.commander;
            if (entry) {
              configured = true;
              scriptPath = String(entry.args?.[0] || '').replace(/\$\{PLUGIN_ROOT\}/g, path.dirname(def.configPath));
            }
          } else if (def.kind === 'json-opencode') {
            const entry = parsed?.mcp?.[def.serverKey] || parsed?.mcpServers?.[def.serverKey];
            if (entry) {
              configured = true;
              const arr = Array.isArray(entry.command) ? entry.command : (Array.isArray(entry.args) ? entry.args : []);
              scriptPath = arr.find((p) => typeof p === 'string' && /\.m?js$/i.test(p)) || '';
            }
          } else {
            const entry = parsed?.mcpServers?.[def.serverKey];
            if (entry) {
              configured = true;
              scriptPath = String(entry.args?.[0] || '');
            }
          }
        }
      } catch { /* ignore */ }
    }
    const configuredScriptExists = Boolean(scriptPath && fs.existsSync(scriptPath));
    const hashMatches = Boolean(expectedHash && configuredScriptExists && sha16(scriptPath) === expectedHash);
    const statusWarning = configured && !configuredScriptExists
      ? `脚本不存在: ${scriptPath}`
      : (configured && expectedHash && configuredScriptExists && !hashMatches ? '与权威 MCP 版本不一致' : '');
    return {
      id: def.id,
      name: def.name,
      configPath: def.configPath,
      detected: dirExists || configExists,
      configured,
      configuredScriptExists,
      hashMatches,
      statusWarning,
      writable: def.writable,
    };
  });
}

function upsertCodexToml(existingText, normalizedServer) {
  const commandLine = 'command = "node"';
  const argsLine = `args = ["${normalizedServer}"]`;
  const lines = existingText ? existingText.split(/\r?\n/) : [];
  const hRe = /^\s*\[mcp_servers\.["']?dsh-commander["']?\]\s*(?:#.*)?$/i;
  const tRe = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;
  const start = lines.findIndex((l) => hRe.test(l));
  let out = '';
  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
      if (tRe.test(lines[i])) { end = i; break; }
    }
    const nextBody = [];
    let hasCmd = false; let hasArgs = false;
    for (let i = start + 1; i < end; i += 1) {
      if (/^\s*command\s*=/i.test(lines[i])) { if (!hasCmd) { nextBody.push(commandLine); hasCmd = true; } continue; }
      if (/^\s*args\s*=/i.test(lines[i])) { if (!hasArgs) { nextBody.push(argsLine); hasArgs = true; } continue; }
      nextBody.push(lines[i]);
    }
    if (!hasCmd) nextBody.unshift(commandLine);
    if (!hasArgs) nextBody.splice(1, 0, argsLine);
    out = [...lines.slice(0, start), lines[start], ...nextBody, ...lines.slice(end)].join('\n').trimEnd() + '\n';
  } else {
    const trimmed = existingText.trimEnd();
    out = `${trimmed}${trimmed ? '\n\n' : ''}[mcp_servers.dsh-commander]\n${commandLine}\n${argsLine}\n`;
  }
  const envRe = /^\s*\[mcp_servers\.["']?dsh-commander["']?\.env\]\s*(?:#.*)?$/im;
  if (envRe.test(out)) {
    if (!/DSH_COMMANDER_CALLER\s*=/i.test(out)) out = out.replace(envRe, (m) => `${m}\nDSH_COMMANDER_CALLER = "codex"`);
  } else {
    out = `${out.trimEnd()}\n\n[mcp_servers.dsh-commander.env]\nDSH_COMMANDER_CALLER = "codex"\n`;
  }
  return out;
}

function installClient(clientId, mcpServerPath) {
  if (!mcpServerPath || !fs.existsSync(mcpServerPath)) {
    throw new Error(`MCP 服务入口不存在 (${mcpServerPath})，已拒绝写入配置。`);
  }
  const def = getClientDefs().find((c) => c.id === clientId);
  if (!def || !def.writable) throw new Error(`不支持写入客户端: ${clientId}`);
  fs.mkdirSync(path.dirname(def.configPath), { recursive: true });
  let backupPath = '';
  if (fs.existsSync(def.configPath)) {
    backupPath = `${def.configPath}.dsh-commander.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
    fs.copyFileSync(def.configPath, backupPath);
  }
  const normalized = mcpServerPath.replace(/\\/g, '/');
  let content = '';
  if (def.kind === 'toml-codex') {
    content = upsertCodexToml(fs.existsSync(def.configPath) ? fs.readFileSync(def.configPath, 'utf8') : '', normalized);
  } else {
    const data = fs.existsSync(def.configPath) && fs.readFileSync(def.configPath, 'utf8').trim()
      ? JSON.parse(fs.readFileSync(def.configPath, 'utf8'))
      : {};
    if (def.kind === 'json-opencode') {
      data.mcp = data.mcp && typeof data.mcp === 'object' ? data.mcp : {};
      data.mcp[def.serverKey] = { type: 'local', command: ['node', normalized], enabled: true, environment: { ...(data.mcp[def.serverKey]?.environment || {}), DSH_COMMANDER_CALLER: def.id } };
    } else {
      data.mcpServers = data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {};
      data.mcpServers[def.serverKey] = { command: 'node', args: [normalized], env: { ...(data.mcpServers[def.serverKey]?.env || {}), DSH_COMMANDER_CALLER: def.id } };
    }
    content = JSON.stringify(data, null, 2) + '\n';
  }
  const tmp = `${def.configPath}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, def.configPath);
  return { ok: true, clientId: def.id, name: def.name, configPath: def.configPath, backupPath };
}

function probeMcpStdio(scriptPath, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      resolve({ ok: false, error: `MCP 脚本缺失: ${scriptPath}` });
      return;
    }
    let settled = false;
    let out = '';
    let child;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      try { child?.kill(); } catch { /* ignore */ }
      resolve(v);
    };
    const t = setTimeout(() => finish({ ok: false, error: 'MCP stdio 探测超时' }), timeoutMs);
    t.unref?.();
    try {
      child = execFile(process.execPath, [scriptPath], { windowsHide: true }, () => {});
      child.stdout?.on('data', (chunk) => {
        out += chunk.toString('utf8');
        let ver = ''; let count = 0; let ok1 = false; let ok2 = false;
        for (const line of out.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            if (msg?.id === 1 && msg?.result?.serverInfo) { ok1 = true; ver = msg.result.serverInfo.version || ''; }
            if (msg?.id === 2 && Array.isArray(msg?.result?.tools)) { ok2 = true; count = msg.result.tools.length; }
          } catch { /* ignore */ }
        }
        if (ok1 && ok2) finish({ ok: true, serverVersion: ver, toolCount: count });
      });
      child.on('error', (err) => finish({ ok: false, error: String(err) }));
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'dsh-sidecar', version: '1.0' } } }) + '\n');
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    } catch (err) {
      finish({ ok: false, error: String(err) });
    }
  });
}

function loadBridge() {
  const f = resolveBridgeFile();
  if (!fs.existsSync(f)) return null;
  try {
    const info = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (info?.url && info?.token) return info;
  } catch { /* ignore */ }
  return null;
}

async function callBridge(method, endpoint, body = undefined) {
  const bridge = loadBridge();
  if (!bridge) throw new Error('DSH Desktop 当前离线（未找到 bridge.json）');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch(`${bridge.url}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        'x-dsh-caller': 'antigravity-panel',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

const app = new SidecarApp();

app.page('/', () => {
  const html = fs.readFileSync(DASHBOARD_HTML, 'utf8');
  return html.replace('<head>', '<head>\n  <script src="/preload.js"></script>', 1);
});

app.api('/api/snapshot', async () => {
  const mcpPath = resolveMcpServerPath();
  const bridge = loadBridge();
  const clients = inspectClients(mcpPath);
  const runtime = {
    mcpServerPath: mcpPath,
    mcpHash: sha16(mcpPath),
  };
  if (!bridge) {
    return {
      mode: 'antigravity-sidecar',
      bridgeOnline: false,
      bridgeUrl: '',
      health: null,
      tasks: [],
      clients,
      runtime,
      staleCallers: [],
    };
  }
  try {
    const health = await callBridge('GET', '/v1/health?includeTasks=1');
    return {
      mode: 'antigravity-sidecar',
      bridgeOnline: true,
      bridgeUrl: bridge.url,
      health,
      tasks: Array.isArray(health.tasks) ? health.tasks : [],
      clients,
      runtime: {
        mcpServerPath: mcpPath,
        mcpHash: sha16(mcpPath),
        expectedMcpHash: health.expectedMcpHash || '',
      },
      staleCallers: health.staleCallers || [],
    };
  } catch {
    return {
      mode: 'antigravity-sidecar',
      bridgeOnline: false,
      bridgeUrl: bridge.url,
      health: null,
      tasks: [],
      clients,
      runtime,
      staleCallers: [],
    };
  }
}, 'GET');

app.api('/api/action', async (data) => {
  const action = String(data?.action || '');
  const payload = data?.payload && typeof data.payload === 'object' ? data.payload : {};
  try {
    if (action === 'probe') {
      const stdioProbe = await probeMcpStdio(resolveMcpServerPath());
      return { ok: true, stdioProbe };
    }
    if (action === 'install-client') {
      return installClient(String(payload.clientId || ''), resolveMcpServerPath());
    }
    if (action === 'approve' || action === 'deny') {
      return await callBridge('POST', `/v1/session/${encodeURIComponent(payload.sessionId)}/respond`, {
        decision: action,
        requestId: payload.requestId || '',
      });
    }
    if (action === 'cancel') {
      return await callBridge('POST', `/v1/session/${encodeURIComponent(payload.sessionId)}/cancel`, {});
    }
    if (action === 'handoff') {
      return await callBridge('POST', `/v1/session/${encodeURIComponent(payload.sessionId)}/handoff`, {
        toClient: payload.toClient,
        expectedOwner: payload.expectedOwner || '',
        fromClient: 'antigravity',
      });
    }
    return new Response(JSON.stringify({ ok: false, error: `未知操作: ${action}` }), { status: 400, contentType: 'application/json' });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err?.message || String(err) }), { status: 400, contentType: 'application/json' });
  }
}, 'POST');

app.run();

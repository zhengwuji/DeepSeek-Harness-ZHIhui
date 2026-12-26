import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveMcpServerPath } from './store.js';

function computeFileSha256(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

function resolveVsCodeGlobalStorage(homeDir = os.homedir()) {
  if (process.platform === 'win32') {
    const isDefaultHome = path.resolve(homeDir) === path.resolve(os.homedir());
    const appData = (isDefaultHome && process.env.APPDATA)
      ? process.env.APPDATA
      : path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Code', 'User', 'globalStorage');
  }
  if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'globalStorage');
  }
  return path.join(homeDir, '.config', 'Code', 'User', 'globalStorage');
}

function getClientDefs(homeDir = os.homedir()) {
  const vscodeGlobalStorage = resolveVsCodeGlobalStorage(homeDir);
  return [
    {
      id: 'antigravity',
      name: 'Antigravity',
      kind: 'antigravity-plugin',
      dirPath: path.join(homeDir, '.gemini', 'config', 'plugins', 'dsh-commander'),
      configPath: path.join(homeDir, '.gemini', 'config', 'plugins', 'dsh-commander', 'mcp_config.json'),
      serverKey: 'commander',
      writable: false, // managed by install-all.mjs
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      kind: 'json-mcpServers',
      dirPath: path.join(homeDir, '.claude'),
      configPath: path.join(homeDir, '.claude.json'),
      serverKey: 'dsh-commander',
      writable: true,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      kind: 'json-mcpServers',
      dirPath: path.join(homeDir, '.cursor'),
      configPath: path.join(homeDir, '.cursor', 'mcp.json'),
      serverKey: 'dsh-commander',
      writable: true,
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      kind: 'json-mcpServers',
      dirPath: path.join(homeDir, '.codeium', 'windsurf'),
      configPath: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
      serverKey: 'dsh-commander',
      writable: true,
    },
    {
      id: 'codex',
      name: 'Codex',
      kind: 'toml-codex',
      dirPath: path.join(homeDir, '.codex'),
      configPath: path.join(homeDir, '.codex', 'config.toml'),
      serverKey: 'dsh-commander',
      writable: true,
    },
    {
      id: 'vscode-cline',
      name: 'VS Code Cline',
      kind: 'json-mcpServers',
      dirPath: path.join(vscodeGlobalStorage, 'saoudrizwan.claude-dev'),
      configPath: path.join(vscodeGlobalStorage, 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
      serverKey: 'dsh-commander',
      writable: true,
    },
    {
      id: 'vscode-roo',
      name: 'VS Code Roo Code',
      kind: 'json-mcpServers',
      dirPath: path.join(vscodeGlobalStorage, 'rooveterinaryinc.roo-cline'),
      configPath: path.join(vscodeGlobalStorage, 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json'),
      serverKey: 'dsh-commander',
      writable: true,
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      kind: 'json-opencode',
      dirPath: path.join(homeDir, '.config', 'opencode'),
      configPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
      serverKey: 'dsh-commander',
      writable: true,
    },
  ];
}

function extractCodexConfiguredArgs(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const headerRe = /^\s*\[mcp_servers\.["']?dsh-commander["']?\]\s*(?:#.*)?$/i;
  const anyTableRe = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;
  let startIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headerRe.test(lines[i])) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0) return { found: false, scriptPath: '' };
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (anyTableRe.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  const block = lines.slice(startIdx + 1, endIdx).join('\n');
  const argsMatch = block.match(/^\s*args\s*=\s*\[([\s\S]*?)\]/m);
  if (!argsMatch) return { found: true, scriptPath: '' };
  const firstStr = argsMatch[1].match(/["']([^"']+)["']/);
  return { found: true, scriptPath: firstStr ? firstStr[1] : '' };
}

function inspectConfiguredEntry(def) {
  if (!fs.existsSync(def.configPath)) {
    return { configured: false, scriptPath: '', scriptExists: false };
  }
  try {
    const raw = fs.readFileSync(def.configPath, 'utf8');
    if (def.kind === 'toml-codex') {
      const { found, scriptPath } = extractCodexConfiguredArgs(raw);
      return {
        configured: found,
        scriptPath,
        scriptExists: Boolean(scriptPath && fs.existsSync(scriptPath)),
      };
    }
    const parsed = JSON.parse(raw);
    let entry = null;
    if (def.kind === 'antigravity-plugin') {
      entry = parsed?.mcpServers?.commander || null;
      if (entry) {
        const pluginRoot = path.dirname(def.configPath);
        const arg0 = Array.isArray(entry.args) ? String(entry.args[0] || '') : '';
        const resolved = arg0.replace(/\$\{PLUGIN_ROOT\}/g, pluginRoot);
        return {
          configured: true,
          scriptPath: resolved,
          scriptExists: Boolean(resolved && fs.existsSync(resolved)),
        };
      }
      return { configured: false, scriptPath: '', scriptExists: false };
    }
    if (def.kind === 'json-opencode') {
      entry = parsed?.mcp?.[def.serverKey] || parsed?.mcpServers?.[def.serverKey] || null;
      if (!entry) return { configured: false, scriptPath: '', scriptExists: false };
      const cmdArr = Array.isArray(entry.command) ? entry.command : (Array.isArray(entry.args) ? entry.args : []);
      const scriptPath = cmdArr.find((p) => typeof p === 'string' && /\.m?js$/i.test(p)) || '';
      return {
        configured: true,
        scriptPath,
        scriptExists: Boolean(scriptPath && fs.existsSync(scriptPath)),
      };
    }
    entry = parsed?.mcpServers?.[def.serverKey] || null;
    if (!entry) return { configured: false, scriptPath: '', scriptExists: false };
    const scriptPath = Array.isArray(entry.args) ? String(entry.args[0] || '') : '';
    return {
      configured: true,
      scriptPath,
      scriptExists: Boolean(scriptPath && fs.existsSync(scriptPath)),
    };
  } catch {
    return { configured: false, scriptPath: '', scriptExists: false };
  }
}

export function verifyMcpStdio(scriptPath, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      resolve({ ok: false, error: `MCP script missing: ${scriptPath || '(empty)'}`, toolCount: 0, serverVersion: '' });
      return;
    }
    let child;
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child?.kill(); } catch { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: `MCP stdio probe timeout (${timeoutMs}ms)`, toolCount: 0, serverVersion: '', stderr: stderr.slice(0, 300) });
    }, timeoutMs);
    timer.unref?.();

    try {
      child = execFile(process.execPath, [scriptPath], { windowsHide: true }, () => {});
      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (stdout.includes('"tools"')) {
          const lines = stdout.split(/\r?\n/).filter(Boolean);
          let serverVersion = '';
          let toolCount = 0;
          let initOk = false;
          let toolsOk = false;
          for (const line of lines) {
            try {
              const msg = JSON.parse(line);
              if (msg?.id === 1 && msg?.result?.serverInfo) {
                initOk = true;
                serverVersion = String(msg.result.serverInfo.version || '');
              }
              if (msg?.id === 2 && Array.isArray(msg?.result?.tools)) {
                toolsOk = true;
                toolCount = msg.result.tools.length;
              }
            } catch { /* ignore partial frame */ }
          }
          if (initOk && toolsOk) {
            finish({ ok: true, serverVersion, toolCount });
          }
        }
      });
      child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      child.on('error', (err) => finish({ ok: false, error: String(err), toolCount: 0, serverVersion: '' }));
      const initReq = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'dsh-doctor', version: '1.0.0' } } });
      const toolsReq = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
      child.stdin?.write(`${initReq}\n${toolsReq}\n`);
    } catch (err) {
      finish({ ok: false, error: String(err), toolCount: 0, serverVersion: '' });
    }
  });
}

export function detectExternalClients(homeDir = os.homedir(), mcpServerPath = resolveMcpServerPath()) {
  const serverExists = Boolean(mcpServerPath && fs.existsSync(mcpServerPath));
  const expectedHash = serverExists ? computeFileSha256(mcpServerPath) : '';
  return getClientDefs(homeDir).map((def) => {
    const dirExists = fs.existsSync(def.dirPath);
    const configExists = fs.existsSync(def.configPath);
    const info = inspectConfiguredEntry(def);
    const configuredHash = info.scriptExists ? computeFileSha256(info.scriptPath) : '';
    const hashMatches = Boolean(expectedHash && configuredHash && expectedHash === configuredHash);
    const statusWarning = info.configured && !info.scriptExists
      ? `配置的 MCP 脚本不存在：${info.scriptPath || '(空)'}`
      : (info.configured && expectedHash && configuredHash && !hashMatches
        ? '配置的 MCP 脚本与当前权威版本不一致，建议重新写入或重启客户端'
        : '');
    return {
      id: def.id,
      name: def.name,
      configPath: def.configPath,
      detected: dirExists || configExists,
      configExists,
      configured: info.configured,
      configuredScriptPath: info.scriptPath,
      configuredScriptExists: info.scriptExists,
      configuredHash,
      expectedHash,
      hashMatches,
      statusWarning,
      stages: {
        configured: info.configured,
        serverExists: info.configured ? info.scriptExists : serverExists,
        hashMatches,
        clientVerified: false,
      },
      writable: def.writable,
      mcpServerPath,
      serverExists,
    };
  });
}

function backupIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${filePath}.dsh-commander.${stamp}.bak`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function atomicWriteText(filePath, content) {
  const uniq = `${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}`;
  const tmp = `${filePath}.${uniq}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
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

/**
 * Safely update or append `[mcp_servers.dsh-commander]` section in a TOML file,
 * preserving user custom keys (e.g. `enabled`, `startup_timeout_sec`, `tool_timeout_sec`),
 * comments, sub-tables (`[mcp_servers.dsh-commander.env]`), and unrelated sections.
 */
export function upsertCodexTomlSection(existingText, normalizedServer) {
  const commandLine = 'command = "node"';
  const argsLine = `args = ["${normalizedServer}"]`;
  const lines = existingText ? existingText.split(/\r?\n/) : [];
  const headerRe = /^\s*\[mcp_servers\.["']?dsh-commander["']?\]\s*(?:#.*)?$/i;
  const anyTableRe = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;

  let startIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headerRe.test(lines[i])) {
      startIdx = i;
      break;
    }
  }

  if (startIdx >= 0) {
    let endIdx = lines.length;
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (anyTableRe.test(lines[i])) {
        endIdx = i;
        break;
      }
    }

    const bodyLines = lines.slice(startIdx + 1, endIdx);
    const nextBody = [];
    let hasCommand = false;
    let hasArgs = false;
    let commandIdx = -1;

    for (let i = 0; i < bodyLines.length; i += 1) {
      const line = bodyLines[i];
      if (/^\s*command\s*=/i.test(line)) {
        if (!hasCommand) {
          commandIdx = nextBody.length;
          nextBody.push(commandLine);
          hasCommand = true;
        }
        continue;
      }
      if (/^\s*args\s*=/i.test(line)) {
        // Skip multi-line TOML array continuation lines if present
        const afterEq = line.slice(line.indexOf('=') + 1);
        if (afterEq.includes('[') && !afterEq.includes(']')) {
          while (i + 1 < bodyLines.length && !bodyLines[i + 1].includes(']')) {
            i += 1;
          }
          if (i + 1 < bodyLines.length && bodyLines[i + 1].includes(']')) {
            i += 1;
          }
        }
        if (!hasArgs) {
          nextBody.push(argsLine);
          hasArgs = true;
        }
        continue;
      }
      nextBody.push(line);
    }

    if (!hasCommand) {
      nextBody.unshift(commandLine);
      commandIdx = 0;
    }
    if (!hasArgs) {
      const insertAt = commandIdx >= 0 ? commandIdx + 1 : 0;
      nextBody.splice(insertAt, 0, argsLine);
    }

    // Ensure clean single blank line before next table header if non-empty
    if (endIdx < lines.length) {
      while (nextBody.length > 0 && nextBody[nextBody.length - 1].trim() === '') {
        nextBody.pop();
      }
      nextBody.push('');
    }

    const updated = [
      ...lines.slice(0, startIdx),
      lines[startIdx],
      ...nextBody,
      ...lines.slice(endIdx),
    ];
    return `${updated.join('\n').trimEnd()}\n`;
  }

  const trimmed = existingText.trimEnd();
  const sep = trimmed.length > 0 ? '\n\n' : '';
  return `${trimmed}${sep}[mcp_servers.dsh-commander]\n${commandLine}\n${argsLine}\n`;
}

export function installExternalClientMcp(clientId, homeDir = os.homedir(), mcpServerPath = resolveMcpServerPath(), options = {}) {
  const def = getClientDefs(homeDir).find((c) => c.id === clientId);
  if (!def) {
    throw Object.assign(new Error(`Unknown AI client: "${clientId}"`), { statusCode: 400 });
  }
  if (!def.writable) {
    throw Object.assign(new Error(`${def.name} 由插件目录自动管理，无需重复写入。`), { statusCode: 400 });
  }

  const serverExists = Boolean(mcpServerPath && fs.existsSync(mcpServerPath));
  const allowMissing = Boolean(options?.allowMissing);
  if (!serverExists && !allowMissing) {
    throw Object.assign(
      new Error(`MCP 服务入口不存在 (${mcpServerPath || '(空)'})，已拒绝写入配置。请先启动最新版 DSH Desktop 或运行 node scripts/install-all.mjs。`),
      { statusCode: 400, code: 'MCP_SERVER_MISSING' },
    );
  }
  const normalizedServer = mcpServerPath.replace(/\\/g, '/');
  fs.mkdirSync(path.dirname(def.configPath), { recursive: true });
  const backupPath = backupIfExists(def.configPath);

  if (def.kind === 'json-mcpServers') {
    let data = {};
    if (fs.existsSync(def.configPath)) {
      const raw = fs.readFileSync(def.configPath, 'utf8').trim();
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (err) {
          throw Object.assign(new Error(`现有配置文件不是合法 JSON (${def.configPath})：${String(err)}`), { statusCode: 400 });
        }
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
    if (!data.mcpServers || typeof data.mcpServers !== 'object') data.mcpServers = {};
    const prevEnv = data.mcpServers[def.serverKey]?.env && typeof data.mcpServers[def.serverKey].env === 'object'
      ? data.mcpServers[def.serverKey].env
      : {};
    data.mcpServers[def.serverKey] = {
      command: 'node',
      args: [normalizedServer],
      env: { ...prevEnv, DSH_COMMANDER_CALLER: def.id },
    };
    atomicWriteText(def.configPath, JSON.stringify(data, null, 2) + '\n');
    return {
      ok: true,
      clientId: def.id,
      name: def.name,
      configPath: def.configPath,
      backupPath,
      configured: true,
      serverExists,
      mcpServerPath: normalizedServer,
      warning: serverExists ? '' : `注意：${mcpServerPath} 当前不存在`,
    };
  }

  if (def.kind === 'json-opencode') {
    let data = {};
    if (fs.existsSync(def.configPath)) {
      const raw = fs.readFileSync(def.configPath, 'utf8').trim();
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (err) {
          throw Object.assign(new Error(`现有配置文件不是合法 JSON (${def.configPath})：${String(err)}`), { statusCode: 400 });
        }
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
    if (!data.mcp || typeof data.mcp !== 'object' || Array.isArray(data.mcp)) data.mcp = {};
    const prevEnv = data.mcp[def.serverKey]?.environment && typeof data.mcp[def.serverKey].environment === 'object'
      ? data.mcp[def.serverKey].environment
      : {};
    data.mcp[def.serverKey] = {
      type: 'local',
      command: ['node', normalizedServer],
      enabled: true,
      environment: { ...prevEnv, DSH_COMMANDER_CALLER: def.id },
    };
    atomicWriteText(def.configPath, JSON.stringify(data, null, 2) + '\n');
    return {
      ok: true,
      clientId: def.id,
      name: def.name,
      configPath: def.configPath,
      backupPath,
      configured: true,
      serverExists,
      mcpServerPath: normalizedServer,
      warning: serverExists ? '' : `注意：${mcpServerPath} 当前不存在`,
    };
  }

  if (def.kind === 'toml-codex') {
    const existing = fs.existsSync(def.configPath) ? fs.readFileSync(def.configPath, 'utf8') : '';
    let updated = upsertCodexTomlSection(existing, normalizedServer);
    // Ensure [mcp_servers.dsh-commander.env] sets DSH_COMMANDER_CALLER without clobbering user keys
    const envHeaderRe = /^\s*\[mcp_servers\.["']?dsh-commander["']?\.env\]\s*(?:#.*)?$/im;
    if (envHeaderRe.test(updated)) {
      if (!/DSH_COMMANDER_CALLER\s*=/i.test(updated)) {
        updated = updated.replace(envHeaderRe, (m) => `${m}\nDSH_COMMANDER_CALLER = "codex"`);
      }
    } else {
      updated = `${updated.trimEnd()}\n\n[mcp_servers.dsh-commander.env]\nDSH_COMMANDER_CALLER = "codex"\n`;
    }
    atomicWriteText(def.configPath, updated);
    return {
      ok: true,
      clientId: def.id,
      name: def.name,
      configPath: def.configPath,
      backupPath,
      configured: true,
      serverExists,
      mcpServerPath: normalizedServer,
      warning: serverExists ? '' : `注意：${mcpServerPath} 当前不存在`,
    };
  }

  throw Object.assign(new Error(`Unsupported client kind: ${def.kind}`), { statusCode: 500 });
}

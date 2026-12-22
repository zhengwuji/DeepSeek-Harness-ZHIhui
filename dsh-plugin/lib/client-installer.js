import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveMcpServerPath } from './store.js';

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

function checkConfigured(def) {
  if (!fs.existsSync(def.configPath)) return false;
  try {
    const raw = fs.readFileSync(def.configPath, 'utf8');
    if (def.kind === 'toml-codex') {
      return /^\s*\[mcp_servers\.["']?dsh-commander["']?\]\s*(?:#.*)?$/im.test(raw);
    }
    const parsed = JSON.parse(raw);
    if (def.kind === 'antigravity-plugin') {
      return Boolean(parsed?.mcpServers?.commander);
    }
    if (def.kind === 'json-opencode') {
      return Boolean(parsed?.mcp?.[def.serverKey] || parsed?.mcpServers?.[def.serverKey]);
    }
    return Boolean(parsed?.mcpServers?.[def.serverKey]);
  } catch {
    return false;
  }
}

export function detectExternalClients(homeDir = os.homedir(), mcpServerPath = resolveMcpServerPath()) {
  const serverExists = Boolean(mcpServerPath && fs.existsSync(mcpServerPath));
  return getClientDefs(homeDir).map((def) => {
    const dirExists = fs.existsSync(def.dirPath);
    const configExists = fs.existsSync(def.configPath);
    const configured = checkConfigured(def);
    return {
      id: def.id,
      name: def.name,
      configPath: def.configPath,
      detected: dirExists || configExists,
      configExists,
      configured,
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

export function installExternalClientMcp(clientId, homeDir = os.homedir(), mcpServerPath = resolveMcpServerPath()) {
  const def = getClientDefs(homeDir).find((c) => c.id === clientId);
  if (!def) {
    throw Object.assign(new Error(`Unknown AI client: "${clientId}"`), { statusCode: 400 });
  }
  if (!def.writable) {
    throw Object.assign(new Error(`${def.name} 由插件目录自动管理，无需重复写入。`), { statusCode: 400 });
  }

  const serverExists = Boolean(mcpServerPath && fs.existsSync(mcpServerPath));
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
    data.mcpServers[def.serverKey] = {
      command: 'node',
      args: [normalizedServer],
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
      warning: serverExists ? '' : `注意：${mcpServerPath} 当前不存在，请先运行 node scripts/install-all.mjs --antigravity-only`,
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
    data.mcp[def.serverKey] = {
      type: 'local',
      command: ['node', normalizedServer],
      enabled: true,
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
      warning: serverExists ? '' : `注意：${mcpServerPath} 当前不存在，请先运行 node scripts/install-all.mjs --antigravity-only`,
    };
  }

  if (def.kind === 'toml-codex') {
    const existing = fs.existsSync(def.configPath) ? fs.readFileSync(def.configPath, 'utf8') : '';
    const updated = upsertCodexTomlSection(existing, normalizedServer);
    atomicWriteText(def.configPath, updated);
    return {
      ok: true,
      clientId: def.id,
      name: def.name,
      configPath: def.configPath,
      backupPath,
      configured: true,
      serverExists,
      warning: serverExists ? '' : `注意：${mcpServerPath} 当前不存在，请先运行 node scripts/install-all.mjs --antigravity-only`,
    };
  }

  throw Object.assign(new Error(`Unsupported client kind: ${def.kind}`), { statusCode: 500 });
}

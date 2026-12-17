import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveMcpServerPath } from './store.js';

function getClientDefs(homeDir = os.homedir()) {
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
  ];
}

function checkConfigured(def) {
  if (!fs.existsSync(def.configPath)) return false;
  try {
    const raw = fs.readFileSync(def.configPath, 'utf8');
    if (def.kind === 'toml-codex') {
      return /\[mcp_servers\.["']?dsh-commander["']?\]/i.test(raw);
    }
    const parsed = JSON.parse(raw);
    if (def.kind === 'antigravity-plugin') {
      return Boolean(parsed?.mcpServers?.commander);
    }
    return Boolean(parsed?.mcpServers?.[def.serverKey]);
  } catch {
    return false;
  }
}

export function detectExternalClients(homeDir = os.homedir(), mcpServerPath = resolveMcpServerPath()) {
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

export function installExternalClientMcp(clientId, homeDir = os.homedir(), mcpServerPath = resolveMcpServerPath()) {
  const def = getClientDefs(homeDir).find((c) => c.id === clientId);
  if (!def) {
    throw Object.assign(new Error(`Unknown AI client: "${clientId}"`), { statusCode: 400 });
  }
  if (!def.writable) {
    throw Object.assign(new Error(`${def.name} 由插件目录自动管理，无需重复写入。`), { statusCode: 400 });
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
    data.mcpServers[def.serverKey] = {
      command: 'node',
      args: [normalizedServer],
    };
    const tmp = `${def.configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, def.configPath);
    return {
      ok: true,
      clientId: def.id,
      name: def.name,
      configPath: def.configPath,
      backupPath,
      configured: true,
    };
  }

  if (def.kind === 'toml-codex') {
    let existing = fs.existsSync(def.configPath) ? fs.readFileSync(def.configPath, 'utf8') : '';
    const block = [
      '[mcp_servers.dsh-commander]',
      'command = "node"',
      `args = ["${normalizedServer}"]`,
    ].join('\n');

    const sectionRe = /\[mcp_servers\.["']?dsh-commander["']?\][\s\S]*?(?=\r?\n\[|$)/i;
    if (sectionRe.test(existing)) {
      existing = existing.replace(sectionRe, block);
    } else {
      const sep = existing.trim().length > 0 ? '\n\n' : '';
      existing = `${existing.trimEnd()}${sep}${block}\n`;
    }
    const tmp = `${def.configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, existing, 'utf8');
    fs.renameSync(tmp, def.configPath);
    return {
      ok: true,
      clientId: def.id,
      name: def.name,
      configPath: def.configPath,
      backupPath,
      configured: true,
    };
  }

  throw Object.assign(new Error(`Unsupported client kind: ${def.kind}`), { statusCode: 500 });
}

#!/usr/bin/env node
/**
 * Optional read-only Secure MCP Tunnel launcher for ChatGPT (default OFF).
 *
 * Uses OpenAI's official `tunnel-client` in stdio mode (`--mcp-command`)
 * pointing strictly to `mcp-readonly.mjs` (NEVER the full-privilege server).
 * Enforces single-instance lock per `tunnel_id` as required by `tunnel-client`.
 *
 * Usage:
 *   node scripts/tunnel-readonly.mjs --dry-run
 *   CONTROL_PLANE_API_KEY=... CONTROL_PLANE_TUNNEL_ID=... node scripts/tunnel-readonly.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveStateDir() {
  if (process.env.DSH_COMMANDER_STATE_DIR) return path.resolve(process.env.DSH_COMMANDER_STATE_DIR);
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'dsh-desktop', 'harness', 'dsh-commander');
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function findTunnelClient() {
  const bin = process.platform === 'win32' ? 'tunnel-client.exe' : 'tunnel-client';
  const check = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8', windowsHide: true });
  if (check.status === 0 && check.stdout.trim()) {
    return check.stdout.trim().split(/\r?\n/)[0];
  }
  return '';
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const stateDir = resolveStateDir();
  const readonlyBridgeFile = process.env.DSH_COMMANDER_READONLY_BRIDGE_FILE
    ? path.resolve(process.env.DSH_COMMANDER_READONLY_BRIDGE_FILE)
    : path.join(stateDir, 'readonly-bridge.json');
  const readonlyMcpPath = path.join(stateDir, 'runtime', 'mcp-readonly.mjs');
  const lockFile = path.join(stateDir, 'tunnel-readonly.lock');
  const tunnelId = String(process.env.CONTROL_PLANE_TUNNEL_ID || '').trim();
  const apiKeyPresent = Boolean(String(process.env.CONTROL_PLANE_API_KEY || '').trim());
  const tunnelBin = findTunnelClient();
  const mcpCommand = `"${process.execPath}" "${readonlyMcpPath}"`;

  const report = {
    mode: 'readonly-stdio-tunnel',
    dryRun,
    readonlyBridgeFile,
    readonlyBridgeExists: fs.existsSync(readonlyBridgeFile),
    readonlyMcpPath,
    readonlyMcpExists: fs.existsSync(readonlyMcpPath),
    tunnelClientBinary: tunnelBin || null,
    tunnelIdSet: Boolean(tunnelId),
    runtimeApiKeySet: apiKeyPresent,
    commandPreview: `tunnel-client run --mcp-command ${mcpCommand}`,
    notice: '仅开放脱敏只读查询工具（3 个），不含派单/审批/回滚；同一 tunnel_id 在 stdio 模式下严格限制单实例运行。',
  };

  if (dryRun) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (!report.readonlyBridgeExists) {
    console.error(`[ABORT] Readonly bridge file not found: ${readonlyBridgeFile}. Please enable readonly mode and allowed projects first.`);
    process.exit(1);
  }
  if (!report.readonlyMcpExists) {
    console.error(`[ABORT] Readonly MCP entrypoint not found: ${readonlyMcpPath}. Please start DSH Desktop with updated plugin first.`);
    process.exit(1);
  }
  if (!tunnelBin) {
    console.error('[ABORT] `tunnel-client` binary not found in PATH. Install official OpenAI tunnel-client first.');
    process.exit(1);
  }
  if (!tunnelId || !apiKeyPresent) {
    console.error('[ABORT] CONTROL_PLANE_TUNNEL_ID and CONTROL_PLANE_API_KEY (Tunnels Read+Use) are required.');
    process.exit(1);
  }

  // Enforce single-instance daemon lock per tunnel_id for stdio mode
  fs.mkdirSync(stateDir, { recursive: true });
  if (fs.existsSync(lockFile)) {
    try {
      const prev = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (isPidAlive(prev?.pid)) {
        console.error(`[ABORT] Another readonly tunnel instance is already running (pid=${prev.pid}, tunnelId=${prev.tunnelId || 'unknown'}).`);
        process.exit(2);
      }
    } catch { /* stale/corrupt lock */ }
  }
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, tunnelId, startedAt: new Date().toISOString() }, null, 2), 'utf8');

  const cleanupLock = () => {
    try {
      if (fs.existsSync(lockFile)) {
        const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (cur?.pid === process.pid) fs.unlinkSync(lockFile);
      }
    } catch { /* ignore */ }
  };
  process.on('exit', cleanupLock);
  process.on('SIGINT', () => { cleanupLock(); process.exit(130); });
  process.on('SIGTERM', () => { cleanupLock(); process.exit(143); });

  const child = spawn(tunnelBin, ['run', '--mcp-command', mcpCommand], {
    stdio: 'inherit',
    env: {
      ...process.env,
      DSH_COMMANDER_READONLY_BRIDGE_FILE: readonlyBridgeFile,
    },
  });
  child.on('exit', (code) => {
    cleanupLock();
    process.exit(code ?? 0);
  });
}

main();

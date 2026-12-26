#!/usr/bin/env node
/**
 * Open or print the universal local DSH Commander Web Console URL (`http://127.0.0.1:<port>/ui#token=...`).
 * Works for Codex, Claude Code, Windsurf, Cursor, or any CLI user without a sidebar UI plugin menu.
 *
 * Usage:
 *   node scripts/open-ui.mjs              # opens in default browser (Windows/macOS/Linux)
 *   node scripts/open-ui.mjs --print-only # prints URL only (no browser launched)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveBridgeFile() {
  if (process.env.DSH_COMMANDER_BRIDGE_FILE) return path.resolve(process.env.DSH_COMMANDER_BRIDGE_FILE);
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'dsh-desktop', 'harness', 'dsh-commander', 'bridge.json');
}

function main() {
  const printOnly = process.argv.includes('--print-only');
  const file = resolveBridgeFile();
  if (!fs.existsSync(file)) {
    console.error(`[ERROR] 未找到 DSH Commander 桥接文件 (${file})。请先启动 DSH Desktop 并确认插件已启用。`);
    process.exit(1);
  }
  const info = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!info?.url || !info?.token) {
    console.error(`[ERROR] 桥接文件不完整 (${file})。`);
    process.exit(1);
  }
  const url = `${info.url}/ui#token=${encodeURIComponent(info.token)}`;
  console.log(url);
  if (printOnly) return;

  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

main();

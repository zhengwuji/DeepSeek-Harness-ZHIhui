import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const dshPluginDir = path.join(repoRoot, 'dsh-plugin');
const agyPluginSrc = path.join(repoRoot, 'antigravity-plugin');
const agyPluginDst = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'dsh-commander');
const agyBackupRoot = path.join(os.homedir(), '.gemini', 'config', 'Backups');

const args = new Set(process.argv.slice(2));
const onlyAgy = args.has('--antigravity-only');
const onlyDsh = args.has('--dsh-only');
const force = args.has('--force');

function pruneStaleFiles(srcDir, dstDir) {
  if (!fs.existsSync(dstDir)) return;
  for (const ent of fs.readdirSync(dstDir, { withFileTypes: true })) {
    const srcItem = path.join(srcDir, ent.name);
    const dstItem = path.join(dstDir, ent.name);
    if (!fs.existsSync(srcItem)) {
      try {
        fs.rmSync(dstItem, { recursive: true, force: true });
      } catch (err) {
        console.warn(`[WARN] Could not remove stale path ${dstItem}: ${err?.code || String(err)}`);
      }
    } else if (ent.isDirectory()) {
      pruneStaleFiles(srcItem, dstItem);
    }
  }
}

if (!onlyDsh) {
  if (fs.existsSync(agyPluginDst)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(agyBackupRoot, `dsh-commander-agy-${stamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    fs.cpSync(agyPluginDst, backupDir, { recursive: true, force: true });
    console.log('[INFO] Backed up existing Antigravity plugin ->', backupDir);
  }
  fs.mkdirSync(agyPluginDst, { recursive: true });
  fs.cpSync(agyPluginSrc, agyPluginDst, { recursive: true, force: true });
  pruneStaleFiles(agyPluginSrc, agyPluginDst);
  console.log('[OK] Synced Antigravity plugin ->', agyPluginDst);
}

if (!onlyAgy) {
  console.log('[INFO] Installing DSH Desktop plugin...');
  const scriptArgs = [path.join(dshPluginDir, 'scripts', 'install-to-dsh.mjs')];
  if (force) scriptArgs.push('--force');
  execFileSync(process.execPath, scriptArgs, {
    stdio: 'inherit',
  });
}

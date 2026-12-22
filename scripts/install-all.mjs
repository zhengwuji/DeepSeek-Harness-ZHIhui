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
const rollback = args.has('--rollback');
const KEEP_BACKUPS = 5;

function readJsonVersion(filePath) {
  try {
    if (!fs.existsSync(filePath)) return 'none';
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed?.version ? String(parsed.version) : 'unknown';
  } catch {
    return 'unknown';
  }
}

function listBackups(backupRoot, prefix) {
  if (!fs.existsSync(backupRoot)) return [];
  return fs.readdirSync(backupRoot, { withFileTypes: true })
    .filter((ent) => ent.isDirectory() && ent.name.startsWith(prefix))
    .map((ent) => {
      const fullPath = path.join(backupRoot, ent.name);
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(fullPath).mtimeMs; } catch { /* ignore */ }
      return { name: ent.name, fullPath, mtimeMs };
    })
    .sort((a, b) => b.name.localeCompare(a.name) || (b.mtimeMs - a.mtimeMs));
}

function rotateBackups(backupRoot, prefix, keep = KEEP_BACKUPS) {
  const backups = listBackups(backupRoot, prefix);
  if (backups.length <= keep) return;
  for (const old of backups.slice(keep)) {
    try {
      fs.rmSync(old.fullPath, { recursive: true, force: true });
      console.log('[INFO] Pruned old backup:', old.fullPath);
    } catch (err) {
      console.warn(`[WARN] Could not prune old backup ${old.fullPath}: ${err?.code || String(err)}`);
    }
  }
}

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

if (rollback) {
  if (!onlyDsh) {
    const backups = listBackups(agyBackupRoot, 'dsh-commander-agy-');
    if (backups.length === 0) {
      console.error('[ABORT] No Antigravity plugin backups found under', agyBackupRoot);
      process.exit(1);
    }
    const latest = backups[0];
    const prevVersion = readJsonVersion(path.join(agyPluginDst, 'plugin.json'));
    const backupVersion = readJsonVersion(path.join(latest.fullPath, 'plugin.json'));
    console.log(`[INFO] Rolling back Antigravity plugin (${prevVersion} -> ${backupVersion}) from: ${latest.fullPath}`);
    fs.mkdirSync(agyPluginDst, { recursive: true });
    fs.cpSync(latest.fullPath, agyPluginDst, { recursive: true, force: true });
    pruneStaleFiles(latest.fullPath, agyPluginDst);
    console.log('[OK] Rolled back Antigravity plugin ->', agyPluginDst);
  }
  if (!onlyAgy) {
    console.log('[INFO] Rolling back DSH Desktop plugin...');
    const scriptArgs = [path.join(dshPluginDir, 'scripts', 'install-to-dsh.mjs'), '--rollback'];
    if (force) scriptArgs.push('--force');
    execFileSync(process.execPath, scriptArgs, {
      stdio: 'inherit',
    });
  }
  process.exit(0);
}

if (!onlyDsh) {
  const prevVersion = readJsonVersion(path.join(agyPluginDst, 'plugin.json'));
  const srcVersion = readJsonVersion(path.join(agyPluginSrc, 'plugin.json'));
  console.log(`[INFO] Antigravity plugin version: ${prevVersion} -> ${srcVersion}`);
  if (fs.existsSync(agyPluginDst)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(agyBackupRoot, `dsh-commander-agy-${stamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    fs.cpSync(agyPluginDst, backupDir, { recursive: true, force: true });
    console.log('[INFO] Backed up existing Antigravity plugin ->', backupDir);
    rotateBackups(agyBackupRoot, 'dsh-commander-agy-', KEEP_BACKUPS);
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

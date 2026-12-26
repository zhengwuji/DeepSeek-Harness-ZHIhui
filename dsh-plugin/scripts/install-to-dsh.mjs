import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'));

const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const harnessDir = path.join(appData, 'dsh-desktop', 'harness');
const profilesDir = path.join(harnessDir, 'profiles');
const desktopProfile = path.join(profilesDir, 'desktop');
const desktopPkgPath = path.join(desktopProfile, 'package.json');
const desktopNodeModules = path.join(desktopProfile, 'node_modules');
const generationsDir = path.join(profilesDir, '.generations');
const liveDir = path.join(generationsDir, 'live');
const desiredPath = path.join(generationsDir, 'desired.json');
const bridgeFilePath = path.join(harnessDir, 'dsh-commander', 'bridge.json');

const FILES_TO_COPY = ['package.json', 'index.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'lib', 'runtime'];
const KEEP_BACKUPS = 5;
const BACKUP_PREFIX = 'dsh-commander-install-';
const backupsRoot = path.join(harnessDir, 'Backups');

function isDshRunning() {
  // Check bridge.json pid first
  try {
    if (fs.existsSync(bridgeFilePath)) {
      const info = JSON.parse(fs.readFileSync(bridgeFilePath, 'utf8'));
      if (Number.isInteger(info?.pid)) {
        try {
          process.kill(info.pid, 0);
          return { running: true, reason: `active bridge pid ${info.pid}` };
        } catch { /* stale pid */ }
      }
    }
  } catch { /* ignore */ }

  if (process.platform === 'win32') {
    try {
      const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      if (/dsh[-_\s]?desktop\.exe/i.test(out)) {
        return { running: true, reason: 'DSH Desktop process detected' };
      }
    } catch { /* ignore */ }
  }
  return { running: false, reason: '' };
}

function computeDirHash(rootDir) {
  const hash = createHash('sha256');
  const walk = (rel) => {
    const full = path.join(rootDir, rel);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full).sort()) {
        walk(path.join(rel, name));
      }
    } else {
      hash.update(rel.replace(/\\/g, '/'));
      hash.update('\0');
      hash.update(fs.readFileSync(full));
      hash.update('\0');
    }
  };
  for (const item of FILES_TO_COPY) {
    if (fs.existsSync(path.join(rootDir, item))) walk(item);
  }
  return hash.digest('hex').slice(0, 12);
}

function listBackups() {
  if (!fs.existsSync(backupsRoot)) return [];
  return fs.readdirSync(backupsRoot, { withFileTypes: true })
    .filter((ent) => ent.isDirectory() && ent.name.startsWith(BACKUP_PREFIX))
    .map((ent) => {
      const fullPath = path.join(backupsRoot, ent.name);
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(fullPath).mtimeMs; } catch { /* ignore */ }
      return { name: ent.name, fullPath, mtimeMs };
    })
    .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
}

function rotateBackups(keep = KEEP_BACKUPS) {
  const backups = listBackups();
  if (backups.length <= keep) return;
  for (const old of backups.slice(keep)) {
    try {
      fs.rmSync(old.fullPath, { recursive: true, force: true });
      console.log('Pruned old backup:', old.fullPath);
    } catch (err) {
      console.warn(`Could not prune old backup ${old.fullPath}:`, err?.code || String(err));
    }
  }
}

function readInstalledVersion(pkgJsonPath) {
  try {
    if (!fs.existsSync(pkgJsonPath)) return 'none';
    const desktopPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    return desktopPkg?.dsh?.desktop?.generationProjection?.plugins?.[pkg.name]?.visibleVersion
      || desktopPkg?.dependencies?.[pkg.name]
      || 'none';
  } catch {
    return 'unknown';
  }
}

function backupFiles() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(backupsRoot, `${BACKUP_PREFIX}${pkg.version}-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const f of [desiredPath, desktopPkgPath]) {
    if (fs.existsSync(f)) {
      fs.copyFileSync(f, path.join(backupDir, path.basename(f)));
    }
  }
  console.log('Backed up DSH profile metadata to:', backupDir);
  rotateBackups(KEEP_BACKUPS);
}

function rollbackLatest() {
  const backups = listBackups();
  if (backups.length === 0) {
    console.error(`[ABORT] No backups found under ${backupsRoot}`);
    process.exit(1);
  }
  const latest = backups[0];
  const prevVersion = readInstalledVersion(desktopPkgPath);
  const backupDesktopPkgPath = path.join(latest.fullPath, path.basename(desktopPkgPath));
  const backupDesiredPath = path.join(latest.fullPath, path.basename(desiredPath));
  if (!fs.existsSync(backupDesiredPath) || !fs.existsSync(backupDesktopPkgPath)) {
    throw new Error(`Backup directory is missing metadata files: ${latest.fullPath}`);
  }
  // Pre-validate JSON integrity AND generation directory existence BEFORE mutating live metadata
  const restoredDesiredRaw = fs.readFileSync(backupDesiredPath, 'utf8');
  const restoredPkgRaw = fs.readFileSync(backupDesktopPkgPath, 'utf8');
  JSON.parse(restoredDesiredRaw);
  const restoredPkg = JSON.parse(restoredPkgRaw);
  const restoredGenId = restoredPkg?.dsh?.desktop?.generationProjection?.plugins?.[pkg.name]?.generationId || '';
  const restoredPkgDest = restoredGenId ? path.join(liveDir, restoredGenId, 'node_modules', pkg.name) : '';
  if (restoredGenId && !fs.existsSync(restoredPkgDest)) {
    throw new Error(
      `[ABORT] Rollback pre-check failed: generation directory no longer exists on disk (${restoredPkgDest}). Live metadata left untouched.`,
    );
  }
  const targetVersion = readInstalledVersion(backupDesktopPkgPath);
  console.log(`Rolling back DSH plugin (${prevVersion} -> ${targetVersion}) from: ${latest.fullPath}`);
  fs.copyFileSync(backupDesiredPath, desiredPath);
  fs.copyFileSync(backupDesktopPkgPath, desktopPkgPath);

  if (restoredGenId && restoredPkgDest) {
    const linkPath = path.join(desktopNodeModules, pkg.name);
    removeLinkOrDir(linkPath);
    fs.symlinkSync(restoredPkgDest, linkPath, 'junction');
    console.log('Restored junction:', linkPath, '->', restoredPkgDest);
  }
  console.log('Successfully rolled back DSH Desktop plugin metadata!');
}

function removeLinkOrDir(targetPath) {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      fs.unlinkSync(targetPath);
    } else {
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

function main() {
  const force = process.argv.includes('--force');
  const rollback = process.argv.includes('--rollback');
  const status = isDshRunning();
  if (status.running && !force) {
    console.error(`[ABORT] DSH Desktop appears to be running (${status.reason}).`);
    console.error('请先完全退出 DSH Desktop 再安装，或传 --force 强制覆盖安装（安装后需重启 DSH Desktop 生效）。');
    process.exit(2);
  }

  if (rollback) {
    rollbackLatest();
    return;
  }

  if (!fs.existsSync(desiredPath) || !fs.existsSync(desktopPkgPath)) {
    throw new Error(`DSH Desktop profile files not found under ${profilesDir}`);
  }
  const prevVersion = readInstalledVersion(desktopPkgPath);
  console.log(`[INFO] DSH plugin version: ${prevVersion} -> ${pkg.version}`);
  backupFiles();

  const shortHash = computeDirHash(pluginRoot);
  const generationId = `${pkg.name}+${pkg.version}+${shortHash}`;
  const genRoot = path.join(liveDir, generationId);
  const pkgDest = path.join(genRoot, 'node_modules', pkg.name);

  if (fs.existsSync(genRoot)) {
    fs.rmSync(genRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(pkgDest, { recursive: true });

  for (const item of FILES_TO_COPY) {
    const src = path.join(pluginRoot, item);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(pkgDest, item), { recursive: true });
  }

  fs.writeFileSync(path.join(genRoot, 'generation.json'), JSON.stringify({
    pluginName: pkg.name,
    version: pkg.version,
  }, null, 2) + '\n', 'utf8');

  fs.writeFileSync(path.join(genRoot, 'package.json'), JSON.stringify({
    name: 'dsh-generation',
    private: true,
    version: '0.0.0',
    dependencies: {
      [pkg.name]: pkg.version,
    },
  }, null, 2) + '\n', 'utf8');

  const desired = JSON.parse(fs.readFileSync(desiredPath, 'utf8'));
  const oldGenIds = desired.filter((id) => typeof id === 'string' && id.startsWith(`${pkg.name}+`) && id !== generationId);
  const nextDesired = desired
    .filter((id) => typeof id === 'string' && !id.startsWith(`${pkg.name}+`))
    .concat([generationId])
    .sort();
  fs.writeFileSync(desiredPath, JSON.stringify(nextDesired, null, 2) + '\n', 'utf8');

  const desktopPkg = JSON.parse(fs.readFileSync(desktopPkgPath, 'utf8'));
  desktopPkg.dsh ??= {};
  desktopPkg.dsh.profile ??= {};
  const bundles = Array.isArray(desktopPkg.dsh.profile.bundles) ? desktopPkg.dsh.profile.bundles : [];
  if (!bundles.includes(pkg.name)) {
    const inbox = bundles.filter((b) => b === '@deepseek-ai/dsh-base' || b === '@deepseek-ai/dsh-web-app');
    const rest = bundles.filter((b) => b !== '@deepseek-ai/dsh-base' && b !== '@deepseek-ai/dsh-web-app');
    rest.push(pkg.name);
    rest.sort();
    desktopPkg.dsh.profile.bundles = [...inbox, ...rest];
  }

  desktopPkg.dsh.desktop ??= {};
  desktopPkg.dsh.desktop.generationProjection ??= { version: 1, plugins: {} };
  desktopPkg.dsh.desktop.generationProjection.plugins ??= {};
  desktopPkg.dsh.desktop.generationProjection.plugins[pkg.name] = {
    generationId,
    visibleVersion: pkg.version,
    previousOverride: { present: false },
  };

  desktopPkg.dependencies ??= {};
  desktopPkg.dependencies[pkg.name] = pkg.version;

  desktopPkg.pnpm ??= {};
  desktopPkg.pnpm.overrides ??= {};
  desktopPkg.pnpm.overrides[pkg.name] = `link:../.generations/live/${generationId}/node_modules/${pkg.name}`;

  fs.writeFileSync(desktopPkgPath, JSON.stringify(desktopPkg, null, 2) + '\n', 'utf8');

  const linkPath = path.join(desktopNodeModules, pkg.name);
  removeLinkOrDir(linkPath);
  fs.symlinkSync(pkgDest, linkPath, 'junction');

  for (const oldId of oldGenIds) {
    const oldDir = path.join(liveDir, oldId);
    if (fs.existsSync(oldDir)) {
      try {
        fs.rmSync(oldDir, { recursive: true, force: true });
        console.log('Swept old generation:', oldId);
      } catch {
        console.warn('Could not sweep old generation right now (will clean next time):', oldId);
      }
    }
  }

  console.log('Successfully installed dsh-commander into DSH Desktop!');
  console.log('Generation ID:', generationId);
  console.log('Junction:', linkPath, '->', pkgDest);
}

main();

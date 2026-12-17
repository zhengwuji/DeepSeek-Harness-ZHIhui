import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
]);

const MAX_SCAN_FILES = 1500;
const MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_TOTAL_BYTES = 25 * 1024 * 1024;

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function isGitRepo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  try {
    const out = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
    return out === 'true';
  } catch {
    return false;
  }
}

function hashFile(filePath) {
  const h = createHash('sha1');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

function scanDirectoryManifest(rootDir) {
  const files = {};
  let count = 0;
  let truncated = false;

  const walk = (rel) => {
    if (truncated) return;
    const full = rel ? path.join(rootDir, rel) : rootDir;
    let entries;
    try {
      entries = fs.readdirSync(full, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (truncated) return;
      if (ent.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        walk(childRel);
      } else if (ent.isFile()) {
        count += 1;
        if (count > MAX_SCAN_FILES) {
          truncated = true;
          return;
        }
        const childFull = path.join(rootDir, childRel);
        try {
          const st = fs.statSync(childFull);
          let sha1 = '';
          if (st.size <= MAX_SNAPSHOT_FILE_BYTES) {
            sha1 = hashFile(childFull);
          }
          files[childRel] = { size: st.size, mtimeMs: Math.round(st.mtimeMs), sha1 };
        } catch {
          // ignore transient file
        }
      }
    }
  };

  if (rootDir && fs.existsSync(rootDir)) walk('');
  return { files, truncated };
}

function parseGitStatusPorcelain(output) {
  const added = [];
  const modified = [];
  const deleted = [];
  if (!output) return { added, modified, deleted };
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const code = rawLine.slice(0, 2);
    const file = rawLine.slice(3).trim();
    if (code === '??' || code.includes('A')) added.push(file);
    else if (code.includes('D')) deleted.push(file);
    else modified.push(file);
  }
  return { added, modified, deleted };
}

/**
 * Create a non-destructive pre-task checkpoint for `cwd`.
 * - Git repos: records HEAD + `git stash create` tree (does not alter working tree or stash list) + pre-existing untracked files.
 * - Non-Git dirs: records file manifest and backs up small files (<= 25MB total) into `checkpointsDir/<sessionId>/files`.
 */
export function createCheckpoint(cwd, sessionId, checkpointsDir) {
  if (!cwd || !fs.existsSync(cwd)) {
    return null;
  }
  const cpDir = path.join(checkpointsDir, sessionId);
  fs.mkdirSync(cpDir, { recursive: true });
  const createdAt = new Date().toISOString();

  if (isGitRepo(cwd)) {
    let head = '';
    try {
      head = runGit(cwd, ['rev-parse', 'HEAD']);
    } catch {
      head = '';
    }
    let stashTree = '';
    try {
      // Creates a dangling commit capturing current working tree + index without modifying repo state
      stashTree = runGit(cwd, ['stash', 'create']);
    } catch {
      stashTree = '';
    }
    let preUntracked = [];
    try {
      const u = runGit(cwd, ['ls-files', '--others', '--exclude-standard']);
      preUntracked = u ? u.split(/\r?\n/).filter(Boolean) : [];
    } catch {
      preUntracked = [];
    }
    const baseRef = stashTree || head;
    const meta = {
      kind: 'git',
      cwd: path.resolve(cwd),
      sessionId,
      createdAt,
      head,
      stashTree,
      baseRef,
      preUntracked,
      rolledBackAt: null,
    };
    fs.writeFileSync(path.join(cpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return {
      kind: 'git',
      createdAt,
      baseRef: baseRef ? baseRef.slice(0, 12) : '',
      canRollback: Boolean(baseRef),
    };
  }

  // Non-git folder: manifest + bounded file backup
  const manifest = scanDirectoryManifest(cwd);
  const backupRoot = path.join(cpDir, 'files');
  let copiedBytes = 0;
  let backupComplete = !manifest.truncated;
  for (const [rel, info] of Object.entries(manifest.files)) {
    if (info.size > MAX_SNAPSHOT_FILE_BYTES || copiedBytes + info.size > MAX_SNAPSHOT_TOTAL_BYTES) {
      backupComplete = false;
      continue;
    }
    const src = path.join(cwd, rel);
    const dst = path.join(backupRoot, rel);
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      copiedBytes += info.size;
    } catch {
      backupComplete = false;
    }
  }

  const meta = {
    kind: 'snapshot',
    cwd: path.resolve(cwd),
    sessionId,
    createdAt,
    fileCount: Object.keys(manifest.files).length,
    copiedBytes,
    backupComplete,
    manifest: manifest.files,
    rolledBackAt: null,
  };
  fs.writeFileSync(path.join(cpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return {
    kind: 'snapshot',
    createdAt,
    fileCount: meta.fileCount,
    canRollback: true,
  };
}

function loadCheckpointMeta(sessionId, checkpointsDir) {
  const p = path.join(checkpointsDir, sessionId, 'meta.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Compute file changes & diff summary since the checkpoint (or current git status if no checkpoint).
 */
export function computeChanges(cwd, sessionId, checkpointsDir) {
  const meta = loadCheckpointMeta(sessionId, checkpointsDir);
  const targetCwd = meta?.cwd || cwd;
  if (!targetCwd || !fs.existsSync(targetCwd)) {
    return {
      available: false,
      reason: 'Target directory does not exist',
      added: [],
      modified: [],
      deleted: [],
      totalChanged: 0,
      diffStat: '',
    };
  }

  if (meta?.kind === 'git' || (!meta && isGitRepo(targetCwd))) {
    try {
      const baseRef = meta?.baseRef || 'HEAD';
      let diffNameStatus = '';
      try {
        diffNameStatus = runGit(targetCwd, ['diff', '--name-status', baseRef]);
      } catch {
        diffNameStatus = '';
      }
      const added = [];
      const modified = [];
      const deleted = [];
      for (const line of diffNameStatus.split(/\r?\n/)) {
        if (!line) continue;
        const [st, ...rest] = line.split('\t');
        const file = rest.join('\t').trim();
        if (!file) continue;
        if (st.startsWith('A')) added.push(file);
        else if (st.startsWith('D')) deleted.push(file);
        else modified.push(file);
      }

      // Include newly created untracked files since checkpoint
      let curUntracked = [];
      try {
        const u = runGit(targetCwd, ['ls-files', '--others', '--exclude-standard']);
        curUntracked = u ? u.split(/\r?\n/).filter(Boolean) : [];
      } catch {
        curUntracked = [];
      }
      const preSet = new Set(meta?.preUntracked || []);
      for (const f of curUntracked) {
        if (!preSet.has(f) && !added.includes(f)) {
          added.push(f);
        }
      }

      let diffStat = '';
      try {
        diffStat = runGit(targetCwd, ['diff', '--stat', baseRef]);
      } catch {
        diffStat = '';
      }

      // Fallback to porcelain if no HEAD yet (empty git repo)
      if (!meta?.baseRef && added.length === 0 && modified.length === 0 && deleted.length === 0) {
        const por = parseGitStatusPorcelain(runGit(targetCwd, ['status', '--porcelain']));
        added.push(...por.added);
        modified.push(...por.modified);
        deleted.push(...por.deleted);
      }

      return {
        available: true,
        kind: 'git',
        cwd: targetCwd,
        canRollback: Boolean(meta?.baseRef),
        added,
        modified,
        deleted,
        totalChanged: added.length + modified.length + deleted.length,
        diffStat: diffStat.slice(0, 3000),
      };
    } catch (err) {
      return {
        available: false,
        reason: `Git diff failed: ${String(err)}`,
        added: [],
        modified: [],
        deleted: [],
        totalChanged: 0,
        diffStat: '',
      };
    }
  }

  if (meta?.kind === 'snapshot') {
    const before = meta.manifest || {};
    const after = scanDirectoryManifest(targetCwd).files;
    const added = [];
    const modified = [];
    const deleted = [];

    for (const [rel, info] of Object.entries(after)) {
      if (!(rel in before)) {
        added.push(rel);
      } else {
        const prev = before[rel];
        const changed = (info.sha1 && prev.sha1)
          ? info.sha1 !== prev.sha1
          : (info.size !== prev.size || info.mtimeMs !== prev.mtimeMs);
        if (changed) modified.push(rel);
      }
    }
    for (const rel of Object.keys(before)) {
      if (!(rel in after)) deleted.push(rel);
    }

    const statLines = [
      ...added.map((f) => `+ ${f}`),
      ...modified.map((f) => `~ ${f}`),
      ...deleted.map((f) => `- ${f}`),
    ];

    return {
      available: true,
      kind: 'snapshot',
      cwd: targetCwd,
      canRollback: true,
      added,
      modified,
      deleted,
      totalChanged: added.length + modified.length + deleted.length,
      diffStat: statLines.slice(0, 80).join('\n'),
    };
  }

  return {
    available: false,
    reason: 'No checkpoint recorded for this non-Git task',
    added: [],
    modified: [],
    deleted: [],
    totalChanged: 0,
    diffStat: '',
  };
}

/**
 * Roll back a task's working directory to its pre-task checkpoint.
 * Only called on explicit user or tool request.
 */
export function rollbackCheckpoint(sessionId, checkpointsDir) {
  const meta = loadCheckpointMeta(sessionId, checkpointsDir);
  if (!meta) {
    throw Object.assign(new Error(`No checkpoint found for session "${sessionId}"`), { statusCode: 404 });
  }
  const cwd = meta.cwd;
  if (!cwd || !fs.existsSync(cwd)) {
    throw Object.assign(new Error(`Checkpoint directory no longer exists: ${cwd}`), { statusCode: 404 });
  }

  const changesBefore = computeChanges(cwd, sessionId, checkpointsDir);

  if (meta.kind === 'git') {
    if (!meta.baseRef) {
      throw Object.assign(new Error('Git checkpoint has no base commit to restore from'), { statusCode: 400 });
    }
    // Restore all tracked files from baseRef tree without altering branch/HEAD history
    runGit(cwd, ['checkout', meta.baseRef, '--', '.']);

    // Remove newly created untracked files that did not exist before the task
    const preSet = new Set(meta.preUntracked || []);
    let curUntracked = [];
    try {
      const u = runGit(cwd, ['ls-files', '--others', '--exclude-standard']);
      curUntracked = u ? u.split(/\r?\n/).filter(Boolean) : [];
    } catch {
      curUntracked = [];
    }
    const removedUntracked = [];
    for (const rel of curUntracked) {
      if (!preSet.has(rel)) {
        const full = path.join(cwd, rel);
        try {
          fs.rmSync(full, { recursive: true, force: true });
          removedUntracked.push(rel);
        } catch {
          // ignore
        }
      }
    }

    meta.rolledBackAt = new Date().toISOString();
    fs.writeFileSync(path.join(checkpointsDir, sessionId, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return {
      ok: true,
      kind: 'git',
      cwd,
      restoredFrom: meta.baseRef.slice(0, 12),
      revertedFiles: changesBefore.modified.length + changesBefore.deleted.length,
      removedNewFiles: removedUntracked.length,
    };
  }

  if (meta.kind === 'snapshot') {
    const backupRoot = path.join(checkpointsDir, sessionId, 'files');
    let restoredCount = 0;
    let removedCount = 0;

    // 1. Delete files newly added since checkpoint
    for (const rel of changesBefore.added) {
      const full = path.join(cwd, rel);
      try {
        fs.rmSync(full, { recursive: true, force: true });
        removedCount += 1;
      } catch {
        // ignore
      }
    }

    // 2. Restore modified and deleted files from backup
    for (const rel of [...changesBefore.modified, ...changesBefore.deleted]) {
      const src = path.join(backupRoot, rel);
      const dst = path.join(cwd, rel);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        restoredCount += 1;
      }
    }

    meta.rolledBackAt = new Date().toISOString();
    fs.writeFileSync(path.join(checkpointsDir, sessionId, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return {
      ok: true,
      kind: 'snapshot',
      cwd,
      restoredFiles: restoredCount,
      removedNewFiles: removedCount,
    };
  }

  throw Object.assign(new Error(`Unsupported checkpoint kind: ${meta.kind}`), { statusCode: 400 });
}

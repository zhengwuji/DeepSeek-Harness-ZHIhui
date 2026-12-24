import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function runGit(cwd, args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function runGitRaw(cwd, args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runGitResult(cwd, args, timeout = 30000) {
  return spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function isGitWorkingTree(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  try {
    return runGit(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

export function resolveWorktreesBaseDir(stateDir) {
  if (stateDir) {
    return path.join(stateDir, 'worktrees');
  }
  return path.join(os.tmpdir(), 'dsh-commander-worktrees');
}

function resolveMetaPath(baseDir, id) {
  return path.join(baseDir, '.meta', `${id}.json`);
}

function sanitizeSlug(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return s || 'task';
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function removeMetaFile(baseDir, id) {
  if (!baseDir || !id) return;
  try {
    const metaFile = resolveMetaPath(baseDir, id);
    if (fs.existsSync(metaFile)) fs.unlinkSync(metaFile);
  } catch {
    // ignore cleanup errors
  }
}

function detectGitRootFromWorktree(worktreeRoot) {
  if (!worktreeRoot || !fs.existsSync(worktreeRoot)) return '';
  try {
    const rawCommon = runGit(worktreeRoot, ['rev-parse', '--git-common-dir']);
    if (!rawCommon) return '';
    const resolved = path.resolve(worktreeRoot, rawCommon);
    if (path.basename(resolved) === '.git') {
      return path.dirname(resolved);
    }
    return resolved;
  } catch {
    return '';
  }
}

function getWorktreeDirtyFiles(worktreeRoot) {
  if (!worktreeRoot || !fs.existsSync(worktreeRoot)) return [];
  try {
    const raw = runGitRaw(worktreeRoot, ['status', '--porcelain']);
    if (!raw) return [];
    const lines = raw.split(/\r?\n/).filter((l) => l.length >= 4);
    return lines.map((line) => {
      const rest = line.slice(3).trim();
      const arrowIdx = rest.indexOf(' -> ');
      return arrowIdx >= 0 ? rest.slice(arrowIdx + 4).trim() : rest;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Load persisted worktree metadata sidecar from `<baseDir>/.meta/<id>.json`.
 */
export function loadWorktreeMeta(stateDir, id) {
  if (!id) return null;
  const baseDir = resolveWorktreesBaseDir(stateDir);
  return readJsonSafe(resolveMetaPath(baseDir, id));
}

function resolveWorktreeContext(info, stateDir = '') {
  const worktreeRoot = info?.worktreeRoot ? path.resolve(info.worktreeRoot) : '';
  const id = String(info?.id || (worktreeRoot ? path.basename(worktreeRoot) : '')).trim();
  const baseDir = stateDir
    ? resolveWorktreesBaseDir(stateDir)
    : (worktreeRoot ? path.dirname(worktreeRoot) : '');

  const meta = (baseDir && id) ? readJsonSafe(resolveMetaPath(baseDir, id)) : null;
  const effectiveWorktreeRoot = worktreeRoot || (meta?.worktreeRoot ? path.resolve(meta.worktreeRoot) : '');

  let gitRoot = info?.gitRoot || meta?.gitRoot || '';
  if ((!gitRoot || !fs.existsSync(gitRoot)) && effectiveWorktreeRoot) {
    const detected = detectGitRootFromWorktree(effectiveWorktreeRoot);
    if (detected) gitRoot = detected;
  }

  let branchName = info?.branchName || meta?.branchName || '';
  if (!branchName && effectiveWorktreeRoot && fs.existsSync(effectiveWorktreeRoot)) {
    try {
      const b = runGit(effectiveWorktreeRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
      if (b && b !== 'HEAD') branchName = b;
    } catch {
      branchName = '';
    }
  }

  return {
    id,
    baseDir,
    meta,
    sourceCwd: info?.sourceCwd || meta?.sourceCwd || '',
    gitRoot: gitRoot ? path.resolve(gitRoot) : '',
    worktreeRoot: effectiveWorktreeRoot,
    taskCwd: info?.taskCwd || meta?.taskCwd || effectiveWorktreeRoot,
    branchName,
    baseCommit: info?.baseCommit || meta?.baseCommit || '',
    createdAt: info?.createdAt || meta?.createdAt || '',
  };
}

/**
 * Create an isolated Git worktree from the repository's current HEAD so parallel
 * batch tasks targeting the same repo can execute simultaneously without file collisions.
 * Persists a metadata sidecar under `<baseDir>/.meta/<id>.json`.
 */
export function createIsolatedWorktree(cwd, { stateDir = '', label = '' } = {}) {
  const absCwd = path.resolve(cwd);
  if (!isGitWorkingTree(absCwd)) {
    throw Object.assign(new Error(`Directory is not a Git repository: ${absCwd}`), { statusCode: 400 });
  }
  const gitRoot = path.resolve(runGit(absCwd, ['rev-parse', '--show-toplevel']));
  const relSubdir = path.relative(gitRoot, absCwd);
  let headCommit = '';
  try {
    headCommit = runGit(gitRoot, ['rev-parse', 'HEAD']);
  } catch {
    throw Object.assign(new Error('Git repository has no commits (HEAD) yet; cannot create worktree.'), { statusCode: 400 });
  }

  const baseDir = resolveWorktreesBaseDir(stateDir);
  fs.mkdirSync(baseDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const rand = randomBytes(3).toString('hex');
  const slug = sanitizeSlug(label);
  const dirName = `${slug}-${stamp}-${rand}`;
  const branchName = `dsh-wt/${dirName}`;
  const worktreeRoot = path.join(baseDir, dirName);

  runGit(gitRoot, ['worktree', 'add', '-b', branchName, worktreeRoot, headCommit]);

  const taskCwd = relSubdir ? path.join(worktreeRoot, relSubdir) : worktreeRoot;
  const info = {
    id: dirName,
    sourceCwd: absCwd,
    gitRoot,
    worktreeRoot,
    taskCwd: fs.existsSync(taskCwd) ? taskCwd : worktreeRoot,
    branchName,
    baseCommit: headCommit.slice(0, 12),
    createdAt: new Date().toISOString(),
  };

  try {
    const metaDir = path.join(baseDir, '.meta');
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(resolveMetaPath(baseDir, dirName), JSON.stringify(info, null, 2), 'utf8');
  } catch {
    // non-fatal; git-common-dir fallback still supports cleanup
  }

  return info;
}

/**
 * Remove a previously created isolated Git worktree (and optionally delete its temporary branch).
 * Falls back to sidecar metadata or `git rev-parse --git-common-dir` if `info.gitRoot` is missing.
 */
export function removeIsolatedWorktree(info, { deleteBranch = false, stateDir = '' } = {}) {
  if (!info || (!info.worktreeRoot && !info.id)) {
    return { ok: false, reason: 'Missing worktree info' };
  }
  const ctx = resolveWorktreeContext(info, stateDir);
  const { gitRoot, worktreeRoot, branchName, baseDir, id } = ctx;
  if (!worktreeRoot) {
    return { ok: false, reason: 'Missing worktree path' };
  }

  let removed = false;
  if (gitRoot && fs.existsSync(gitRoot)) {
    try {
      runGit(gitRoot, ['worktree', 'remove', '--force', worktreeRoot]);
      removed = true;
    } catch {
      try {
        fs.rmSync(worktreeRoot, { recursive: true, force: true });
        removed = true;
      } catch { /* ignore */ }
      try {
        runGit(gitRoot, ['worktree', 'prune']);
      } catch { /* ignore */ }
    }
    if (deleteBranch && branchName) {
      try {
        runGit(gitRoot, ['branch', '-D', branchName]);
      } catch {
        // ignore if already deleted or checked out
      }
    }
  } else if (fs.existsSync(worktreeRoot)) {
    fs.rmSync(worktreeRoot, { recursive: true, force: true });
    removed = true;
  }

  const ok = removed || !fs.existsSync(worktreeRoot);
  if (ok) {
    removeMetaFile(baseDir, id);
  }

  return {
    ok,
    worktreeRoot,
    branchName: branchName || '',
    branchDeleted: Boolean(deleteBranch && branchName),
  };
}

export function removeWorktreeMetaFile(stateDir, id) {
  if (!stateDir || !id) return;
  removeMetaFile(resolveWorktreesBaseDir(stateDir), id);
}

/**
 * Remove stale `.meta/<id>.json` sidecar files whose worktree directory and
 * git branch both no longer exist (respecting a creation grace window and
 * optionally skipping directories still referenced by active tasks).
 */
export function pruneOrphanWorktreeMetaFiles(stateDir, { graceMs = 15000, activeCwds = null } = {}) {
  const baseDir = resolveWorktreesBaseDir(stateDir);
  const metaDir = path.join(baseDir, '.meta');
  if (!fs.existsSync(metaDir)) return [];

  const norm = (p) => (p ? path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '');
  const now = Date.now();
  const prunedIds = [];

  let files = [];
  try {
    files = fs.readdirSync(metaDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const ent of files) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const id = ent.name.slice(0, -5);
    const metaFile = path.join(metaDir, ent.name);
    const meta = readJsonSafe(metaFile);

    const wtRoot = meta?.worktreeRoot || path.join(baseDir, id);
    const taskCwd = meta?.taskCwd || wtRoot;
    const existsOnDisk = Boolean(
      (wtRoot && fs.existsSync(wtRoot))
      || fs.existsSync(path.join(baseDir, id)),
    );
    if (existsOnDisk) continue;

    if (activeCwds && activeCwds.size > 0) {
      const k1 = norm(wtRoot);
      const k2 = norm(taskCwd);
      if ((k1 && activeCwds.has(k1)) || (k2 && activeCwds.has(k2))) continue;
    }

    const tsRaw = meta?.updatedAt || meta?.createdAt || '';
    const tsMs = tsRaw ? Date.parse(tsRaw) : 0;
    if (tsMs && (now - tsMs) < graceMs) continue;

    const branchExists = Boolean(
      meta?.gitRoot
      && meta?.branchName
      && checkBranchExists(meta.gitRoot, meta.branchName),
    );
    if (branchExists) continue;

    try {
      fs.unlinkSync(metaFile);
      prunedIds.push(id);
    } catch {
      // ignore concurrent unlink errors
    }
  }
  return prunedIds;
}

export function checkBranchExists(gitRoot, branchName) {
  if (!gitRoot || !branchName || !fs.existsSync(gitRoot)) return false;
  try {
    const res = runGitResult(gitRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], 5000);
    return res.status === 0;
  } catch {
    return false;
  }
}

export function detectWorktreeMergeState(wtRoot, gitRoot, baseCommit = '') {
  const result = {
    targetBranch: '',
    commitsAhead: null,
    unmergedCommits: null,
    mergedIntoTarget: false,
    cherryMerged: false,
    wtHeadCommit: '',
    wtHeadAtMs: 0,
  };
  if (!wtRoot || !fs.existsSync(wtRoot)) return result;

  try {
    const info = runGit(wtRoot, ['show', '-s', '--format=%H %ct', 'HEAD']);
    const [hash, ct] = info.split(/\s+/);
    if (hash) result.wtHeadCommit = hash;
    const sec = Number(ct);
    if (Number.isFinite(sec) && sec > 0) result.wtHeadAtMs = sec * 1000;
  } catch {
    return result;
  }

  if (baseCommit) {
    try {
      const cnt = runGit(wtRoot, ['rev-list', '--count', `${baseCommit}..HEAD`]);
      const n = Number(cnt);
      if (Number.isFinite(n) && n >= 0) result.commitsAhead = n;
    } catch {
      // ignore if baseCommit is unavailable or shallow
    }
  }

  if (!gitRoot || !fs.existsSync(gitRoot) || !result.wtHeadCommit) return result;
  try {
    const targetBranch = runGit(gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    result.targetBranch = targetBranch && targetBranch !== 'HEAD' ? targetBranch : 'HEAD';
    const targetRef = targetBranch && targetBranch !== 'HEAD' ? targetBranch : 'HEAD';
    const unmergedRaw = runGit(gitRoot, ['rev-list', '--count', `${targetRef}..${result.wtHeadCommit}`]);
    const unmerged = Number(unmergedRaw);
    if (Number.isFinite(unmerged) && unmerged >= 0) result.unmergedCommits = unmerged;

    const ancRes = runGitResult(gitRoot, ['merge-base', '--is-ancestor', result.wtHeadCommit, targetRef], 5000);
    const isAncestor = ancRes.status === 0;
    const madeCommits = (result.commitsAhead ?? 0) > 0;
    if (madeCommits && isAncestor && result.unmergedCommits === 0) {
      result.mergedIntoTarget = true;
    } else if (madeCommits && !isAncestor && (result.unmergedCommits ?? 0) > 0) {
      try {
        const cherryOut = runGit(gitRoot, ['cherry', targetRef, result.wtHeadCommit]);
        const lines = cherryOut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length > 0 && lines.every((l) => l.startsWith('-'))) {
          result.cherryMerged = true;
        }
      } catch {
        // ignore cherry check failure
      }
    }
  } catch {
    // ignore if target repo HEAD is unreadable
  }
  return result;
}

export function listIsolatedWorktrees(stateDir) {
  const baseDir = resolveWorktreesBaseDir(stateDir);
  if (!fs.existsSync(baseDir)) return [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const list = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name === '.meta') continue;
    const wtRoot = path.join(baseDir, ent.name);
    const meta = readJsonSafe(resolveMetaPath(baseDir, ent.name));
    let branch = meta?.branchName || '';
    try {
      const detected = runGit(wtRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
      if (detected) branch = detected;
    } catch {
      // keep meta branchName fallback
    }
    let mtime = '';
    try {
      mtime = fs.statSync(wtRoot).mtime.toISOString();
    } catch { /* ignore */ }
    const gitRoot = meta?.gitRoot || detectGitRootFromWorktree(wtRoot);
    const dirtyFiles = getWorktreeDirtyFiles(wtRoot);
    const mergeState = detectWorktreeMergeState(wtRoot, gitRoot, meta?.baseCommit || '');
    list.push({
      id: ent.name,
      sourceCwd: meta?.sourceCwd || '',
      gitRoot,
      worktreeRoot: wtRoot,
      taskCwd: meta?.taskCwd || wtRoot,
      branchName: branch,
      baseCommit: meta?.baseCommit || '',
      createdAt: meta?.createdAt || '',
      hasMeta: Boolean(meta),
      existsOnDisk: true,
      branchExists: Boolean(branch && branch !== 'HEAD'),
      dirtyCount: dirtyFiles.length,
      commitsAhead: mergeState.commitsAhead,
      targetBranch: mergeState.targetBranch,
      unmergedCommits: mergeState.unmergedCommits,
      mergedIntoTarget: mergeState.mergedIntoTarget,
      cherryMerged: mergeState.cherryMerged,
      wtHeadCommit: mergeState.wtHeadCommit,
      wtHeadAtMs: mergeState.wtHeadAtMs,
      updatedAt: mtime,
    });
  }
  return list;
}

function parseMergeTreeConflicts(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  const conflictSet = new Set();

  for (const line of combined.split(/\r?\n/)) {
    const m = line.match(/CONFLICT\s*\([^)]+\):\s*Merge conflict in\s+(.+)$/i);
    if (m && m[1]) {
      conflictSet.add(m[1].trim());
    }
  }

  // Fallback for `--write-tree` format listing conflicted paths between tree OID and blank line
  if (conflictSet.size === 0) {
    const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim());
    if (lines.length >= 2 && /^[0-9a-f]{40}$/i.test(lines[0])) {
      for (let i = 1; i < lines.length; i += 1) {
        if (!lines[i]) break;
        const tabIdx = lines[i].indexOf('\t');
        conflictSet.add(tabIdx >= 0 ? lines[i].slice(tabIdx + 1).trim() : lines[i]);
      }
    }
  }

  return [...conflictSet];
}

function checkMergeConflictsDryRun(gitRoot, targetRef, branchName) {
  const res = runGitResult(gitRoot, ['merge-tree', '--write-tree', targetRef, branchName]);
  const stdout = String(res.stdout || '');
  const stderr = String(res.stderr || '');
  if (res.status === 0) {
    return { hasConflicts: false, conflictFiles: [] };
  }
  const unknownOption = /unknown option|usage:\s*git merge-tree/i.test(stderr);
  if (!unknownOption) {
    const conflictFiles = parseMergeTreeConflicts(stdout, stderr);
    return { hasConflicts: true, conflictFiles };
  }
  // Legacy Git (< 2.38) 3-arg fallback
  let mergeBase = '';
  try {
    mergeBase = runGit(gitRoot, ['merge-base', targetRef, branchName]);
  } catch {
    return { hasConflicts: false, conflictFiles: [] };
  }
  const legacy = runGitResult(gitRoot, ['merge-tree', mergeBase, targetRef, branchName]);
  const legacyOut = String(legacy.stdout || '');
  const hasConflicts = /<<<<<<<|changed in both/i.test(legacyOut);
  const conflictFiles = [];
  if (hasConflicts) {
    const re = /^changed in both\s*\r?\n\s+base\s+\d+\s+[0-9a-f]+\s+(.+)$/gim;
    let match;
    while ((match = re.exec(legacyOut)) !== null) {
      if (match[1]) conflictFiles.push(match[1].trim());
    }
  }
  return { hasConflicts, conflictFiles };
}

/**
 * Safely inspect (`dryRun: true`) or merge an isolated worktree branch back into
 * `targetBranch` (or the repository's current branch).
 */
export function mergeIsolatedWorktree(info, {
  targetBranch = '',
  dryRun = false,
  autoCommit = false,
  autoCommitMessage = '',
  cleanup = false,
  deleteBranch = false,
  stateDir = '',
} = {}) {
  const ctx = resolveWorktreeContext(info, stateDir);
  const { gitRoot, worktreeRoot, branchName, id } = ctx;

  if (!gitRoot || !fs.existsSync(gitRoot)) {
    return { ok: false, reason: 'missing-git-root', message: 'Cannot resolve git repository root for worktree.' };
  }
  if (!branchName) {
    return { ok: false, reason: 'missing-branch', message: 'Cannot resolve branch name for worktree.' };
  }

  let currentRepoBranch = '';
  try {
    currentRepoBranch = runGit(gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  } catch {
    currentRepoBranch = '';
  }
  const resolvedTarget = String(targetBranch || '').trim() || currentRepoBranch || 'HEAD';

  const dirtyFiles = getWorktreeDirtyFiles(worktreeRoot);
  if (dirtyFiles.length > 0) {
    if (dryRun) {
      // Do not mutate worktree during dryRun
    } else if (autoCommit) {
      runGit(worktreeRoot, ['add', '-A']);
      const msg = autoCommitMessage || `chore(dsh-wt): auto-commit changes from ${id || branchName}`;
      const commitRes = runGitResult(worktreeRoot, ['commit', '-m', msg]);
      if (commitRes.status !== 0 && !/nothing to commit/i.test(`${commitRes.stdout || ''}\n${commitRes.stderr || ''}`)) {
        return {
          ok: false,
          reason: 'auto-commit-failed',
          dirtyFiles,
          branchName,
          targetBranch: resolvedTarget,
          message: String(commitRes.stderr || commitRes.stdout || 'git commit failed').trim().slice(0, 500),
        };
      }
    } else {
      return {
        ok: false,
        reason: 'uncommitted-changes',
        dirtyFiles,
        branchName,
        targetBranch: resolvedTarget,
      };
    }
  }

  let commitsAhead = 0;
  try {
    const aheadRaw = runGit(gitRoot, ['rev-list', '--count', `${resolvedTarget}..${branchName}`]);
    commitsAhead = Number.parseInt(aheadRaw, 10) || 0;
  } catch {
    commitsAhead = 0;
  }

  if (dryRun) {
    const { hasConflicts, conflictFiles } = checkMergeConflictsDryRun(gitRoot, resolvedTarget, branchName);
    const result = {
      ok: true,
      dryRun: true,
      hasConflicts,
      conflictFiles,
      targetBranch: resolvedTarget,
      branchName,
      commitsAhead,
      dirtyFiles,
    };
    if (dirtyFiles.length > 0 && autoCommit) {
      result.wouldAutoCommit = true;
    }
    return result;
  }

  // Ensure target repo has no conflicting dirty tracked files before switching/merging
  const repoTrackedDirty = runGitRaw(gitRoot, ['status', '--porcelain', '--untracked-files=no']).trim();
  if (repoTrackedDirty) {
    return {
      ok: false,
      reason: 'target-dirty',
      targetBranch: resolvedTarget,
      branchName,
      message: 'Target repository has uncommitted tracked changes.',
    };
  }

  if (targetBranch && resolvedTarget !== currentRepoBranch) {
    const checkoutRes = runGitResult(gitRoot, ['checkout', resolvedTarget]);
    if (checkoutRes.status !== 0) {
      return {
        ok: false,
        reason: 'checkout-failed',
        targetBranch: resolvedTarget,
        branchName,
        message: String(checkoutRes.stderr || checkoutRes.stdout || 'git checkout failed').trim().slice(0, 500),
      };
    }
  }

  const mergeRes = runGitResult(gitRoot, ['merge', '--no-ff', branchName, '-m', `merge: ${branchName} into ${resolvedTarget}`]);
  if (mergeRes.status !== 0) {
    let conflictFiles = [];
    try {
      const diffU = runGit(gitRoot, ['diff', '--name-only', '--diff-filter=U']);
      conflictFiles = diffU ? diffU.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    } catch {
      conflictFiles = [];
    }
    try {
      runGitResult(gitRoot, ['merge', '--abort']);
    } catch {
      // ignore if merge did not leave MERGE_HEAD
    }
    return {
      ok: false,
      hasConflicts: conflictFiles.length > 0,
      conflictFiles,
      targetBranch: resolvedTarget,
      branchName,
      message: String(mergeRes.stderr || mergeRes.stdout || 'git merge failed').trim().slice(0, 500),
    };
  }

  let commit = '';
  try {
    commit = runGit(gitRoot, ['rev-parse', 'HEAD']);
  } catch {
    commit = '';
  }

  let cleanedUp = false;
  if (cleanup) {
    const rm = removeIsolatedWorktree(ctx, { deleteBranch, stateDir });
    cleanedUp = Boolean(rm.ok);
  }

  return {
    ok: true,
    merged: true,
    commit,
    targetBranch: resolvedTarget,
    branchName,
    cleanedUp,
    conflictFiles: [],
  };
}

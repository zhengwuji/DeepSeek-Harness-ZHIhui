import { execFileSync } from 'node:child_process';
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

function sanitizeSlug(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return s || 'task';
}

/**
 * Create an isolated Git worktree from the repository's current HEAD so parallel
 * batch tasks targeting the same repo can execute simultaneously without file collisions.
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
  return {
    id: dirName,
    sourceCwd: absCwd,
    gitRoot,
    worktreeRoot,
    taskCwd: fs.existsSync(taskCwd) ? taskCwd : worktreeRoot,
    branchName,
    baseCommit: headCommit.slice(0, 12),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Remove a previously created isolated Git worktree (and optionally delete its temporary branch).
 */
export function removeIsolatedWorktree(info, { deleteBranch = false } = {}) {
  if (!info || !info.worktreeRoot) {
    return { ok: false, reason: 'Missing worktree info' };
  }
  const gitRoot = info.gitRoot;
  const worktreeRoot = path.resolve(info.worktreeRoot);
  let removed = false;

  if (gitRoot && fs.existsSync(gitRoot)) {
    try {
      runGit(gitRoot, ['worktree', 'remove', '--force', worktreeRoot]);
      removed = true;
    } catch {
      // Fallback manual cleanup + prune
      try {
        fs.rmSync(worktreeRoot, { recursive: true, force: true });
        removed = true;
      } catch { /* ignore */ }
      try {
        runGit(gitRoot, ['worktree', 'prune']);
      } catch { /* ignore */ }
    }
    if (deleteBranch && info.branchName) {
      try {
        runGit(gitRoot, ['branch', '-D', info.branchName]);
      } catch {
        // ignore if already deleted or checked out
      }
    }
  } else if (fs.existsSync(worktreeRoot)) {
    fs.rmSync(worktreeRoot, { recursive: true, force: true });
    removed = true;
  }

  return {
    ok: removed || !fs.existsSync(worktreeRoot),
    worktreeRoot,
    branchName: info.branchName || '',
    branchDeleted: Boolean(deleteBranch && info.branchName),
  };
}

export function listIsolatedWorktrees(stateDir) {
  const baseDir = resolveWorktreesBaseDir(stateDir);
  if (!fs.existsSync(baseDir)) return [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const list = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const wtRoot = path.join(baseDir, ent.name);
    let branch = '';
    try {
      branch = runGit(wtRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    } catch {
      branch = '';
    }
    let mtime = '';
    try {
      mtime = fs.statSync(wtRoot).mtime.toISOString();
    } catch { /* ignore */ }
    list.push({
      id: ent.name,
      worktreeRoot: wtRoot,
      branchName: branch,
      updatedAt: mtime,
    });
  }
  return list;
}

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { globToRegExp } from './safety-guard.js';

const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.parcel-cache',
  '.pnpm-store',
  'coverage',
  'vendor',
  'dist',
  'build',
  'out',
  'bin',
  'obj',
  'target',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.venv',
  'venv',
  '.cache',
]);

const BLOBS_DIR_NAME = '_blobs';
const DEFAULT_IGNORE_FILES = [
  '*.log',
  '*.tmp',
  '.DS_Store',
  'Thumbs.db',
];
const MAX_SCAN_FILES = 1500;
const MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_DIFF_FILE_BYTES = 256 * 1024;

function runGit(cwd, args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
}

function isGitRepo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  try {
    const out = runGit(cwd, ['rev-parse', '--is-inside-work-tree']).trim();
    return out === 'true';
  } catch {
    return false;
  }
}

function getGitTopLevel(cwd) {
  try {
    return path.resolve(runGit(cwd, ['rev-parse', '--show-toplevel']).trim());
  } catch {
    return path.resolve(cwd);
  }
}

function normalizeRelPath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
}

function isSafeRelativePath(rel) {
  const norm = normalizeRelPath(rel);
  if (!norm || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return false;
  const parts = norm.split('/');
  return !parts.includes('..');
}

function toCwdRelative(repoRel, relPrefix) {
  const norm = normalizeRelPath(repoRel);
  if (!relPrefix) return norm;
  if (norm === relPrefix) return '';
  if (norm.startsWith(`${relPrefix}/`)) return norm.slice(relPrefix.length + 1);
  return null;
}

function toRepoRelative(cwdRel, relPrefix) {
  const norm = normalizeRelPath(cwdRel);
  if (!relPrefix) return norm;
  return norm ? `${relPrefix}/${norm}` : relPrefix;
}

function hashFile(filePath) {
  const h = createHash('sha1');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

function isLikelyBinary(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function loadDshIgnoreMatchers(rootDir) {
  const patterns = [...DEFAULT_IGNORE_FILES];
  const ignoreFile = path.join(rootDir, '.dshignore');
  if (fs.existsSync(ignoreFile)) {
    try {
      const text = fs.readFileSync(ignoreFile, 'utf8');
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        patterns.push(line);
        if (patterns.length >= 200) break;
      }
    } catch {
      // ignore unreadable .dshignore
    }
  }
  return patterns.map((p) => globToRegExp(p)).filter(Boolean);
}

function isIgnoredByMatchers(relPath, matchers) {
  for (const re of matchers) {
    if (re.test(relPath)) return true;
  }
  return false;
}

function getBlobPath(checkpointsDir, sha1) {
  return path.join(checkpointsDir, BLOBS_DIR_NAME, sha1.slice(0, 2), sha1);
}

function storeDedupBlob(checkpointsDir, srcPath, sha1) {
  const hash = sha1 || hashFile(srcPath);
  const dst = getBlobPath(checkpointsDir, hash);
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(srcPath, dst);
    return { sha1: hash, deduplicated: false };
  }
  return { sha1: hash, deduplicated: true };
}

function resolveSnapshotBackupFile(checkpointsDir, sessionId, meta, rel) {
  const sha1 = meta?.blobs?.[rel];
  if (sha1 && /^[0-9a-f]{40}$/i.test(sha1)) {
    const blobPath = getBlobPath(checkpointsDir, sha1);
    if (fs.existsSync(blobPath)) return blobPath;
  }
  return path.join(checkpointsDir, sessionId, 'files', rel);
}

function scanDirectoryManifest(rootDir) {
  const files = {};
  let count = 0;
  let truncated = false;
  let ignoredCount = 0;
  const ignoreMatchers = loadDshIgnoreMatchers(rootDir);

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
      if (isIgnoredByMatchers(childRel, ignoreMatchers)) {
        ignoredCount += 1;
        continue;
      }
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
  return { files, truncated, ignoredCount };
}

function parseGitStatusPorcelain(output) {
  const added = [];
  const modified = [];
  const deleted = [];
  if (!output) return { added, modified, deleted };
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const code = rawLine.slice(0, 2);
    let file = rawLine.slice(3).trim();
    if (file.includes(' -> ')) {
      file = file.split(' -> ').pop().trim();
    }
    file = normalizeRelPath(file);
    if (!file) continue;
    if (code === '??' || code.includes('A')) added.push(file);
    else if (code.includes('D')) deleted.push(file);
    else modified.push(file);
  }
  return { added, modified, deleted };
}

function listTrackedFilesAtRef(gitRoot, ref, pathspec = '.') {
  try {
    const out = runGit(gitRoot, ['ls-tree', '-r', '--name-only', ref, '--', pathspec]);
    return new Set(out ? out.split(/\r?\n/).map(normalizeRelPath).filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

/**
 * Create a non-destructive pre-task checkpoint for `cwd`.
 * - Git repos: records HEAD + `git stash create` tree + gitRoot/relPrefix + pre-existing untracked files.
 * - Non-Git dirs: records file manifest and backs up small files (<= 25MB total) into `checkpointsDir/<sessionId>/files`.
 */
export function createCheckpoint(cwd, sessionId, checkpointsDir) {
  if (!cwd || !fs.existsSync(cwd)) {
    return null;
  }
  const cpDir = path.join(checkpointsDir, sessionId);
  fs.mkdirSync(cpDir, { recursive: true });
  const createdAt = new Date().toISOString();
  const absCwd = path.resolve(cwd);

  if (isGitRepo(absCwd)) {
    const gitRoot = getGitTopLevel(absCwd);
    const relPrefix = normalizeRelPath(path.relative(gitRoot, absCwd));
    let head = '';
    try {
      head = runGit(gitRoot, ['rev-parse', 'HEAD']).trim();
    } catch {
      head = '';
    }
    let stashTree = '';
    try {
      stashTree = runGit(gitRoot, ['stash', 'create']).trim();
    } catch {
      stashTree = '';
    }
    let preUntracked = [];
    try {
      const u = runGit(absCwd, ['ls-files', '--others', '--exclude-standard']);
      preUntracked = u ? u.split(/\r?\n/).map(normalizeRelPath).filter(Boolean) : [];
    } catch {
      preUntracked = [];
    }
    const baseRef = stashTree || head;
    const meta = {
      kind: 'git',
      cwd: absCwd,
      gitRoot,
      relPrefix,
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
      backupComplete: true,
    };
  }

  // Non-git folder: manifest + content-hash deduplicated blob backup (respects .dshignore)
  const manifest = scanDirectoryManifest(absCwd);
  let copiedBytes = 0;
  let uniqueBytes = 0;
  let dedupSavedBytes = 0;
  let backupComplete = !manifest.truncated;
  const unbackedFiles = [];
  const blobs = {};

  for (const [rel, info] of Object.entries(manifest.files)) {
    if (info.size > MAX_SNAPSHOT_FILE_BYTES || copiedBytes + info.size > MAX_SNAPSHOT_TOTAL_BYTES) {
      backupComplete = false;
      unbackedFiles.push(rel);
      continue;
    }
    const src = path.join(absCwd, rel);
    try {
      const stored = storeDedupBlob(checkpointsDir, src, info.sha1);
      blobs[rel] = stored.sha1;
      copiedBytes += info.size;
      if (stored.deduplicated) dedupSavedBytes += info.size;
      else uniqueBytes += info.size;
    } catch {
      backupComplete = false;
      unbackedFiles.push(rel);
    }
  }

  const meta = {
    kind: 'snapshot',
    dedupMode: 'blobs',
    cwd: absCwd,
    sessionId,
    createdAt,
    fileCount: Object.keys(manifest.files).length,
    ignoredCount: manifest.ignoredCount || 0,
    copiedBytes,
    uniqueBytes,
    dedupSavedBytes,
    backupComplete,
    truncatedScan: manifest.truncated,
    unbackedFiles: unbackedFiles.slice(0, 100),
    blobs,
    manifest: manifest.files,
    rolledBackAt: null,
  };
  fs.writeFileSync(path.join(cpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return {
    kind: 'snapshot',
    dedupMode: 'blobs',
    createdAt,
    fileCount: meta.fileCount,
    ignoredCount: meta.ignoredCount,
    copiedBytes,
    uniqueBytes,
    dedupSavedBytes,
    backupComplete,
    partialWarning: backupComplete ? '' : '目录文件超过快照限额（>1500 文件或 >25MB），回滚仅能恢复已备份文件',
    canRollback: true,
  };
}

export function loadCheckpointMeta(sessionId, checkpointsDir) {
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
 * Returned file paths are always relative to `targetCwd`.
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
      const gitRoot = meta?.gitRoot || getGitTopLevel(targetCwd);
      const relPrefix = typeof meta?.relPrefix === 'string'
        ? meta.relPrefix
        : normalizeRelPath(path.relative(gitRoot, path.resolve(targetCwd)));
      const pathspec = relPrefix || '.';
      const baseRef = meta?.baseRef || 'HEAD';

      let diffNameStatus = '';
      try {
        diffNameStatus = runGit(gitRoot, ['diff', '--name-status', baseRef, '--', pathspec]);
      } catch {
        diffNameStatus = '';
      }

      const added = [];
      const modified = [];
      const deleted = [];
      for (const line of diffNameStatus.split(/\r?\n/)) {
        if (!line) continue;
        const parts = line.split('\t');
        const st = parts[0] || '';
        const repoFile = (st.startsWith('R') || st.startsWith('C'))
          ? parts[2] || parts[1] || ''
          : parts.slice(1).join('\t');
        const cwdFile = toCwdRelative(repoFile, relPrefix);
        if (!cwdFile) continue;
        if (st.startsWith('A')) added.push(cwdFile);
        else if (st.startsWith('D')) deleted.push(cwdFile);
        else modified.push(cwdFile);
      }

      // Include newly created untracked files since checkpoint
      let curUntracked = [];
      try {
        const u = runGit(targetCwd, ['ls-files', '--others', '--exclude-standard']);
        curUntracked = u ? u.split(/\r?\n/).map(normalizeRelPath).filter(Boolean) : [];
      } catch {
        curUntracked = [];
      }
      const preSet = new Set((meta?.preUntracked || []).map(normalizeRelPath));
      for (const f of curUntracked) {
        if (!preSet.has(f) && !added.includes(f)) {
          added.push(f);
        }
      }

      let diffStat = '';
      try {
        diffStat = runGit(gitRoot, ['diff', '--stat', baseRef, '--', pathspec]);
      } catch {
        diffStat = '';
      }

      // Fallback to porcelain if no HEAD yet (empty git repo)
      if (!meta?.baseRef && added.length === 0 && modified.length === 0 && deleted.length === 0) {
        const por = parseGitStatusPorcelain(runGit(gitRoot, ['status', '--porcelain', '--', pathspec]));
        for (const f of por.added) {
          const cf = toCwdRelative(f, relPrefix);
          if (cf) added.push(cf);
        }
        for (const f of por.modified) {
          const cf = toCwdRelative(f, relPrefix);
          if (cf) modified.push(cf);
        }
        for (const f of por.deleted) {
          const cf = toCwdRelative(f, relPrefix);
          if (cf) deleted.push(cf);
        }
      }

      return {
        available: true,
        kind: 'git',
        cwd: targetCwd,
        gitRoot,
        relPrefix,
        canRollback: Boolean(meta?.baseRef),
        backupComplete: true,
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
      backupComplete: meta.backupComplete !== false,
      partialRollback: meta.backupComplete === false,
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

function computeMyersDiffOps(midA, midB, offsetA, offsetB) {
  const n = midA.length;
  const m = midB.length;
  const max = n + m;
  const offset = max;
  const trace = [];
  let v = new Int32Array(2 * max + 1);

  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    let found = false;
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && midA[x] === midB[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
    if (found) break;
  }

  // Backtrack edit script in reverse
  const revOps = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const vd = trace[d];
    const k = x - y;
    let prevK;
    if (k === -d || (k !== d && vd[offset + k - 1] < vd[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = vd[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      revOps.push({ type: 'eq', line: midA[x], aIdx: offsetA + x, bIdx: offsetB + y });
    }
    if (d > 0) {
      if (x === prevX) {
        y -= 1;
        revOps.push({ type: 'add', line: midB[y], aIdx: offsetA + x, bIdx: offsetB + y });
      } else {
        x -= 1;
        revOps.push({ type: 'del', line: midA[x], aIdx: offsetA + x, bIdx: offsetB + y });
      }
    }
  }
  revOps.reverse();
  return revOps;
}

function truncateAtLineBoundary(text, maxChars) {
  if (text.length <= maxChars) return { text, truncated: false };
  let cut = maxChars;
  if (cut > 0) {
    const prev = text.charCodeAt(cut - 1);
    if (prev >= 0xD800 && prev <= 0xDBFF) cut -= 1;
  }
  const lastNl = text.lastIndexOf('\n', cut);
  if (lastNl >= Math.floor(maxChars * 0.5)) {
    cut = lastNl;
  }
  return { text: text.slice(0, cut), truncated: true };
}

export function buildSimpleUnifiedDiff(relPath, beforeText, afterText) {
  const CONTEXT = 3;
  const a = beforeText === null ? [] : beforeText.replace(/\r\n/g, '\n').split('\n');
  const b = afterText === null ? [] : afterText.replace(/\r\n/g, '\n').split('\n');

  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    `--- ${beforeText === null ? '/dev/null' : `a/${relPath}`}`,
    `+++ ${afterText === null ? '/dev/null' : `b/${relPath}`}`,
  ];

  if (beforeText === null) {
    const preview = b.slice(0, 120);
    const lines = preview.map((l) => `+${l}`);
    if (b.length > 120) lines.push(`+... (${b.length - 120} more lines truncated)`);
    return [...header, `@@ -0,0 +1,${preview.length} @@`, ...lines].join('\n');
  }
  if (afterText === null) {
    const preview = a.slice(0, 80);
    const lines = preview.map((l) => `-${l}`);
    if (a.length > 80) lines.push(`-... (${a.length - 80} more lines truncated)`);
    return [...header, `@@ -1,${preview.length} +0,0 @@`, ...lines].join('\n');
  }

  // Trim common prefix & suffix for fast diffing
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  if (start > endA && start > endB) return '';

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  // Fallback to single hunk only for very large diffs / files (> 2000 lines)
  if (a.length > 2000 || b.length > 2000 || midA.length + midB.length > 2000) {
    const ctxStart = Math.max(0, start - CONTEXT);
    const ctxEndA = Math.min(a.length - 1, endA + CONTEXT);
    const ctxEndB = Math.min(b.length - 1, endB + CONTEXT);
    const hunkLines = [];
    for (let i = ctxStart; i < start; i += 1) hunkLines.push(` ${a[i]}`);
    for (const l of midA.slice(0, 100)) hunkLines.push(`-${l}`);
    if (midA.length > 100) hunkLines.push(`-... (${midA.length - 100} removed lines omitted)`);
    for (const l of midB.slice(0, 100)) hunkLines.push(`+${l}`);
    if (midB.length > 100) hunkLines.push(`+... (${midB.length - 100} added lines omitted)`);
    for (let i = endA + 1; i <= ctxEndA; i += 1) hunkLines.push(` ${a[i]}`);
    return [
      ...header,
      `@@ -${ctxStart + 1},${ctxEndA - ctxStart + 1} +${ctxStart + 1},${ctxEndB - ctxStart + 1} @@`,
      ...hunkLines,
    ].join('\n');
  }

  const allOps = [];
  for (let i = 0; i < start; i += 1) {
    allOps.push({ type: 'eq', line: a[i], aIdx: i, bIdx: i });
  }
  const midOps = computeMyersDiffOps(midA, midB, start, start);
  for (const op of midOps) allOps.push(op);
  for (let i = endA + 1; i < a.length; i += 1) {
    allOps.push({ type: 'eq', line: a[i], aIdx: i, bIdx: endB + 1 + (i - (endA + 1)) });
  }

  // Group changed regions with `CONTEXT` lines of context (merge when gap <= 2 * CONTEXT)
  const changeIndices = [];
  for (let i = 0; i < allOps.length; i += 1) {
    if (allOps[i].type !== 'eq') changeIndices.push(i);
  }
  if (changeIndices.length === 0) return '';

  const groups = [];
  let gStart = Math.max(0, changeIndices[0] - CONTEXT);
  let gEnd = Math.min(allOps.length - 1, changeIndices[0] + CONTEXT);
  for (let i = 1; i < changeIndices.length; i += 1) {
    const nextStart = Math.max(0, changeIndices[i] - CONTEXT);
    const nextEnd = Math.min(allOps.length - 1, changeIndices[i] + CONTEXT);
    if (nextStart <= gEnd + 1) {
      gEnd = nextEnd;
    } else {
      groups.push([gStart, gEnd]);
      gStart = nextStart;
      gEnd = nextEnd;
    }
  }
  groups.push([gStart, gEnd]);

  const out = [...header];
  for (const [s, e] of groups) {
    const slice = allOps.slice(s, e + 1);
    const aCount = slice.filter((o) => o.type !== 'add').length;
    const bCount = slice.filter((o) => o.type !== 'del').length;
    const firstOp = slice[0];
    const aStart = aCount === 0 ? firstOp.aIdx : firstOp.aIdx + 1;
    const bStart = bCount === 0 ? firstOp.bIdx : firstOp.bIdx + 1;
    out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const op of slice) {
      const prefix = op.type === 'del' ? '-' : (op.type === 'add' ? '+' : ' ');
      out.push(`${prefix}${op.line}`);
    }
  }
  return out.join('\n');
}

function readTextPreview(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { exists: false, text: null, binary: false, tooLarge: false };
    const st = fs.statSync(filePath);
    if (!st.isFile()) return { exists: false, text: null, binary: false, tooLarge: false };
    if (st.size > MAX_DIFF_FILE_BYTES) {
      return { exists: true, text: null, binary: false, tooLarge: true, size: st.size };
    }
    const buf = fs.readFileSync(filePath);
    if (isLikelyBinary(buf)) {
      return { exists: true, text: null, binary: true, tooLarge: false, size: st.size };
    }
    return { exists: true, text: buf.toString('utf8'), binary: false, tooLarge: false, size: st.size };
  } catch {
    return { exists: false, text: null, binary: false, tooLarge: false };
  }
}

/**
 * Compute truncation-safe unified diff text for review by external AI or panel UI.
 * Supports filtering by `files` (relative to task `cwd`).
 */
export function computeUnifiedDiff(cwd, sessionId, checkpointsDir, options = {}) {
  const maxChars = Math.min(Math.max(Number(options?.maxChars) || 16000, 1000), 64000);
  const filterFiles = Array.isArray(options?.files)
    ? options.files.map(normalizeRelPath).filter(isSafeRelativePath)
    : [];
  const filterSet = filterFiles.length > 0 ? new Set(filterFiles) : null;

  const changes = computeChanges(cwd, sessionId, checkpointsDir);
  if (!changes.available) {
    return {
      available: false,
      reason: changes.reason || 'No changes available',
      diff: '',
      truncated: false,
      files: [],
    };
  }

  const meta = loadCheckpointMeta(sessionId, checkpointsDir);
  const targetCwd = changes.cwd;
  const allChanged = [...changes.added, ...changes.modified, ...changes.deleted];
  const selected = filterSet ? allChanged.filter((f) => filterSet.has(f)) : allChanged;

  if (selected.length === 0) {
    return {
      available: true,
      kind: changes.kind,
      cwd: targetCwd,
      files: [],
      diff: '',
      truncated: false,
    };
  }

  const chunks = [];

  if (changes.kind === 'git') {
    const gitRoot = changes.gitRoot || getGitTopLevel(targetCwd);
    const relPrefix = changes.relPrefix || '';
    const baseRef = meta?.baseRef || 'HEAD';

    // 1. Tracked / modified / deleted / staged-added files via chunked `git diff` (<= 40 files per invocation)
    const repoPaths = selected.map((f) => toRepoRelative(f, relPrefix));
    const GIT_DIFF_CHUNK_SIZE = 40;
    for (let i = 0; i < repoPaths.length; i += GIT_DIFF_CHUNK_SIZE) {
      const pathChunk = repoPaths.slice(i, i + GIT_DIFF_CHUNK_SIZE);
      try {
        const gitDiff = runGit(gitRoot, ['diff', '--unified=3', baseRef, '--', ...pathChunk]);
        if (gitDiff) chunks.push(gitDiff);
      } catch {
        // ignore if empty repo without HEAD
      }
    }

    // 2. Untracked new files preview
    let curUntracked = [];
    try {
      const u = runGit(targetCwd, ['ls-files', '--others', '--exclude-standard']);
      curUntracked = u ? u.split(/\r?\n/).map(normalizeRelPath).filter(Boolean) : [];
    } catch {
      curUntracked = [];
    }
    const untrackedSet = new Set(curUntracked);
    for (const rel of selected) {
      if (!untrackedSet.has(rel)) continue;
      const info = readTextPreview(path.join(targetCwd, rel));
      if (info.binary) {
        chunks.push(`diff --git a/${rel} b/${rel}\nnew file (binary, ${info.size} bytes)`);
      } else if (info.tooLarge) {
        chunks.push(`diff --git a/${rel} b/${rel}\nnew file (too large to inline: ${info.size} bytes)`);
      } else if (info.exists) {
        chunks.push(buildSimpleUnifiedDiff(rel, null, info.text));
      }
    }
  } else {
    for (const rel of selected) {
      const before = readTextPreview(resolveSnapshotBackupFile(checkpointsDir, sessionId, meta, rel));
      const after = readTextPreview(path.join(targetCwd, rel));
      if (before.binary || after.binary) {
        chunks.push(`diff --git a/${rel} b/${rel}\nBinary files differ`);
        continue;
      }
      if (before.tooLarge || after.tooLarge) {
        chunks.push(`diff --git a/${rel} b/${rel}\nFile too large to inline diff`);
        continue;
      }
      const d = buildSimpleUnifiedDiff(rel, before.exists ? before.text : null, after.exists ? after.text : null);
      if (d) chunks.push(d);
    }
  }

  let combined = chunks.filter(Boolean).join('\n\n');
  let truncated = false;
  if (combined.length > maxChars) {
    const sliced = truncateAtLineBoundary(combined, maxChars);
    combined = `${sliced.text}\n\n... [diff truncated at ${maxChars} chars; pass specific files[] to inspect more]`;
    truncated = true;
  }

  return {
    available: true,
    kind: changes.kind,
    cwd: targetCwd,
    files: selected,
    diff: combined,
    truncated,
  };
}

function restoreGitTrackedFiles(gitRoot, baseRef, repoPaths) {
  if (repoPaths.length === 0) return;
  try {
    // `git restore --worktree` restores working tree without polluting staging index
    runGit(gitRoot, ['restore', `--source=${baseRef}`, '--worktree', '--', ...repoPaths]);
  } catch {
    // Fallback for older Git versions (< 2.23)
    runGit(gitRoot, ['checkout', baseRef, '--', ...repoPaths]);
    try {
      runGit(gitRoot, ['reset', 'HEAD', '--', ...repoPaths]);
    } catch {
      // ignore if HEAD doesn't exist yet
    }
  }
}

/**
 * Roll back a task's working directory (or specific `files[]`) to its pre-task checkpoint.
 * Only called on explicit user or tool request.
 */
export function rollbackCheckpoint(sessionId, checkpointsDir, options = {}) {
  const meta = loadCheckpointMeta(sessionId, checkpointsDir);
  if (!meta) {
    throw Object.assign(new Error(`No checkpoint found for session "${sessionId}"`), { statusCode: 404 });
  }
  const cwd = meta.cwd;
  if (!cwd || !fs.existsSync(cwd)) {
    throw Object.assign(new Error(`Checkpoint directory no longer exists: ${cwd}`), { statusCode: 404 });
  }

  const rawFiles = Array.isArray(options?.files) ? options.files : [];
  const requestedFiles = rawFiles.map(normalizeRelPath).filter(Boolean);
  for (const f of requestedFiles) {
    if (!isSafeRelativePath(f)) {
      throw Object.assign(new Error(`Invalid relative file path for rollback: "${f}"`), { statusCode: 400 });
    }
  }
  const selective = requestedFiles.length > 0;
  const filterSet = selective ? new Set(requestedFiles) : null;

  const changesBefore = computeChanges(cwd, sessionId, checkpointsDir);

  if (meta.kind === 'git') {
    if (!meta.baseRef) {
      throw Object.assign(new Error('Git checkpoint has no base commit to restore from'), { statusCode: 400 });
    }
    const gitRoot = meta.gitRoot || getGitTopLevel(cwd);
    const relPrefix = typeof meta.relPrefix === 'string'
      ? meta.relPrefix
      : normalizeRelPath(path.relative(gitRoot, path.resolve(cwd)));
    const pathspec = relPrefix || '.';
    const trackedAtBase = listTrackedFilesAtRef(gitRoot, meta.baseRef, pathspec);

    const targetModifiedOrDeleted = [...changesBefore.modified, ...changesBefore.deleted]
      .filter((f) => !filterSet || filterSet.has(f));
    const targetAdded = [...changesBefore.added]
      .filter((f) => !filterSet || filterSet.has(f));

    // Also handle any explicitly requested file that existed at baseRef
    const toRestoreRepoPaths = [];
    for (const rel of targetModifiedOrDeleted) {
      const repoPath = toRepoRelative(rel, relPrefix);
      if (trackedAtBase.has(repoPath)) toRestoreRepoPaths.push(repoPath);
    }
    if (selective) {
      for (const rel of requestedFiles) {
        const repoPath = toRepoRelative(rel, relPrefix);
        if (trackedAtBase.has(repoPath) && !toRestoreRepoPaths.includes(repoPath)) {
          toRestoreRepoPaths.push(repoPath);
        }
      }
    }

    if (toRestoreRepoPaths.length > 0) {
      restoreGitTrackedFiles(gitRoot, meta.baseRef, toRestoreRepoPaths);
    } else if (!selective && (changesBefore.modified.length > 0 || changesBefore.deleted.length > 0)) {
      restoreGitTrackedFiles(gitRoot, meta.baseRef, [pathspec]);
    }

    // Remove newly created files (both untracked AND newly staged files not in baseRef)
    const preSet = new Set((meta.preUntracked || []).map(normalizeRelPath));
    const removedNewFiles = [];
    for (const rel of targetAdded) {
      if (preSet.has(rel)) continue;
      const repoPath = toRepoRelative(rel, relPrefix);
      if (trackedAtBase.has(repoPath)) continue;
      // If DSH staged the newly added file, unstage it first
      try {
        runGit(gitRoot, ['reset', 'HEAD', '--', repoPath]);
      } catch {
        // ignore if not staged
      }
      const full = path.join(cwd, rel);
      try {
        if (fs.existsSync(full)) {
          fs.rmSync(full, { recursive: true, force: true });
          removedNewFiles.push(rel);
        }
      } catch {
        // ignore
      }
    }

    if (!selective) {
      meta.rolledBackAt = new Date().toISOString();
    } else {
      meta.lastSelectiveRollbackAt = new Date().toISOString();
    }
    fs.writeFileSync(path.join(checkpointsDir, sessionId, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return {
      ok: true,
      kind: 'git',
      selective,
      cwd,
      restoredFrom: meta.baseRef.slice(0, 12),
      revertedFiles: toRestoreRepoPaths.length,
      removedNewFiles: removedNewFiles.length,
      filesAffected: [...toRestoreRepoPaths.map((rp) => toCwdRelative(rp, relPrefix) || rp), ...removedNewFiles],
    };
  }

  if (meta.kind === 'snapshot') {
    let restoredCount = 0;
    let removedCount = 0;
    const skippedUnbacked = [];
    const skippedNewFiles = [];
    const filesAffected = [];

    const isPartialBackup = meta.backupComplete === false
      || meta.truncatedScan === true
      || meta.partial === true
      || (Array.isArray(meta.unbackedFiles) && meta.unbackedFiles.length > 0);
    const safeDeleteList = Array.isArray(options?.safeDeleteFiles)
      ? options.safeDeleteFiles
      : (Array.isArray(meta.safeDeleteFiles) ? meta.safeDeleteFiles : []);
    const safeDeleteSet = new Set(safeDeleteList.map(normalizeRelPath).filter(Boolean));

    const targetAdded = changesBefore.added.filter((f) => !filterSet || filterSet.has(f));
    const targetRestore = [...changesBefore.modified, ...changesBefore.deleted]
      .filter((f) => !filterSet || filterSet.has(f));

    for (const rel of targetAdded) {
      if (isPartialBackup && !safeDeleteSet.has(rel)) {
        skippedNewFiles.push(rel);
        continue;
      }
      const full = path.join(cwd, rel);
      try {
        fs.rmSync(full, { recursive: true, force: true });
        removedCount += 1;
        filesAffected.push(rel);
      } catch {
        // ignore
      }
    }

    for (const rel of targetRestore) {
      const src = resolveSnapshotBackupFile(checkpointsDir, sessionId, meta, rel);
      const dst = path.join(cwd, rel);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        restoredCount += 1;
        filesAffected.push(rel);
      } else {
        skippedUnbacked.push(rel);
      }
    }

    const partialRollback = isPartialBackup || skippedUnbacked.length > 0 || skippedNewFiles.length > 0;

    if (!selective) {
      meta.rolledBackAt = new Date().toISOString();
    } else {
      meta.lastSelectiveRollbackAt = new Date().toISOString();
    }
    fs.writeFileSync(path.join(checkpointsDir, sessionId, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return {
      ok: true,
      kind: 'snapshot',
      selective,
      cwd,
      backupComplete: meta.backupComplete !== false,
      partialRollback,
      restoredFiles: restoredCount,
      removedNewFiles: removedCount,
      skippedUnbacked,
      skippedNewFiles,
      filesAffected,
    };
  }

  throw Object.assign(new Error(`Unsupported checkpoint kind: ${meta.kind}`), { statusCode: 400 });
}

function computeDirSize(dirPath) {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name);
      if (ent.isDirectory()) {
        total += computeDirSize(full);
      } else if (ent.isFile()) {
        try { total += fs.statSync(full).size; } catch { /* ignore */ }
      }
    }
  } catch {
    // ignore
  }
  return total;
}

function gcUnreferencedBlobs(checkpointsDir) {
  const blobsRoot = path.join(checkpointsDir, BLOBS_DIR_NAME);
  if (!fs.existsSync(blobsRoot)) return { removedBlobs: 0, freedBlobBytes: 0 };
  const referenced = new Set();
  try {
    const entries = fs.readdirSync(checkpointsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name === BLOBS_DIR_NAME) continue;
      const meta = loadCheckpointMeta(ent.name, checkpointsDir);
      if (meta?.blobs && typeof meta.blobs === 'object') {
        for (const sha of Object.values(meta.blobs)) {
          if (typeof sha === 'string' && sha) referenced.add(sha);
        }
      }
    }
  } catch {
    return { removedBlobs: 0, freedBlobBytes: 0 };
  }

  let removedBlobs = 0;
  let freedBlobBytes = 0;
  try {
    for (const sub of fs.readdirSync(blobsRoot, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const subDir = path.join(blobsRoot, sub.name);
      for (const f of fs.readdirSync(subDir, { withFileTypes: true })) {
        if (!f.isFile()) continue;
        if (referenced.has(f.name)) continue;
        const full = path.join(subDir, f.name);
        try {
          const sz = fs.statSync(full).size;
          fs.rmSync(full, { force: true });
          removedBlobs += 1;
          freedBlobBytes += sz;
        } catch { /* ignore */ }
      }
      try {
        if (fs.readdirSync(subDir).length === 0) fs.rmSync(subDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  } catch {
    // ignore
  }
  return { removedBlobs, freedBlobBytes };
}

export function deleteCheckpoint(sessionId, checkpointsDir, { skipBlobGc = false } = {}) {
  if (!sessionId || !checkpointsDir || sessionId === BLOBS_DIR_NAME) return false;
  const cpDir = path.join(checkpointsDir, sessionId);
  if (!fs.existsSync(cpDir)) return false;
  try {
    fs.rmSync(cpDir, { recursive: true, force: true });
    if (!skipBlobGc) gcUnreferencedBlobs(checkpointsDir);
    return true;
  } catch {
    return false;
  }
}

export function getCheckpointsDiskUsage(checkpointsDir) {
  if (!checkpointsDir || !fs.existsSync(checkpointsDir)) {
    return { count: 0, totalBytes: 0, totalMb: 0, blobsBytes: 0, items: [] };
  }
  const items = [];
  let totalBytes = 0;
  let blobsBytes = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(checkpointsDir, { withFileTypes: true });
  } catch {
    return { count: 0, totalBytes: 0, totalMb: 0, blobsBytes: 0, items: [] };
  }

  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name === BLOBS_DIR_NAME) {
      blobsBytes = computeDirSize(path.join(checkpointsDir, ent.name));
      continue;
    }
    const cpDir = path.join(checkpointsDir, ent.name);
    const bytes = computeDirSize(cpDir);
    const meta = loadCheckpointMeta(ent.name, checkpointsDir);
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(cpDir).mtimeMs; } catch { /* ignore */ }
    const createdAt = meta?.createdAt || new Date(mtimeMs || Date.now()).toISOString();
    totalBytes += bytes;
    items.push({
      sessionId: ent.name,
      kind: meta?.kind || 'unknown',
      dedupMode: meta?.dedupMode || '',
      cwd: meta?.cwd || '',
      createdAt,
      bytes,
    });
  }

  totalBytes += blobsBytes;
  items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return {
    count: items.length,
    totalBytes,
    totalMb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
    blobsBytes,
    items,
  };
}

/**
 * Automatically garbage-collect old checkpoints exceeding `maxCount` or `maxTotalMb`.
 * Never removes checkpoints belonging to `keepSessionIds` (running / active tasks).
 */
export function gcCheckpoints(checkpointsDir, { maxCount = 20, maxTotalMb = 200, keepSessionIds = [] } = {}) {
  const usage = getCheckpointsDiskUsage(checkpointsDir);
  const keepSet = new Set(keepSessionIds || []);
  const maxBytes = Math.max(1, Number(maxTotalMb) || 200) * 1024 * 1024;
  const rawMaxCount = maxCount !== undefined && maxCount !== null && maxCount !== '' ? Number(maxCount) : 20;
  const limitCount = Number.isFinite(rawMaxCount) ? Math.max(0, rawMaxCount) : 20;

  let remainingCount = usage.count;
  let remainingBytes = usage.totalBytes;
  let removedCount = 0;
  let freedBytes = 0;
  const removedSessionIds = [];

  // Oldest first
  const oldestFirst = [...usage.items].reverse();
  for (const item of oldestFirst) {
    if (remainingCount <= limitCount && remainingBytes <= maxBytes) break;
    if (keepSet.has(item.sessionId)) continue;
    if (deleteCheckpoint(item.sessionId, checkpointsDir, { skipBlobGc: true })) {
      removedCount += 1;
      freedBytes += item.bytes;
      remainingCount -= 1;
      remainingBytes = Math.max(0, remainingBytes - item.bytes);
      removedSessionIds.push(item.sessionId);
    }
  }

  const blobGc = removedCount > 0 || remainingBytes > maxBytes
    ? gcUnreferencedBlobs(checkpointsDir)
    : { removedBlobs: 0, freedBlobBytes: 0 };
  if (blobGc.freedBlobBytes > 0) {
    freedBytes += blobGc.freedBlobBytes;
    remainingBytes = Math.max(0, remainingBytes - blobGc.freedBlobBytes);
  }

  return {
    removedCount,
    removedBlobs: blobGc.removedBlobs,
    freedBytes,
    freedMb: Math.round((freedBytes / (1024 * 1024)) * 100) / 100,
    remainingCount,
    remainingBytes,
    remainingMb: Math.round((remainingBytes / (1024 * 1024)) * 100) / 100,
    removedSessionIds,
  };
}

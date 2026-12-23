function normalizePath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

export function normalizeSafetyGlobs(input) {
  if (!input) return [];
  const arr = Array.isArray(input)
    ? input
    : String(input).split(/[,\r\n]+/);
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const g = normalizePath(raw).trim();
    if (!g || seen.has(g)) continue;
    seen.add(g);
    out.push(g);
    if (out.length >= 100) break;
  }
  return out;
}

/**
 * Convert a simplified glob (`**`, `*`, `?`) into a case-insensitive RegExp on POSIX paths.
 * Patterns without `/` match either the full path or the basename.
 */
export function globToRegExp(glob) {
  const norm = normalizePath(glob).trim();
  if (!norm) return null;
  let re = '';
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  if (!norm.includes('/')) {
    return new RegExp(`(?:^|/)${re}$`, 'i');
  }
  if (norm.endsWith('/')) {
    return new RegExp(`^${re}.*$`, 'i');
  }
  return new RegExp(`^${re}(?:/.*)?$`, 'i');
}

export function collectChangedFilesFromSummary(changesSummary) {
  if (!changesSummary || typeof changesSummary !== 'object') return [];
  const set = new Set();
  for (const key of ['added', 'modified', 'deleted']) {
    const list = changesSummary[key];
    if (!Array.isArray(list)) continue;
    for (const f of list) {
      const n = normalizePath(f);
      if (n) set.add(n);
    }
  }
  return Array.from(set);
}

/**
 * Evaluate task changes against forbidden path globs and maxChangedFiles limit.
 */
export function evaluateChangeSafety(changesSummary, {
  enabled = false,
  mode = 'warn',
  blockedPathGlobs = [],
  maxChangedFiles = 0,
} = {}) {
  const safeMode = mode === 'block' ? 'block' : 'warn';
  if (!enabled) {
    return {
      enabled: false,
      mode: safeMode,
      ok: true,
      blocked: false,
      totalChanged: 0,
      blockedFiles: [],
      exceedsMaxFiles: false,
      maxChangedFiles: 0,
      violations: [],
    };
  }

  const files = collectChangedFilesFromSummary(changesSummary);
  const totalChanged = files.length;
  const globs = normalizeSafetyGlobs(blockedPathGlobs);
  const matchers = globs.map((g) => ({ glob: g, re: globToRegExp(g) })).filter((m) => m.re);
  const blockedFiles = [];
  for (const file of files) {
    for (const m of matchers) {
      if (m.re.test(file)) {
        blockedFiles.push({ file, pattern: m.glob });
        break;
      }
    }
  }

  const limit = Math.max(0, Math.floor(Number(maxChangedFiles) || 0));
  const exceedsMaxFiles = limit > 0 && totalChanged > limit;
  const violations = [];
  if (blockedFiles.length > 0) {
    violations.push(`命中禁改路径 (${blockedFiles.length} 个)：${blockedFiles.slice(0, 8).map((x) => `${x.file} [${x.pattern}]`).join('、')}`);
  }
  if (exceedsMaxFiles) {
    violations.push(`改动文件数超限：共改动 ${totalChanged} 个文件（上限 ${limit} 个）`);
  }
  const ok = violations.length === 0;
  return {
    enabled: true,
    mode: safeMode,
    ok,
    blocked: !ok && safeMode === 'block',
    totalChanged,
    blockedFiles,
    exceedsMaxFiles,
    maxChangedFiles: limit,
    violations,
  };
}

export function buildSafetyFailureFollowup(safetyResult) {
  const lines = [
    '【变更安全护栏未通过】请立即修正以下越界或超限改动后再汇报 [[TASK_DONE]]：',
    ...(safetyResult?.violations || []).map((v, i) => `${i + 1}. ${v}`),
  ];
  if (Array.isArray(safetyResult?.blockedFiles) && safetyResult.blockedFiles.length > 0) {
    lines.push('请撤销或恢复上述禁改路径的改动，并在允许的业务代码范围内完成任务。');
  }
  return lines.join('\n');
}

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';

const MAX_OUTPUT_CHARS = 3500;
const HEAD_BUFFER_BYTES = 16 * 1024;
const TAIL_BUFFER_BYTES = 32 * 1024;
const ERROR_BUFFER_BYTES = 12 * 1024;
const PWSH_RETRY_AFTER_MS = 60 * 1000;
const POSIX_CLOSE_WAIT_MS = 1500;

const ERROR_LINE_RE = /error|fail|exception|assert|syntaxerror|typeerror|referenceerror|parsererror|err!|cannot find|not recognized|不是内部或外部命令|failed/i;
const BARE_PS_RE = /(^|\s)(\$env:|\$PS|Get-|Set-|Test-|Write-|Select-|Where-|ForEach-Object|Remove-Item|Copy-Item|New-Item)/i;

let cachedPwshAvailable = null;
let cachedPwshCheckedAt = 0;

function hasPwsh() {
  if (cachedPwshAvailable === true) return true;
  if (process.platform !== 'win32') {
    cachedPwshAvailable = false;
    cachedPwshCheckedAt = Date.now();
    return false;
  }
  const now = Date.now();
  if (cachedPwshAvailable === false && (now - cachedPwshCheckedAt) < PWSH_RETRY_AFTER_MS) {
    return false;
  }
  cachedPwshCheckedAt = now;
  try {
    execFileSync('pwsh.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      windowsHide: true,
      timeout: 3000,
      stdio: 'ignore',
    });
    cachedPwshAvailable = true;
  } catch {
    cachedPwshAvailable = false;
  }
  return cachedPwshAvailable;
}

function startsWithPowerShell(cmd) {
  return /^\s*(?:["']?[^"'\s]*[/\\])?(?:powershell|pwsh)(?:\.exe)?(?:\s|$)/i.test(cmd);
}

/**
 * Split a command string on top-level `&&` / `||` operators outside quotes.
 */
function splitShellChainSegments(cmd) {
  const s = String(cmd || '');
  const segments = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < s.length) {
        current += s[i + 1];
        i += 1;
      } else if (ch === quote) {
        if (quote === "'" && s[i + 1] === "'") {
          current += s[i + 1];
          i += 1;
        } else {
          quote = '';
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if ((ch === '&' && s[i + 1] === '&') || (ch === '|' && s[i + 1] === '|')) {
      const trimmed = current.trim();
      if (trimmed) segments.push(trimmed);
      current = '';
      i += 1;
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) segments.push(tail);
  return segments;
}

/**
 * If `cmd` is a single explicit `powershell/pwsh ... -Command <body...>` invocation
 * (with no trailing `&&` / `||` outside the command string), extract `<body...>`
 * and strip matching outer `'...'` or `"..."` quotes so it can be executed safely
 * via `-EncodedCommand` without `cmd.exe` splitting `|` inside single quotes
 * or outer PowerShell expanding `$vars` inside double quotes.
 * Invocations using `-File` / `-f` cleanly return `null`.
 */
export function extractExplicitPowerShellBody(cmd) {
  const m = String(cmd || '').match(/^\s*(?:["']?[^"'\s]*[/\\])?(?:powershell|pwsh)(?:\.exe)?\s+([\s\S]+)$/i);
  if (!m) return null;
  let rest = m[1].trim();

  // Consume standard flags until -Command / -c (explicitly bail out on -File / -f)
  const flagRe = /^-(?:NoProfile|NoLogo|NonInteractive|Sta|Mta|NoExit)\b\s*/i;
  const flagWithArgRe = /^-(?:ExecutionPolicy|WindowStyle|InputFormat|OutputFormat)\s+\S+\s*/i;
  for (;;) {
    if (flagRe.test(rest)) {
      rest = rest.replace(flagRe, '').trimStart();
    } else if (flagWithArgRe.test(rest)) {
      rest = rest.replace(flagWithArgRe, '').trimStart();
    } else {
      break;
    }
  }

  // Do not unwrap `-File <script.ps1>` invocations as inline command bodies
  if (/^-(?:File|f)(?:\s|$)/i.test(rest)) return null;

  const cmdFlag = rest.match(/^-(?:Command|c)\s+([\s\S]+)$/i);
  if (!cmdFlag) return null;
  const arg = cmdFlag[1].trim();
  if (!arg) return null;

  const first = arg[0];
  if (first === "'" || first === '"') {
    let i = 1;
    let body = '';
    let closed = false;
    while (i < arg.length) {
      const ch = arg[i];
      if (first === "'") {
        if (ch === "'" && arg[i + 1] === "'") {
          body += "'";
          i += 2;
          continue;
        }
        if (ch === "'") {
          closed = true;
          i += 1;
          break;
        }
      } else {
        if (ch === '\\' && arg[i + 1] === '"') {
          body += '"';
          i += 2;
          continue;
        }
        if (ch === '"' && arg[i + 1] === '"') {
          body += '"';
          i += 2;
          continue;
        }
        if (ch === '"') {
          closed = true;
          i += 1;
          break;
        }
      }
      body += ch;
      i += 1;
    }
    if (closed && arg.slice(i).trim() === '') {
      return body;
    }
    return null;
  }

  // Unquoted PowerShell body: only unwrap if there are no cmd.exe chaining operators
  if (/&&|\|\|/.test(arg)) return null;
  return arg;
}

function looksLikeBarePowerShell(cmd) {
  const segments = splitShellChainSegments(cmd);
  if (segments.length === 0) return false;
  if (segments.some((seg) => startsWithPowerShell(seg))) return false;
  if (segments.length === 1) {
    return BARE_PS_RE.test(segments[0]);
  }
  // For chained commands, treat as bare PowerShell only when every segment looks like PowerShell
  // (avoid breaking mixed cmd.exe chains like `echo step1 && node -e "..."`)
  return segments.every((seg) => BARE_PS_RE.test(seg));
}

export function decodeProcessOutput(buf) {
  if (!buf || buf.length === 0) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function decodeBufferSlice(buf, { trimmedStart = false, trimmedEnd = false } = {}) {
  if (!buf || buf.length === 0) return '';
  let view = buf;
  if (trimmedStart) {
    let start = 0;
    while (start < view.length && start < 3 && (view[start] & 0xC0) === 0x80) start += 1;
    if (start > 0) view = view.subarray(start);
  }
  if (trimmedEnd && view.length > 0) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(view);
    } catch {
      // Strip up to 3 trailing bytes of a potentially split UTF-8 character
      for (let drop = 1; drop <= Math.min(3, view.length); drop += 1) {
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(view.subarray(0, view.length - drop));
        } catch { /* keep trying */ }
      }
    }
  }
  return decodeProcessOutput(view);
}

function createSmartBuffer() {
  let headBuf = Buffer.alloc(0);
  let tailBuf = Buffer.alloc(0);
  let totalBytes = 0;
  let headTruncated = false;
  let tailTruncated = false;
  let pendingLineBuf = Buffer.alloc(0);
  const errorLines = [];
  const errorLineSet = new Set();
  let errorBytes = 0;

  const recordLineIfError = (lineBuf) => {
    if (errorBytes >= ERROR_BUFFER_BYTES || !lineBuf || lineBuf.length === 0) return;
    const text = decodeProcessOutput(lineBuf).trim();
    if (!text || !ERROR_LINE_RE.test(text)) return;
    if (errorLineSet.has(text)) return;
    const byteLen = Buffer.byteLength(text, 'utf8') + 1;
    if (errorBytes + byteLen > ERROR_BUFFER_BYTES && errorLines.length > 0) return;
    errorLineSet.add(text);
    errorLines.push(text.slice(0, 1000));
    errorBytes += byteLen;
  };

  const push = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (buf.length === 0) return;
    totalBytes += buf.length;

    // 1. Head buffer (up to HEAD_BUFFER_BYTES)
    if (headBuf.length < HEAD_BUFFER_BYTES) {
      const remain = HEAD_BUFFER_BYTES - headBuf.length;
      const slice = buf.length > remain ? buf.subarray(0, remain) : buf;
      headBuf = headBuf.length ? Buffer.concat([headBuf, slice]) : Buffer.from(slice);
      if (buf.length > remain) headTruncated = true;
    } else {
      headTruncated = true;
    }

    // 2. Tail buffer (rolling last TAIL_BUFFER_BYTES)
    const combinedTail = tailBuf.length ? Buffer.concat([tailBuf, buf]) : buf;
    if (combinedTail.length > TAIL_BUFFER_BYTES) {
      tailBuf = Buffer.from(combinedTail.subarray(combinedTail.length - TAIL_BUFFER_BYTES));
      tailTruncated = true;
    } else {
      tailBuf = Buffer.from(combinedTail);
    }

    // 3. Error-context line capture (up to ERROR_BUFFER_BYTES)
    if (errorBytes < ERROR_BUFFER_BYTES) {
      const lineStream = pendingLineBuf.length ? Buffer.concat([pendingLineBuf, buf]) : buf;
      let start = 0;
      for (let i = 0; i < lineStream.length; i += 1) {
        if (lineStream[i] === 0x0A) {
          recordLineIfError(lineStream.subarray(start, i));
          start = i + 1;
        }
      }
      const rem = lineStream.subarray(start);
      // Guard pendingLineBuf against unbounded single-line output
      pendingLineBuf = rem.length > 4096 ? Buffer.from(rem.subarray(rem.length - 4096)) : Buffer.from(rem);
    }
  };

  const finalize = () => {
    if (pendingLineBuf.length > 0) {
      recordLineIfError(pendingLineBuf);
      pendingLineBuf = Buffer.alloc(0);
    }
    const truncated = totalBytes > TAIL_BUFFER_BYTES;
    return {
      text: truncated
        ? decodeBufferSlice(tailBuf, { trimmedStart: tailTruncated })
        : decodeProcessOutput(tailBuf),
      headText: decodeBufferSlice(headBuf, { trimmedEnd: headTruncated }),
      tailText: decodeBufferSlice(tailBuf, { trimmedStart: tailTruncated }),
      errorLines,
      truncated,
      totalBytes,
    };
  };

  return { push, finalize };
}

function safeSliceEnd(str, maxLen) {
  if (!str || str.length <= maxLen) return str || '';
  if (maxLen <= 0) return '';
  let end = maxLen;
  const code = str.charCodeAt(end - 1);
  if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
  return str.slice(0, end);
}

function safeSliceStart(str, maxLen) {
  if (!str || str.length <= maxLen) return str || '';
  if (maxLen <= 0) return '';
  let start = str.length - maxLen;
  const code = str.charCodeAt(start);
  if (code >= 0xDC00 && code <= 0xDFFF) start += 1;
  return str.slice(start);
}

function collectUniqueErrorLines(texts, seedLines = []) {
  const seen = new Set();
  const lines = [];
  const pushLine = (raw) => {
    const line = String(raw || '').trim();
    if (!line || seen.has(line)) return;
    seen.add(line);
    lines.push(line);
  };
  for (const s of seedLines) pushLine(s);
  for (const t of texts) {
    if (!t) continue;
    for (const l of String(t).split(/\r?\n/)) {
      if (ERROR_LINE_RE.test(l)) pushLine(l);
    }
  }
  return lines;
}

/**
 * Build a surrogate-pair-safe excerpt combining head context, deduplicated key error lines,
 * and tail context within `maxChars`.
 */
export function buildSmartLogExcerpt({
  stdout = '',
  stderr = '',
  stdoutHead = '',
  stderrHead = '',
  errorLines = [],
  extraNote = '',
  maxChars = MAX_OUTPUT_CHARS,
} = {}) {
  const limit = Math.max(200, Number(maxChars) || MAX_OUTPUT_CHARS);
  const fullTail = [String(stdout || '').trim(), String(stderr || '').trim(), String(extraNote || '').trim()]
    .filter(Boolean)
    .join('\n--- stderr ---\n')
    .trim();

  if (!fullTail) return '';
  const hasExplicitHead = Boolean((stdoutHead && stdoutHead.length < stdout.length) || (stderrHead && stderrHead.length < stderr.length));
  if (fullTail.length <= limit && !hasExplicitHead && errorLines.length === 0) {
    return fullTail;
  }
  if (fullTail.length <= limit && errorLines.length === 0 && !extraNote) {
    // Still prefer returning full content when it completely fits within limit
    return fullTail;
  }

  const headSource = [String(stdoutHead || stdout || '').trim(), String(stderrHead || '').trim()]
    .filter(Boolean)
    .join('\n')
    .trim();
  const keyErrors = collectUniqueErrorLines([stdout, stderr], errorLines);

  const errMarker = '\n... [key error lines] ...\n';
  const tailMarker = '\n... [tail] ...\n';
  const headMarker = '[head]\n';

  let headBudget = Math.floor(limit * 0.25);
  let errBudget = keyErrors.length > 0 ? Math.floor(limit * 0.35) : 0;
  let tailBudget = limit - headBudget - errBudget - errMarker.length - tailMarker.length - headMarker.length - 16;

  if (tailBudget < Math.floor(limit * 0.3)) {
    headBudget = Math.floor(limit * 0.18);
    errBudget = keyErrors.length > 0 ? Math.floor(limit * 0.30) : 0;
    tailBudget = Math.max(80, limit - headBudget - errBudget - errMarker.length - tailMarker.length - headMarker.length - 16);
  }

  const parts = [];
  if (headSource && headBudget > 20) {
    parts.push(`${headMarker}${safeSliceEnd(headSource, headBudget)}`);
  }

  if (keyErrors.length > 0 && errBudget > 20) {
    const pickedErr = [];
    let used = 0;
    for (const line of keyErrors) {
      const clipped = line.length > errBudget ? safeSliceEnd(line, errBudget) : line;
      const addLen = pickedErr.length > 0 ? clipped.length + 1 : clipped.length;
      if (used + addLen > errBudget && pickedErr.length > 0) break;
      pickedErr.push(clipped);
      used += addLen;
    }
    if (pickedErr.length > 0) {
      parts.push(`${errMarker.trimStart()}${pickedErr.join('\n')}`);
    }
  }

  const tailRemaining = Math.max(80, limit - parts.join('\n').length - tailMarker.length - 4);
  const tailSlice = safeSliceStart(fullTail, Math.min(tailBudget > tailRemaining ? tailRemaining : Math.max(tailBudget, tailRemaining), fullTail.length));
  if (tailSlice) {
    parts.push(`${tailMarker.trimStart()}${tailSlice}`);
  }

  let out = parts.join('\n').trim();
  if (out.length > limit) {
    out = safeSliceStart(out, limit);
  }
  return out;
}

function killProcessTree(child) {
  if (!child || !child.pid) return null;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 4000,
        stdio: 'ignore',
      });
    } catch {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    return null;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  }
  const killTimer = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
  }, 1200);
  killTimer.unref?.();
  return killTimer;
}

/**
 * Run a silent, non-intrusive verification command (build / lint / test) inside `cwd`.
 * - On Windows:
 *   1) Explicit `powershell ... -Command` commands unwrap cleanly via `-EncodedCommand` when safe,
 *      while `-File` and `&&` mixed chains run via `cmd.exe` (`shell: true`).
 *   2) Bare PowerShell snippets run via `-EncodedCommand` (UTF-16LE Base64) with UTF-8 output encoding.
 *   3) Output buffers keep head (16KB), tail (32KB), and matched error context lines (12KB),
 *      auto-detecting UTF-8 vs Windows CP936/GB18030 to prevent Chinese mojibake.
 * - On timeout, kills the full child process tree and waits briefly on POSIX for `close`.
 */
export function runVerifyCommand(command, cwd, timeoutSec = 120, options = {}) {
  return new Promise((resolve) => {
    const cmd = typeof command === 'string' ? command.trim() : '';
    if (!cmd) {
      return resolve({
        ran: false,
        passed: true,
        exitCode: 0,
        command: '',
        shellUsed: '',
        durationMs: 0,
        outputPreview: '',
      });
    }
    if (!cwd || !fs.existsSync(cwd)) {
      return resolve({
        ran: false,
        passed: false,
        exitCode: -1,
        command: cmd,
        shellUsed: '',
        durationMs: 0,
        outputPreview: `Verify directory does not exist: ${cwd}`,
      });
    }

    const started = Date.now();
    const timeoutMs = Math.min(Math.max(Number(timeoutSec) || 120, 2), 600) * 1000;
    const isWin = process.platform === 'win32';
    let child;
    let shellUsed;

    if (isWin) {
      const unwrappedPs = extractExplicitPowerShellBody(cmd);
      const usePsEncoded = options?.shell === 'powershell' || unwrappedPs !== null || looksLikeBarePowerShell(cmd);
      if (usePsEncoded) {
        const psBody = unwrappedPs !== null ? unwrappedPs : cmd;
        shellUsed = hasPwsh() ? 'pwsh.exe' : 'powershell.exe';
        const wrappedPs = [
          '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
          '$OutputEncoding = [System.Text.Encoding]::UTF8',
          psBody,
        ].join('\n');
        const encoded = Buffer.from(wrappedPs, 'utf16le').toString('base64');
        child = spawn(shellUsed, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
          cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            CI: '1',
            PYTHONIOENCODING: 'utf-8',
          },
        });
      } else {
        shellUsed = process.env.ComSpec || 'cmd.exe';
        child = spawn(cmd, {
          cwd,
          shell: true,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            CI: '1',
            PYTHONIOENCODING: 'utf-8',
          },
        });
      }
    } else {
      shellUsed = '/bin/sh';
      child = spawn('/bin/sh', ['-lc', cmd], {
        cwd,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CI: '1',
          PYTHONIOENCODING: 'utf-8',
        },
      });
    }

    const stdoutSmart = createSmartBuffer();
    const stderrSmart = createSmartBuffer();
    let timedOut = false;
    let settled = false;
    let killTimer = null;
    let closeWaitTimer = null;

    child.stdout?.on('data', (c) => { stdoutSmart.push(c); });
    child.stderr?.on('data', (c) => { stderrSmart.push(c); });

    const finish = (exitCode, extraNote = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (closeWaitTimer) clearTimeout(closeWaitTimer);
      if (killTimer) clearTimeout(killTimer);

      const out = stdoutSmart.finalize();
      const err = stderrSmart.finalize();
      const combinedErrors = [...out.errorLines, ...err.errorLines];
      const outputPreview = buildSmartLogExcerpt({
        stdout: out.text,
        stderr: err.text,
        stdoutHead: out.truncated ? out.headText : '',
        stderrHead: err.truncated ? err.headText : '',
        errorLines: out.truncated || err.truncated ? combinedErrors : [],
        extraNote,
        maxChars: MAX_OUTPUT_CHARS,
      });

      resolve({
        ran: true,
        passed: !timedOut && exitCode === 0,
        timedOut,
        exitCode: typeof exitCode === 'number' ? exitCode : -1,
        command: cmd,
        shellUsed,
        durationMs: Date.now() - started,
        outputPreview,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      const note = `Verification command timed out after ${Math.round(timeoutMs / 1000)}s`;
      killTimer = killProcessTree(child);
      if (process.platform !== 'win32' && child.exitCode === null && child.signalCode === null) {
        // Wait up to 1.5s for child `close` so zombie processes do not linger
        closeWaitTimer = setTimeout(() => finish(-1, note), POSIX_CLOSE_WAIT_MS);
        closeWaitTimer.unref?.();
        return;
      }
      finish(-1, note);
    }, timeoutMs);

    child.on('error', (err) => finish(-1, `Spawn error: ${String(err)}`));
    child.on('close', (code) => {
      if (timedOut) {
        finish(-1, `Verification command timed out after ${Math.round(timeoutMs / 1000)}s`);
      } else {
        finish(code ?? -1);
      }
    });
  });
}

export function buildVerifyFailureFollowup(verifyResult, attempt, maxRetries) {
  const excerpt = verifyResult?.outputPreview
    ? buildSmartLogExcerpt({ stdout: verifyResult.outputPreview, maxChars: MAX_OUTPUT_CHARS })
    : '';
  return [
    `【指挥中心自动验收门禁未通过（第 ${attempt}/${maxRetries} 次自动打回）】`,
    `验收命令：\`${verifyResult.command}\``,
    `退出码：${verifyResult.exitCode}${verifyResult.timedOut ? '（超时）' : ''}`,
    '',
    '真实运行输出 / 报错日志：',
    '```',
    excerpt || '(无输出)',
    '```',
    '',
    '请直接定位并修复上述报错，确保验收命令可以退出码 0 完整通过，注意严禁抢占用户鼠标、键盘与正常窗口。修好并自测通过后在末尾附上 [[TASK_DONE]]。',
  ].join('\n');
}

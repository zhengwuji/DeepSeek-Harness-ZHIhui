import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';

const MAX_OUTPUT_CHARS = 3500;
const MAX_BUFFER_BYTES = 32 * 1024;

let cachedPwshAvailable = null;

function hasPwsh() {
  if (cachedPwshAvailable !== null) return cachedPwshAvailable;
  if (process.platform !== 'win32') {
    cachedPwshAvailable = false;
    return false;
  }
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
 * If `cmd` is a single explicit `powershell/pwsh ... -Command <body...>` invocation
 * (with no trailing `&&` / `||` outside the command string), extract `<body...>`
 * and strip matching outer `'...'` or `"..."` quotes so it can be executed safely
 * via `-EncodedCommand` without `cmd.exe` splitting `|` inside single quotes
 * or outer PowerShell expanding `$vars` inside double quotes.
 */
export function extractExplicitPowerShellBody(cmd) {
  const m = String(cmd || '').match(/^\s*(?:["']?[^"'\s]*[/\\])?(?:powershell|pwsh)(?:\.exe)?\s+([\s\S]+)$/i);
  if (!m) return null;
  let rest = m[1].trim();

  // Consume standard flags until -Command / -c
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

  const cmdFlag = rest.match(/^-(?:Command|c)\s+([\s\S]+)$/i);
  if (!cmdFlag) return null;
  const arg = cmdFlag[1].trim();
  if (!arg) return null;

  const first = arg[0];
  if (first === "'" || first === '"') {
    // Find the matching closing quote (supporting PowerShell `''` or `\"` escapes)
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
    // Only unwrap if there are no trailing chained commands (e.g. `&& npm test`) after the closing quote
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
  if (startsWithPowerShell(cmd)) return false;
  if (/&&|\|\|/.test(cmd)) return false;
  return /(^|\s)(\$env:|\$PS|Get-|Set-|Test-|Write-|Select-|Where-|ForEach-Object|Remove-Item|Copy-Item|New-Item)/i.test(cmd);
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

function appendBoundedBuffer(prev, chunk) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  const next = prev.length ? Buffer.concat([prev, buf]) : buf;
  if (next.length > MAX_BUFFER_BYTES) {
    return next.subarray(next.length - MAX_BUFFER_BYTES);
  }
  return next;
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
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
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  }
  setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
  }, 1200);
}

/**
 * Run a silent, non-intrusive verification command (build / lint / test) inside `cwd`.
 * - On Windows:
 *   1) Explicit `powershell ...` commands & `&&` chains run via `cmd.exe` (`shell: true`) so
 *      outer PowerShell NEVER interpolates inner `$x`/`$p` variables and `&&` works natively.
 *   2) Bare PowerShell snippets run via `-EncodedCommand` (UTF-16LE Base64) with UTF-8 output encoding.
 *   3) Output buffers auto-detect UTF-8 vs Windows CP936/GB18030 to prevent Chinese mojibake ().
 * - On timeout, kills the full child process tree (`taskkill /T /F` on Windows, process group kill on POSIX).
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
        // `shell: true` passes verbatim cmd.exe /d /s /c args: preserves `$vars` inside `powershell -Command "..."` and supports `&&`.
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

    let stdoutBuf = Buffer.alloc(0);
    let stderrBuf = Buffer.alloc(0);
    let timedOut = false;
    let settled = false;

    child.stdout?.on('data', (c) => { stdoutBuf = appendBoundedBuffer(stdoutBuf, c); });
    child.stderr?.on('data', (c) => { stderrBuf = appendBoundedBuffer(stderrBuf, c); });

    const finish = (exitCode, extraNote = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = decodeProcessOutput(stdoutBuf).trim();
      const stderr = decodeProcessOutput(stderrBuf).trim();
      const combined = [stdout, stderr, extraNote].filter(Boolean).join('\n--- stderr ---\n').trim();
      const outputPreview = combined.length > MAX_OUTPUT_CHARS
        ? `... [truncated]\n${combined.slice(-MAX_OUTPUT_CHARS)}`
        : combined;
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
      killProcessTree(child);
      finish(-1, `Verification command timed out after ${Math.round(timeoutMs / 1000)}s`);
    }, timeoutMs);

    child.on('error', (err) => finish(-1, `Spawn error: ${String(err)}`));
    child.on('close', (code) => finish(code ?? -1));
  });
}

export function buildVerifyFailureFollowup(verifyResult, attempt, maxRetries) {
  return [
    `【指挥中心自动验收门禁未通过（第 ${attempt}/${maxRetries} 次自动打回）】`,
    `验收命令：\`${verifyResult.command}\``,
    `退出码：${verifyResult.exitCode}${verifyResult.timedOut ? '（超时）' : ''}`,
    '',
    '真实运行输出 / 报错日志：',
    '```',
    verifyResult.outputPreview || '(无输出)',
    '```',
    '',
    '请直接定位并修复上述报错，确保验收命令可以退出码 0 完整通过，注意严禁抢占用户鼠标、键盘与正常窗口。修好并自测通过后在末尾附上 [[TASK_DONE]]。',
  ].join('\n');
}

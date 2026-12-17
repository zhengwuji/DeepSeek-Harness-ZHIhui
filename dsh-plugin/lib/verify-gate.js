import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';

const MAX_OUTPUT_CHARS = 3500;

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

function looksLikePowerShell(cmd) {
  return /(^|\s)(\$env:|\$PS|Get-|Set-|Test-|Write-|Select-|Where-|ForEach-Object|Remove-Item|Copy-Item|New-Item)/i.test(cmd);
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
 * - On Windows, defaults to `cmd.exe /d /s /c` so POSIX-style `&&` chains like `npm run build && npm test`
 *   work natively without PowerShell 5.1 syntax errors. Falls back to pwsh/powershell for explicit PS cmdlets.
 * - On timeout, kills the full child process tree (`taskkill /T /F` on Windows, process group kill on POSIX)
 *   so background servers / node / playwright grandchildren never leak as orphans.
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
      const preferPs = options?.shell === 'powershell' || looksLikePowerShell(cmd);
      if (preferPs) {
        shellUsed = hasPwsh() ? 'pwsh.exe' : 'powershell.exe';
        child = spawn(shellUsed, ['-NoProfile', '-NonInteractive', '-Command', cmd], {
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
        // Using `shell: true` lets Node.js pass verbatim cmd.exe /d /s /c arguments so quotes & && work natively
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

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const appendBounded = (prev, chunk) => {
      const next = prev + chunk.toString('utf8');
      if (next.length > MAX_OUTPUT_CHARS * 2) {
        return next.slice(-MAX_OUTPUT_CHARS * 2);
      }
      return next;
    };

    child.stdout?.on('data', (c) => { stdout = appendBounded(stdout, c); });
    child.stderr?.on('data', (c) => { stderr = appendBounded(stderr, c); });

    const finish = (exitCode, extraNote = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const combined = [stdout.trim(), stderr.trim(), extraNote].filter(Boolean).join('\n--- stderr ---\n').trim();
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

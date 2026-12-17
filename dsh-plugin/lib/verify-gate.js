import { spawn } from 'node:child_process';
import fs from 'node:fs';

const MAX_OUTPUT_CHARS = 3500;

/**
 * Run a silent, non-intrusive verification command (build / lint / test) inside `cwd`.
 * Uses `windowsHide: true` and `CI=1` so it never pops a foreground window or steals focus.
 */
export function runVerifyCommand(command, cwd, timeoutSec = 120) {
  return new Promise((resolve) => {
    const cmd = typeof command === 'string' ? command.trim() : '';
    if (!cmd) {
      return resolve({
        ran: false,
        passed: true,
        exitCode: 0,
        command: '',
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
        durationMs: 0,
        outputPreview: `Verify directory does not exist: ${cwd}`,
      });
    }

    const started = Date.now();
    const timeoutMs = Math.min(Math.max(Number(timeoutSec) || 120, 5), 600) * 1000;
    const isWin = process.platform === 'win32';
    const shellBin = isWin ? 'powershell.exe' : '/bin/sh';
    const shellArgs = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', cmd]
      : ['-lc', cmd];

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(shellBin, shellArgs, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CI: '1',
      },
    });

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
        durationMs: Date.now() - started,
        outputPreview,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }, 1500);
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

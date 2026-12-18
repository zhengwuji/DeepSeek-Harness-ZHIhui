import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  computeChanges,
  computeUnifiedDiff,
  createCheckpoint,
  deleteCheckpoint,
  gcCheckpoints,
  getCheckpointsDiskUsage,
  rollbackCheckpoint,
} from '../dsh-plugin/lib/checkpoint.js';
import { ModelCircuitBreaker } from '../dsh-plugin/lib/circuit-breaker.js';
import { detectExternalClients, installExternalClientMcp, upsertCodexTomlSection } from '../dsh-plugin/lib/client-installer.js';
import { deriveTaskTitle, detectPrematureStop } from '../dsh-plugin/lib/dsh-adapter.js';
import { buildToastPayload, sendDesktopNotification } from '../dsh-plugin/lib/notifier.js';
import { CommanderStore } from '../dsh-plugin/lib/store.js';
import { decodeProcessOutput, runVerifyCommand } from '../dsh-plugin/lib/verify-gate.js';
import { createIsolatedWorktree, listIsolatedWorktrees, removeIsolatedWorktree } from '../dsh-plugin/lib/worktree-manager.js';

function mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-cmd-${prefix}-`));
}

function initTempGitRepo(dir) {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

describe('verify-gate (Windows && compatibility & process-tree timeout)', () => {
  it('executes && chained commands cleanly', async () => {
    const tmp = mkTempDir('verify-ok');
    try {
      const res = await runVerifyCommand('echo step1 && echo step2', tmp, 15);
      assert.equal(res.ran, true);
      assert.equal(res.passed, true);
      assert.equal(res.exitCode, 0);
      assert.match(res.outputPreview, /step1/);
      assert.match(res.outputPreview, /step2/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('returns non-zero exit code when second command fails', async () => {
    const tmp = mkTempDir('verify-fail');
    try {
      const res = await runVerifyCommand('echo before && node -e "process.exit(3)"', tmp, 15);
      assert.equal(res.passed, false);
      assert.equal(res.exitCode, 3);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('kills child process tree on timeout without hanging', async () => {
    const tmp = mkTempDir('verify-timeout');
    try {
      const started = Date.now();
      const res = await runVerifyCommand('node -e "setTimeout(() => {}, 30000)"', tmp, 2);
      const elapsed = Date.now() - started;
      assert.equal(res.passed, false);
      assert.equal(res.timedOut, true);
      assert.ok(elapsed < 8000, `Expected quick timeout termination, got ${elapsed}ms`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves $variables inside explicit powershell -Command and handles && + Test-Path + GBK decoding', async () => {
    const tmp = mkTempDir('verify-ps-xml');
    try {
      fs.writeFileSync(path.join(tmp, 'win.xml'), '<configs><setattribute name="pos">-517, 74</setattribute></configs>', 'utf8');
      const psCmd = `powershell -NoProfile -Command "[xml]$x = Get-Content -LiteralPath 'win.xml' -Raw -Encoding UTF8; $p = ($x.configs.setattribute | Where-Object { $_.name -eq 'pos' }).InnerText; if ($p -ne '-517, 74') { Write-Error ('Unexpected: ' + $p); exit 1 }; Write-Host ('OK pos=' + $p)"`;
      const res1 = await runVerifyCommand(psCmd, tmp, 20);
      assert.equal(res1.passed, true, `psCmd failed: ${res1.outputPreview}`);
      assert.match(res1.outputPreview, /OK pos=-517, 74/);

      const mixedCmd = `echo step1 && powershell -NoProfile -Command "if (!(Test-Path 'win.xml')) { exit 1 }; Write-Host 'MIXED_OK'"`;
      const res2 = await runVerifyCommand(mixedCmd, tmp, 20);
      assert.equal(res2.passed, true, `mixedCmd failed: ${res2.outputPreview}`);
      assert.match(res2.outputPreview, /MIXED_OK/);

      // Single-quoted powershell -Command with pipe `|` and `$vars` (must NOT break under cmd.exe!)
      fs.writeFileSync(path.join(tmp, 'cfg.json'), JSON.stringify({ WBJRNwcAvH: false, InstantBlockPickup: false }), 'utf8');
      const sqCmd = `powershell -NoProfile -Command '$j = Get-Content -LiteralPath "cfg.json" -Raw -Encoding UTF8 | ConvertFrom-Json; if ($j.WBJRNwcAvH -ne $false -or $j.InstantBlockPickup -ne $false) { exit 1 }; Write-Host ("OK WBJRNwcAvH=" + $j.WBJRNwcAvH + " InstantBlockPickup=" + $j.InstantBlockPickup)'`;
      const res3 = await runVerifyCommand(sqCmd, tmp, 20);
      assert.equal(res3.passed, true, `sqCmd failed: ${res3.outputPreview}`);
      assert.match(res3.outputPreview, /OK WBJRNwcAvH=False InstantBlockPickup=False/);

      // GB18030/GBK Windows stderr bytes should decode cleanly to Chinese instead of replacement chars
      const decoded = decodeProcessOutput(Buffer.from([0xB2, 0xE2, 0xCA, 0xD4, 0xD6, 0xD0, 0xCE, 0xC4]));
      assert.equal(decoded, '测试中文');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('notifier (Base64 safe payload & throttling)', () => {
  it('neutralizes PowerShell variable expansion and XML injection via Base64', () => {
    const { xml, xmlBase64, psScript } = buildToastPayload({
      title: 'Alert $(calc.exe) $env:PATH',
      body: 'Line & <tag> "quote" \'single\' `backtick`',
      silent: true,
    });
    assert.ok(xml.includes('&amp;') && xml.includes('&lt;tag&gt;'));
    assert.match(xmlBase64, /^[A-Za-z0-9+/=]+$/);
    assert.ok(!psScript.includes('$(calc.exe)'));
    assert.ok(!psScript.includes('$env:PATH'));
    assert.ok(psScript.includes(`FromBase64String('${xmlBase64}')`));
  });

  it('respects disabled flag cleanly', async () => {
    const r = await sendDesktopNotification({ title: 'x', body: 'y', enabled: false });
    assert.equal(r.sent, false);
    assert.equal(r.reason, 'disabled');
  });
});

describe('checkpoint (Git Unicode paths, subdirectory, Unified Diff, selective rollback, GC)', () => {
  it('handles Chinese filenames, unified diff, selective rollback, and staged new files in Git repo', () => {
    const repo = mkTempDir('cp-git');
    const cpDir = mkTempDir('cp-store');
    try {
      initTempGitRepo(repo);
      const sub = path.join(repo, '模块A');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, '文档.txt'), '第一行\n第二行\n', 'utf8');
      fs.writeFileSync(path.join(sub, 'keep.js'), 'export const x = 1;\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true });

      const cp = createCheckpoint(sub, 'sess-git-1', cpDir);
      assert.equal(cp.kind, 'git');
      assert.equal(cp.canRollback, true);

      // Modify two files and add a new staged file with Chinese name
      fs.writeFileSync(path.join(sub, '文档.txt'), '第一行\n第二行已改\n', 'utf8');
      fs.writeFileSync(path.join(sub, 'keep.js'), 'export const x = 2;\n', 'utf8');
      fs.writeFileSync(path.join(sub, '新增文件.txt'), '新内容\n', 'utf8');
      execFileSync('git', ['add', '模块A/新增文件.txt'], { cwd: repo, windowsHide: true });

      const changes = computeChanges(sub, 'sess-git-1', cpDir);
      assert.equal(changes.available, true);
      assert.ok(changes.modified.includes('文档.txt'), `modified was ${JSON.stringify(changes.modified)}`);
      assert.ok(changes.modified.includes('keep.js'));
      assert.ok(changes.added.includes('新增文件.txt'), `added was ${JSON.stringify(changes.added)}`);

      const diff = computeUnifiedDiff(sub, 'sess-git-1', cpDir, { files: ['文档.txt'] });
      assert.equal(diff.available, true);
      assert.match(diff.diff, /第二行已改/);
      assert.ok(!diff.diff.includes('export const x = 2'));

      // Selective rollback of ONLY 文档.txt — keep.js should stay modified and unstaged!
      const sel = rollbackCheckpoint('sess-git-1', cpDir, { files: ['文档.txt'] });
      assert.equal(sel.selective, true);
      assert.equal(fs.readFileSync(path.join(sub, '文档.txt'), 'utf8').replace(/\r\n/g, '\n'), '第一行\n第二行\n');
      assert.equal(fs.readFileSync(path.join(sub, 'keep.js'), 'utf8').replace(/\r\n/g, '\n'), 'export const x = 2;\n');

      // Full rollback should revert keep.js AND remove staged 新增文件.txt
      const full = rollbackCheckpoint('sess-git-1', cpDir);
      assert.equal(full.selective, false);
      assert.equal(fs.readFileSync(path.join(sub, 'keep.js'), 'utf8').replace(/\r\n/g, '\n'), 'export const x = 1;\n');
      assert.equal(fs.existsSync(path.join(sub, '新增文件.txt')), false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(cpDir, { recursive: true, force: true });
    }
  });

  it('handles non-Git snapshot diff, selective rollback, and GC protecting active sessions', () => {
    const work = mkTempDir('cp-nogit');
    const cpDir = mkTempDir('cp-nogit-store');
    try {
      fs.writeFileSync(path.join(work, 'a.txt'), 'hello\nworld\n', 'utf8');
      fs.writeFileSync(path.join(work, 'b.txt'), 'beta\n', 'utf8');

      const cp = createCheckpoint(work, 's1', cpDir);
      assert.equal(cp.kind, 'snapshot');
      assert.equal(cp.backupComplete, true);

      fs.writeFileSync(path.join(work, 'a.txt'), 'hello\nupdated\n', 'utf8');
      fs.writeFileSync(path.join(work, 'b.txt'), 'beta2\n', 'utf8');
      fs.writeFileSync(path.join(work, 'c.txt'), 'new file\n', 'utf8');

      const diff = computeUnifiedDiff(work, 's1', cpDir);
      assert.match(diff.diff, /\+updated/);
      assert.match(diff.diff, /\+new file/);

      rollbackCheckpoint('s1', cpDir, { files: ['a.txt'] });
      assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'hello\nworld\n');
      assert.equal(fs.readFileSync(path.join(work, 'b.txt'), 'utf8'), 'beta2\n');

      // Create additional checkpoints for GC test
      createCheckpoint(work, 's2', cpDir);
      createCheckpoint(work, 's3', cpDir);
      createCheckpoint(work, 's4', cpDir);

      const usageBefore = getCheckpointsDiskUsage(cpDir);
      assert.equal(usageBefore.count, 4);

      const gc = gcCheckpoints(cpDir, { maxCount: 2, maxTotalMb: 200, keepSessionIds: ['s1'] });
      assert.equal(gc.removedCount, 2);
      assert.equal(gc.remainingCount, 2);
      assert.ok(fs.existsSync(path.join(cpDir, 's1')), 'active session s1 must be protected');

      assert.equal(deleteCheckpoint('s1', cpDir), true);
      assert.equal(fs.existsSync(path.join(cpDir, 's1')), false);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
      fs.rmSync(cpDir, { recursive: true, force: true });
    }
  });
});

describe('circuit-breaker & worktree-manager', () => {
  it('cools down failing models on 429 and reorders healthy fallbacks first', () => {
    const cb = new ModelCircuitBreaker();
    cb.recordFailure('p1/m1', 'HTTP 429 rate limit exceeded', 180);
    assert.equal(cb.isCoolingDown('p1/m1'), true);
    const { ordered, skippedCooling } = cb.orderCandidates([
      { provider: 'p1', model: 'm1' },
      { provider: 'p2', model: 'm2' },
    ]);
    assert.equal(ordered[0].model, 'm2');
    assert.equal(ordered[1].model, 'm1');
    assert.equal(skippedCooling.length, 1);

    cb.reset('p1/m1');
    assert.equal(cb.isCoolingDown('p1/m1'), false);
  });

  it('creates, lists, and cleans up isolated git worktrees', () => {
    const repo = mkTempDir('wt-repo');
    const stateDir = mkTempDir('wt-state');
    try {
      initTempGitRepo(repo);
      fs.writeFileSync(path.join(repo, 'index.js'), 'console.log(1);\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true });

      const wt = createIsolatedWorktree(repo, { stateDir, label: 'Feature A' });
      assert.ok(fs.existsSync(path.join(wt.taskCwd, 'index.js')));
      assert.match(wt.branchName, /^dsh-wt\/feature-a-/);
      assert.equal(listIsolatedWorktrees(stateDir).length, 1);

      const rm = removeIsolatedWorktree(wt, { deleteBranch: true });
      assert.equal(rm.ok, true);
      assert.equal(fs.existsSync(wt.worktreeRoot), false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe('deriveTaskTitle, detectPrematureStop, store profiles & cost, client-installer', () => {
  it('preserves leading digits in titles like 3D / 2048 while stripping list prefixes', () => {
    assert.equal(deriveTaskTitle('', '3D 贪吃蛇小游戏开发'), '3D 贪吃蛇小游戏开发');
    assert.equal(deriveTaskTitle('', '2048 网页小游戏'), '2048 网页小游戏');
    assert.equal(deriveTaskTitle('', '## 1. 修复登录接口报错'), '修复登录接口报错');
    const prefixed = deriveTaskTitle('超长标题一二三四五六七八九十超长标题一二三四五六七八九十超长标题一二三四五六七八九十超长标题', '', '[AGY]');
    assert.ok(prefixed.startsWith('[AGY] '));
    assert.ok(prefixed.endsWith('…'));
    assert.ok(prefixed.length <= 60);
  });

  it('detects premature stop vs done marker vs pendingInput', () => {
    assert.equal(detectPrematureStop('已完成 [[TASK_DONE]]').doneMarker, true);
    assert.equal(detectPrematureStop('第一步已完成，是否需要我继续？').premature, true);
    assert.equal(detectPrematureStop('ok', { tool: 'bash' }).reason, 'input-required');
  });

  it('resolves repo .dsh-commander.json over config profile and calculates model cost', () => {
    const stateDir = mkTempDir('store-state');
    const projectDir = mkTempDir('store-proj');
    try {
      const store = new CommanderStore(stateDir);
      store.saveConfig({
        workspaceProfiles: [{
          id: 'p1',
          name: 'Proj Profile',
          matchCwd: projectDir,
          verifyCommand: 'npm test',
          maxTaskTokens: 100000,
        }],
        modelPricing: {
          'deepseek/deepseek-chat': { inputPerM: 1, outputPerM: 2 },
        },
      });
      fs.writeFileSync(path.join(projectDir, '.dsh-commander.json'), JSON.stringify({
        verifyCommand: 'npm run verify:local',
      }), 'utf8');

      const resolved = store.resolveWorkspaceProfile(projectDir, '');
      assert.equal(resolved.verifyCommand, 'npm run verify:local');
      assert.equal(resolved.maxTaskTokens, 100000);
      // Saving config a second time must preserve inherit sentinels (0 / -1) instead of clamping to 10 / 0
      const saved2 = store.saveConfig({ workspaceProfiles: store.config.workspaceProfiles });
      assert.equal(saved2.workspaceProfiles[0].verifyTimeoutSec, 0);
      assert.equal(saved2.workspaceProfiles[0].maxVerifyRetries, -1);
      assert.equal(saved2.workspaceProfiles[0].maxTaskDurationMin, -1);

      store.recordMetric({ dispatches: 1, inputTokens: 500000, outputTokens: 250000, modelKey: 'deepseek/deepseek-chat', immediate: true });
      const stats = store.getStatsSummary();
      assert.equal(stats.today.estimatedCost, 1); // 0.5*1 + 0.25*2 = 1.0
      store.flush();
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('safely updates Codex TOML without clobbering sub-tables and backs up JSON configs', () => {
    const existing = [
      'model = "gpt-5"',
      '',
      '[mcp_servers.dsh-commander]',
      'command = "node"',
      'args = ["old/path.mjs"]',
      '',
      '[mcp_servers.dsh-commander.env]',
      'FOO = "bar"',
      '',
      '[mcp_servers.other]',
      'command = "uvx"',
    ].join('\n');
    const updated = upsertCodexTomlSection(existing, 'C:/new/mcp-server.mjs');
    assert.match(updated, /args = \["C:\/new\/mcp-server\.mjs"\]/);
    assert.match(updated, /\[mcp_servers\.dsh-commander\.env\]/);
    assert.match(updated, /FOO = "bar"/);
    assert.match(updated, /\[mcp_servers\.other\]/);

    const fakeHome = mkTempDir('fake-home');
    const fakeServer = path.join(fakeHome, 'mcp-server.mjs');
    fs.writeFileSync(fakeServer, '// ok', 'utf8');
    try {
      const res = installExternalClientMcp('cursor', fakeHome, fakeServer);
      assert.equal(res.ok, true);
      assert.equal(res.serverExists, true);
      const clients = detectExternalClients(fakeHome, fakeServer);
      assert.equal(clients.find((c) => c.id === 'cursor').configured, true);
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('keeps required DSH Cordis bundle metadata in dsh-plugin/package.json', () => {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dsh-plugin/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
    assert.equal(pkg.dsh?.client?.platform, 'web');
    assert.ok(pkg.exports?.['./client']);
    assert.ok(pkg.exports?.['./cordis.patch.yml']);
  });

  it('migrates legacy built-in commanderWorkflowPrompt to include mandatory real-launch self-verification', () => {
    const stateDir = mkTempDir('prompt-mig');
    try {
      fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
        commanderWorkflowPrompt: '【DSH 指挥中心协同工作流（所有接入本插件的 AI 必须遵守）】\n1. 尊重用户预选模型：旧版模板',
      }), 'utf8');
      const store = new CommanderStore(stateDir);
      assert.equal(store.config.budgetGuardEnabled, false);
      assert.match(store.config.commanderWorkflowPrompt, /严禁以“不弹窗\/不抢焦点”为由跳过启动/);
      assert.match(store.config.workerDeliveryPrompt, /不得把本可自动验证的启动测试推给用户/);
      assert.equal(store.config.promptTemplateVersion, 3);
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

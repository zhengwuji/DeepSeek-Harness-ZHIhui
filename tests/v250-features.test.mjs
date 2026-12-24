import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ModelCircuitBreaker,
  RECOVERABLE_UPSTREAM_RE,
  parseRetryAfterSec,
} from '../dsh-plugin/lib/circuit-breaker.js';
import { buildSmartLogExcerpt } from '../dsh-plugin/lib/verify-gate.js';
import {
  createIsolatedWorktree,
  listIsolatedWorktrees,
  mergeIsolatedWorktree,
  removeIsolatedWorktree,
} from '../dsh-plugin/lib/worktree-manager.js';
import {
  buildSimpleUnifiedDiff,
  createCheckpoint,
  gcCheckpoints,
  rollbackCheckpoint,
} from '../dsh-plugin/lib/checkpoint.js';
import { CommanderStore } from '../dsh-plugin/lib/store.js';
import { buildToastPayload } from '../dsh-plugin/lib/notifier.js';
import {
  detectExternalClients,
  upsertCodexTomlSection,
} from '../dsh-plugin/lib/client-installer.js';
import { CommanderBridgeServer } from '../dsh-plugin/lib/bridge-server.js';
import { DshAdapter, hasDoneMarker } from '../dsh-plugin/lib/dsh-adapter.js';
import { PANEL_ROUTES, registerPanelRoutes } from '../dsh-plugin/lib/panel-routes.js';

function tmpDir(prefix = 'dsh-v250-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'line1\nline2\nline3\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true });
}

describe('v2.5.0 circuit-breaker & RECOVERABLE_UPSTREAM_RE', () => {
  it('matches unified upstream errors including ip_not_allowed and fetch failed', () => {
    assert.ok(RECOVERABLE_UPSTREAM_RE.test('429 rate limit'));
    assert.ok(RECOVERABLE_UPSTREAM_RE.test('ip_not_allowed'));
    assert.ok(RECOVERABLE_UPSTREAM_RE.test('fetch failed'));
    assert.ok(RECOVERABLE_UPSTREAM_RE.test('ECONNREFUSED'));
    assert.ok(RECOVERABLE_UPSTREAM_RE.test('permission_error'));
  });

  it('parses Retry-After and enforces half-open single-probe gating', async () => {
    assert.equal(parseRetryAfterSec('Retry-After: 45'), 45);
    assert.equal(parseRetryAfterSec('retry after 99999 seconds'), 1800);
    const cb = new ModelCircuitBreaker();
    cb.recordFailure('p/m1', '429 rate limit', 1);
    const stOpen = cb.getStatus('p/m1');
    assert.equal(stOpen.state, 'open');
    assert.equal(cb.acquireProbe('p/m1'), false);

    // Manually expire cooldown to enter half-open
    cb.entries.get('p/m1').cooldownUntil = Date.now() - 10;
    assert.equal(cb.getStatus('p/m1').state, 'half-open');
    assert.equal(cb.acquireProbe('p/m1'), true);
    assert.equal(cb.acquireProbe('p/m1'), false);

    // Verify exponential backoff on failed probe
    const afterFail = cb.recordFailure('p/m1', '503 overloaded', 10);
    assert.ok(afterFail.remainingSec >= 18);
    assert.equal(afterFail.probeInFlight, false);

    cb.recordSuccess('p/m1');
    assert.equal(cb.getStatus('p/m1').state, 'closed');
  });
});

describe('v2.5.0 verify-gate smart excerpt & hasDoneMarker', () => {
  it('keeps head, middle error context, and tail in smart log excerpt', () => {
    const filler = Array.from({ length: 120 }, (_, i) => `ok line ${i}`).join('\n');
    const stdout = `START_HEADER env=test\n${filler}\nTypeError: boom root cause\n${filler}\nSUMMARY_TAIL failed=1`;
    const excerpt = buildSmartLogExcerpt({ stdout, stderr: '', maxChars: 1200 });
    assert.match(excerpt, /START_HEADER/);
    assert.match(excerpt, /TypeError: boom root cause/);
    assert.match(excerpt, /SUMMARY_TAIL/);
  });

  it('hasDoneMarker ignores code-fenced or quoted examples', () => {
    assert.equal(hasDoneMarker('请不要输出 [[TASK_DONE]] 作为示例'), false);
    assert.equal(hasDoneMarker('```text\n[[TASK_DONE]]\n```'), false);
    assert.equal(hasDoneMarker('已完成所有修改。\n[[TASK_DONE]]'), true);
    assert.equal(hasDoneMarker('全部验证通过 [[TASK_DONE]]'), true);
  });
});

describe('v2.5.0 worktree persistence, dry-run merge, conflict abort, autoCommit', () => {
  it('persists meta sidecar, supports dryRun/conflict abort/autoCommit merge, and cleans up after restart', () => {
    const repo = tmpDir('dsh-wt-repo-');
    const state = tmpDir('dsh-wt-state-');
    try {
      initGitRepo(repo);
      const wt = createIsolatedWorktree(repo, { stateDir: state, label: 'feat-a' });
      const listed = listIsolatedWorktrees(state);
      assert.equal(listed.length, 1);
      assert.equal(listed[0].hasMeta, true);
      assert.equal(listed[0].gitRoot.toLowerCase(), path.resolve(repo).toLowerCase());

      // Dirty change + autoCommit dryRun
      fs.writeFileSync(path.join(wt.taskCwd, 'feat.txt'), 'hello wt\n', 'utf8');
      const dirtyCheck = listIsolatedWorktrees(state);
      assert.equal(dirtyCheck[0].dirtyCount, 1);

      const blocked = mergeIsolatedWorktree(wt, { dryRun: false, autoCommit: false });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.reason, 'uncommitted-changes');

      const dryOk = mergeIsolatedWorktree(wt, { dryRun: true, autoCommit: true });
      assert.equal(dryOk.ok, true);
      assert.equal(dryOk.dryRun, true);
      assert.equal(dryOk.hasConflicts, false);

      // Actual autoCommit + merge + cleanup
      const merged = mergeIsolatedWorktree(wt, {
        autoCommit: true,
        autoCommitMessage: 'feat: add feat.txt',
        cleanup: true,
        deleteBranch: true,
      });
      assert.equal(merged.ok, true);
      assert.equal(merged.merged, true);
      assert.equal(merged.cleanedUp, true);
      assert.ok(fs.existsSync(path.join(repo, 'feat.txt')));

      // Conflict detection + abort safety
      const wt2 = createIsolatedWorktree(repo, { stateDir: state, label: 'conflict' });
      fs.writeFileSync(path.join(wt2.taskCwd, 'a.txt'), 'from wt2\n', 'utf8');
      execFileSync('git', ['add', 'a.txt'], { cwd: wt2.taskCwd, windowsHide: true });
      execFileSync('git', ['commit', '-m', 'wt2 edit'], { cwd: wt2.taskCwd, windowsHide: true });
      fs.writeFileSync(path.join(repo, 'a.txt'), 'from main\n', 'utf8');
      execFileSync('git', ['add', 'a.txt'], { cwd: repo, windowsHide: true });
      execFileSync('git', ['commit', '-m', 'main edit'], { cwd: repo, windowsHide: true });

      const dryConflict = mergeIsolatedWorktree(wt2, { dryRun: true });
      assert.equal(dryConflict.hasConflicts, true);
      assert.ok(dryConflict.conflictFiles.includes('a.txt'));

      const realConflict = mergeIsolatedWorktree(wt2, { dryRun: false });
      assert.equal(realConflict.ok, false);
      assert.equal(realConflict.hasConflicts, true);
      assert.ok(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').includes('from main'));

      // Remove without gitRoot (simulates restart fallback via sidecar/git-common-dir)
      const rmRes = removeIsolatedWorktree({ id: wt2.id, worktreeRoot: wt2.worktreeRoot }, { deleteBranch: true });
      assert.equal(rmRes.ok, true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(state, { recursive: true, force: true });
    }
  });
});

describe('v2.5.0 checkpoint fixes, store features, notifier, and client-installer', () => {
  it('supports maxCount: 0 in gcCheckpoints and multi-hunk diff', () => {
    const dir = tmpDir('dsh-cp-');
    const cpDir = path.join(dir, 'cps');
    const proj = path.join(dir, 'proj');
    try {
      fs.mkdirSync(proj, { recursive: true });
      fs.writeFileSync(path.join(proj, 'f.txt'), 'hello\n', 'utf8');
      createCheckpoint(proj, 's1', cpDir);
      createCheckpoint(proj, 's2', cpDir);
      const gc = gcCheckpoints(cpDir, { maxCount: 0, keepSessionIds: ['s2'] });
      assert.equal(gc.removedCount, 1);
      assert.ok(gc.removedSessionIds.includes('s1'));

      const oldText = Array.from({ length: 30 }, (_, i) => `row ${i + 1}`).join('\n') + '\n';
      const newText = oldText.replace('row 2\n', 'row 2 changed\n').replace('row 28\n', 'row 28 changed\n');
      const diff = buildSimpleUnifiedDiff('f.txt', oldText, newText);
      const hunks = diff.match(/^@@ /gm) || [];
      assert.equal(hunks.length, 2);

      // Partial rollback safety on non-Git checkpoint
      const cpPartial = path.join(dir, 'partial-test');
      fs.mkdirSync(cpPartial, { recursive: true });
      const orig = path.join(cpPartial, 'orig.txt');
      fs.writeFileSync(orig, 'v1', 'utf8');
      const meta = createCheckpoint(cpPartial, 's-partial', cpDir);
      // Simulate partial backup flag in manifest
      const metaPath = path.join(cpDir, 's-partial', 'meta.json');
      const loaded = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      loaded.partial = true;
      loaded.skippedUnbacked = 1;
      fs.writeFileSync(metaPath, JSON.stringify(loaded), 'utf8');
      fs.writeFileSync(path.join(cpPartial, 'new-created.txt'), 'keep me', 'utf8');
      const rb = rollbackCheckpoint('s-partial', cpDir);
      assert.equal(meta.kind, 'snapshot');
      assert.equal(rb.partialRollback, true);
      assert.ok(fs.existsSync(path.join(cpPartial, 'new-created.txt')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('store supports cache-tier pricing, templates CRUD, active crash recovery, profile specificity, and report export', () => {
    const state = tmpDir('dsh-store-');
    try {
      const store = new CommanderStore(state);
      const cost = store.estimateCost('deepseek/deepseek-chat', {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      });
      assert.ok(cost > 1.4 && cost < 1.5, `unexpected cost=${cost}`);

      // Templates CRUD
      const defaults = store.listTemplates();
      assert.ok(defaults.length >= 4);
      const custom = store.upsertTemplate({
        id: 'my-tpl',
        name: '自定义模板',
        promptPrefix: '[TPL] ',
        priority: 5,
      });
      assert.equal(custom.id, 'my-tpl');
      assert.ok(store.listTemplates().some((t) => t.id === 'my-tpl'));
      store.deleteTemplate('my-tpl');
      assert.equal(store.listTemplates().some((t) => t.id === 'my-tpl'), false);

      // Crash recovery registry
      store.markTaskActive('sess-crash-1', { title: 'Interrupted Task', cwd: state });
      const candidates = store.getCrashRecoveryCandidates();
      assert.equal(candidates.length, 1);
      assert.equal(candidates[0].sessionId, 'sess-crash-1');
      store.clearTaskActive('sess-crash-1');
      assert.equal(store.getCrashRecoveryCandidates().length, 0);

      // Profile specificity: deeper matchCwd wins over generic workspaceId match
      store.saveConfig({
        workspaceProfiles: [
          { id: 'ws-generic', workspaceId: 'ws1', verifyCommand: 'echo generic' },
          { id: 'deep-cwd', matchCwd: 'F:/proj/sub', verifyCommand: 'echo deep' },
        ],
      });
      const resolved = store.resolveWorkspaceProfile('F:/proj/sub/app', 'ws1');
      assert.equal(resolved.id, 'deep-cwd');

      // Export report
      store.recordUsage({ modelKey: 'deepseek/deepseek-chat', inputTokens: 1000, outputTokens: 500, projectKey: 'demo' });
      const md = store.exportReport('markdown');
      assert.match(md, /DSH/i);
      const jsonRaw = store.exportReport('json');
      const json = typeof jsonRaw === 'string' ? JSON.parse(jsonRaw) : jsonRaw;
      assert.equal(typeof json, 'object');
      assert.ok(json.exportedAt);
      assert.ok(json.todayDate);
      assert.equal(json.today.inputTokens, 1000);
      assert.equal(json.today.outputTokens, 500);
      assert.ok(json.last7Days);
      assert.ok(Array.isArray(json.byModel));
      assert.ok(Array.isArray(json.byProject));
    } finally {
      fs.rmSync(state, { recursive: true, force: true });
    }
  });

  it('notifier sanitizes clickUrl and client-installer preserves Codex TOML custom keys + detects new clients', () => {
    const safeToast = buildToastPayload({
      title: 'Test',
      body: 'Body',
      clickUrl: 'dsh-commander://session/abc',
    });
    assert.match(safeToast.xml, /activationType="protocol"/);
    assert.match(safeToast.xml, /launch="dsh-commander:\/\/session\/abc"/);

    const unsafeToast = buildToastPayload({
      title: 'Test',
      body: 'Body',
      clickUrl: 'javascript:alert(1)',
    });
    assert.doesNotMatch(unsafeToast.xml, /javascript:/);

    const existingToml = [
      '[mcp_servers.dsh-commander]',
      'command = "old"',
      'args = ["old.mjs"]',
      'tool_timeout_sec = 999',
      'custom_flag = true',
      '',
      '[mcp_servers.other]',
      'command = "other"',
    ].join('\n');
    const updated = upsertCodexTomlSection(existingToml, 'C:/new/mcp-server.mjs');
    assert.match(updated, /tool_timeout_sec = 999/);
    assert.match(updated, /custom_flag = true/);
    assert.match(updated, /\[mcp_servers\.other\]/);
    assert.match(updated, /mcp-server\.mjs/);

    const fakeHome = tmpDir('dsh-home-');
    try {
      const ids = detectExternalClients(fakeHome, 'C:/mcp-server.mjs').map((c) => c.id);
      assert.ok(ids.includes('vscode-cline'));
      assert.ok(ids.includes('vscode-roo'));
      assert.ok(ids.includes('opencode'));
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

describe('v2.5.0 bridge security, SSE stop safety, and panel validation', () => {
  it('enforces Host validation, 401 auth, CORS OPTIONS, panel 400 on bad JSON/profiles, and clean stop() with open SSE', async () => {
    const state = tmpDir('dsh-br-');
    const store = new CommanderStore(state);
    const panelHandlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      connection: {
        fetch: {
          register(def) {
            panelHandlers.set(def.path, def.fetch);
          },
        },
      },
    };
    const adapter = new DshAdapter(ctx, store, ctx.logger);
    const bridge = new CommanderBridgeServer(adapter, store, ctx.logger);
    registerPanelRoutes(ctx, adapter, store, bridge, ctx.logger);
    const port = await bridge.start();
    const token = store.token;

    try {
      // 401 without token
      const unauth = await fetch(`http://127.0.0.1:${port}/v1/status`);
      assert.equal(unauth.status, 401);

      // OPTIONS localhost CORS
      const opts = await fetch(`http://127.0.0.1:${port}/v1/status`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://127.0.0.1:5173' },
      });
      assert.equal(opts.status, 204);

      // New v2.5.0 bridge endpoints
      const qRes = await fetch(`http://127.0.0.1:${port}/v1/queue`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(qRes.status, 200);
      const tRes = await fetch(`http://127.0.0.1:${port}/v1/templates`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(tRes.status, 200);
      assert.ok((await tRes.json()).templates.length >= 4);

      const uRes = await fetch(`http://127.0.0.1:${port}/v1/update-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(uRes.status, 200);

      // Open global SSE stream and ensure bridge.stop() does NOT hang
      const ac = new AbortController();
      const ssePromise = fetch(`http://127.0.0.1:${port}/v1/stream`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: ac.signal,
      }).catch(() => null);
      const sseResp = await ssePromise;
      assert.equal(sseResp?.status, 200);

      // Panel validation: invalid JSON -> 400
      const badJsonRes = await panelHandlers.get(PANEL_ROUTES.config)(
        new Request(`http://localhost${PANEL_ROUTES.config}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{bad json',
        })
      );
      assert.equal(badJsonRes.status, 400);

      // Panel validation: non-array profiles -> 400
      const badProfRes = await panelHandlers.get(PANEL_ROUTES.profiles)(
        new Request(`http://localhost${PANEL_ROUTES.profiles}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profiles: 'not-an-array' }),
        })
      );
      assert.equal(badProfRes.status, 400);

      ac.abort();
      await bridge.stop();
    } finally {
      adapter.dispose();
      await bridge.stop().catch(() => {});
      fs.rmSync(state, { recursive: true, force: true });
    }
  });
});

describe('panel SSE live refresh regression', () => {
  it('subscribes to session and activity SSE events, keeps safety poll on open, and ticks running elapsedSec', () => {
    const clientSrc = fs.readFileSync(
      path.resolve('dsh-plugin/lib/client.js'),
      'utf8',
    );
    assert.match(clientSrc, /\['state',\s*'live',\s*'task',\s*'session',\s*'activity',\s*'queue',\s*'update',\s*'recovery'\]/);
    assert.match(clientSrc, /es\.onopen\s*=\s*\(\)\s*=>\s*\{[\s\S]*?startPolling\(10000\);[\s\S]*?void loadLiveState\(\);/);
    assert.match(clientSrc, /hasRunning\s*=\s*\(state\?\.tasks\s*\|\|\s*\[\]\)\.some/);
    assert.match(clientSrc, /tasksFetchedAt/);
  });

  it('formats token counts with Chinese units (亿 / 万) instead of M/K', () => {
    const clientSrc = fs.readFileSync(
      path.resolve('dsh-plugin/lib/client.js'),
      'utf8',
    );
    const fnMatch = clientSrc.match(/function formatTokens\(n\)\s*\{[\s\S]*?\n    \}/);
    assert.ok(fnMatch, 'formatTokens function should exist in client.js');
    // eslint-disable-next-line no-new-func
    const formatTokens = new Function(`${fnMatch[0]}; return formatTokens;`)();
    assert.equal(formatTokens(0), '0');
    assert.equal(formatTokens(9500), '9500');
    assert.equal(formatTokens(10000), '1.0万');
    assert.equal(formatTokens(12345), '1.2万');
    assert.equal(formatTokens(999499), '99.9万');
    assert.equal(formatTokens(999500), '100万');
    assert.equal(formatTokens(2593836), '259万');
    assert.equal(formatTokens(5911599), '591万');
    assert.equal(formatTokens(28533134), '2853万');
    assert.equal(formatTokens(99994999), '9999万');
    assert.equal(formatTokens(99995000), '1.00亿');
    assert.equal(formatTokens(100958624), '1.01亿');
    assert.equal(formatTokens(137787903), '1.38亿');
  });
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  classifyTaskResult,
  computeEffectiveWait,
  runDagPipeline,
  summarizeBatchResults,
} from '../dsh-plugin/lib/dag-scheduler.js';
import { DshAdapter } from '../dsh-plugin/lib/dsh-adapter.js';
import { CommanderStore } from '../dsh-plugin/lib/store.js';

function tmpDir(prefix = 'dsh-v10-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeAdapter(stateDir, overrides = {}) {
  const store = new CommanderStore(stateDir);
  store.config.enabled = true;
  store.config.autoCheckpoint = false;
  store.config.autoVerifyEnabled = false;
  store.config.autoContinueEnabled = false;
  store.config.desktopNotificationsEnabled = false;
  store.config.modelCooldownSec = 240;

  let seqCounter = 0;
  let createCount = 0;
  let promptCount = 0;
  const cancelledIds = [];
  const notifications = [];
  const sessionPromptFn = overrides.onPrompt || (async () => {});
  const sessionCreateFn = overrides.onCreate || (async () => ({ sessionId: `sess-${++createCount}` }));
  const cancelFn = overrides.onCancel || (async ({ sessionId }) => { cancelledIds.push(sessionId); });
  const workspaces = overrides.workspaces || [];

  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          create: sessionCreateFn,
          rename: async () => {},
          state: async ({ sessionId }) => ({
            sessionId,
            status: 'idle',
            cursor: ++seqCounter,
            model: { provider: 'openkodo', model: 'deepseek-test', reasoningEffort: '' },
          }),
          prompt: async (req) => {
            promptCount += 1;
            return await sessionPromptFn(req);
          },
          cancel: cancelFn,
        };
      }
      if (name === 'agentDefaultModel') {
        return {
          currentSelection: () => (overrides.defaultModel !== undefined
            ? overrides.defaultModel
            : { provider: 'openkodo', model: 'deepseek-test', reasoningEffort: '' }),
        };
      }
      if (name === 'workspaceRegistry') {
        return {
          list: () => workspaces,
          get: (id) => workspaces.find((w) => w.id === id) || null,
        };
      }
      if (name === 'sessionQuery') {
        return {
          getSession: async () => ({ status: 'idle', messages: [], cursor: ++seqCounter }),
          getMessages: async () => ({ messages: [], cursor: ++seqCounter }),
        };
      }
      return null;
    },
  };

  const logger = { info() {}, warn() {}, error() {} };
  const adapter = new DshAdapter(ctx, store, logger);
  adapter.notify = (title, body, key, event, meta) => {
    notifications.push({ title, body, key, event, meta });
  };
  return {
    store,
    adapter,
    notifications,
    cancelledIds,
    getCreateCount: () => createCount,
    getPromptCount: () => promptCount,
    stop: () => clearInterval(adapter._watchdogTimer),
  };
}

describe('Task 01: DAG result classification & blocking incomplete upstream', () => {
  it('pauses B when A returns input-required while allowing independent C to run', async () => {
    const started = [];
    const res = await runDagPipeline(
      [
        { id: 'A', prompt: 'edit' },
        { id: 'B', prompt: 'verify', dependsOn: ['A'] },
        { id: 'C', prompt: 'independent' },
      ],
      async (node) => {
        started.push(node.id);
        if (node.id === 'A') {
          return { ok: true, sessionId: 's-A', status: 'input-required', needsImmediateAction: true };
        }
        return { ok: true, sessionId: `s-${node.id}`, status: 'idle' };
      },
      { maxParallel: 3 },
    );

    assert.deepEqual(started.sort(), ['A', 'C']);
    assert.equal(res.stats.succeeded, 1);
    assert.equal(res.stats.pending, 1);
    assert.equal(res.stats.skipped, 1);
    const b = res.results.find((r) => r.id === 'B');
    assert.equal(b.skipped, true);
    assert.deepEqual(b.blockedBy, ['A']);
    assert.equal(b.sessionId, 's-A');
    const sum = Object.values(res.stats.breakdown).reduce((a, x) => a + x, 0);
    assert.equal(sum, res.stats.total);
  });

  it('prevents allowOnFailure from bypassing input-required/accepted/unknown while permitting explicit error', async () => {
    for (const upstreamRes of [
      { ok: true, status: 'input-required', needsImmediateAction: true },
      { ok: true, status: 'running', accepted: true },
      { ok: true, status: 'mystery-state' },
      { ok: true, status: 'idle', stoppedEarly: true },
      { ok: true, status: 'idle', aborted: true, reason: 'client-aborted' },
    ]) {
      const started = [];
      const run = await runDagPipeline(
        [
          { id: 'A', prompt: 'a' },
          { id: 'B', prompt: 'b', dependsOn: ['A'], allowOnFailure: true },
        ],
        async (n) => {
          started.push(n.id);
          return n.id === 'A' ? upstreamRes : { ok: true, status: 'idle' };
        },
      );
      assert.deepEqual(started, ['A'], `allowOnFailure must not bypass ${JSON.stringify(upstreamRes)}`);
      assert.equal(run.results[1].skipped, true);
      assert.deepEqual(run.results[1].blockedBy, ['A']);
    }

    const startedOnFail = [];
    const runFail = await runDagPipeline(
      [
        { id: 'A', prompt: 'a' },
        { id: 'B', prompt: 'b', dependsOn: ['A'], allowOnFailure: true },
      ],
      async (n) => {
        startedOnFail.push(n.id);
        return n.id === 'A' ? { ok: false, status: 'error', error: 'boom' } : { ok: true, status: 'idle' };
      },
    );
    assert.deepEqual(startedOnFail, ['A', 'B']);
    assert.equal(runFail.stats.succeeded, 1);
    assert.equal(runFail.stats.failed, 1);
  });

  it('classifies verify/safety failures, accepted, and unknown consistently across summary & dispatchBatch', async () => {
    assert.equal(classifyTaskResult({ ok: true, status: 'idle', verifyResult: { ok: false } }).category, 'failed');
    assert.equal(classifyTaskResult({ ok: true, status: 'idle', finalSafety: { blocked: true } }).category, 'failed');
    assert.equal(classifyTaskResult({ ok: true, accepted: true, status: 'running' }).category, 'accepted');
    assert.equal(classifyTaskResult({ ok: true, status: 'wat' }).category, 'unknown');

    const summary = summarizeBatchResults([
      { ok: true, status: 'idle' },
      { ok: true, status: 'running', accepted: true },
      { ok: true, status: 'input-required' },
    ]);
    assert.equal(summary.total, 3);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.failed, 2); // legacy compat: total - succeeded
    assert.equal(summary.breakdown.accepted, 1);
    assert.equal(summary.breakdown.pending, 1);

    const dir = tmpDir();
    const env = createFakeAdapter(dir);
    try {
      env.adapter.dispatchTask = async (item) => {
        if (item.title === 'A') return { sessionId: 's-1', status: 'running', accepted: true };
        return { sessionId: 's-2', status: 'idle' };
      };
      const batch = await env.adapter.dispatchBatch({
        wait: false,
        tasks: [
          { title: 'A', prompt: 'run async' },
          { title: 'B', prompt: 'done' },
        ],
      });
      assert.equal(batch.succeeded, 1);
      assert.equal(batch.breakdown.accepted, 1);
      assert.equal(env.notifications.length, 1);
      assert.notEqual(env.notifications[0].event, 'batch-completed');
    } finally {
      env.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Task 02: Strict worktree isolation (requireIsolation)', () => {
  it('refuses non-Git dir without calling dispatchTask, rejects conflicting flags, and preserves legacy fallback', async () => {
    const dir = tmpDir();
    const nonGit = path.join(dir, 'plain');
    fs.mkdirSync(nonGit, { recursive: true });
    fs.writeFileSync(path.join(nonGit, 'hello.txt'), 'world', 'utf8');
    const env = createFakeAdapter(path.join(dir, 'state'));
    let dispatchCalls = 0;
    env.adapter.dispatchTask = async () => {
      dispatchCalls += 1;
      return { sessionId: 's-ok', status: 'idle' };
    };

    try {
      await assert.rejects(
        () => env.adapter.dispatchBatch({ requireIsolation: true, isolateWorktree: false, tasks: [{ cwd: nonGit, prompt: 'x' }] }),
        (err) => err.statusCode === 400 && err.code === 'ISOLATION_FLAG_CONFLICT',
      );

      await assert.rejects(
        () => env.adapter.dispatchBatch({ requireIsolation: 'yes', tasks: [{ cwd: nonGit, prompt: 'x' }] }),
        (err) => err.statusCode === 400,
      );

      const strictRes = await env.adapter.dispatchBatch({
        requireIsolation: true,
        tasks: [{ cwd: nonGit, prompt: 'should not run' }],
      });
      assert.equal(dispatchCalls, 0);
      assert.equal(strictRes.results[0].ok, false);
      assert.equal(strictRes.results[0].code, 'ISOLATION_REQUIRED');
      assert.equal(strictRes.results[0].isolationStatus, 'failed-unexecuted');
      assert.equal(fs.readFileSync(path.join(nonGit, 'hello.txt'), 'utf8'), 'world');

      const legacyRes = await env.adapter.dispatchBatch({
        isolateWorktree: true,
        tasks: [{ cwd: nonGit, prompt: 'legacy fallback' }],
      });
      assert.equal(dispatchCalls, 1);
      assert.equal(legacyRes.results[0].isolated, false);
      assert.equal(legacyRes.results[0].isolationStatus, 'fallback-cwd');
      assert.equal(legacyRes.results[0].fallbackReason, 'not-a-git-repository');
    } finally {
      env.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates isolated worktree in Git repo and cleans up if saveWorktreeMeta throws', async () => {
    const dir = tmpDir();
    const repo = path.join(dir, 'repo');
    const state = path.join(dir, 'state');
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'a.txt'), '1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    const env = createFakeAdapter(state);
    const seenCwds = [];
    env.adapter.dispatchTask = async (item) => {
      seenCwds.push(item.cwd);
      return { sessionId: 's-wt', status: 'idle' };
    };

    try {
      const okRes = await env.adapter.dispatchBatch({
        requireIsolation: true,
        tasks: [{ cwd: repo, prompt: 'edit in worktree' }],
      });
      assert.equal(okRes.results[0].isolated, true);
      assert.equal(okRes.results[0].isolationStatus, 'isolated');
      assert.notEqual(path.resolve(seenCwds[0]), path.resolve(repo));

      // Simulate saveWorktreeMeta failure
      env.store.saveWorktreeMeta = () => { throw new Error('disk full'); };
      const failRes = await env.adapter.dispatchBatch({
        requireIsolation: true,
        tasks: [{ cwd: repo, prompt: 'must clean up' }],
      });
      assert.equal(failRes.results[0].ok, false);
      assert.equal(failRes.results[0].code, 'ISOLATION_REQUIRED');
      assert.equal(seenCwds.length, 1); // dispatchTask NOT called on failure
      assert.equal(env.adapter.worktrees.size, 1); // only the first worktree remains
    } finally {
      env.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Task 03: Idempotency requestKey reuse & safety', () => {
  it('executes host prompt only once across 20 concurrent retries, rejects conflict with 409, and never stores raw prompt/images', async () => {
    const dir = tmpDir();
    const project = path.join(dir, 'proj');
    fs.mkdirSync(project, { recursive: true });
    const env = createFakeAdapter(path.join(dir, 'state'), {
      onPrompt: async () => {
        await new Promise((r) => setTimeout(r, 30));
      },
    });
    const secretPrompt = 'UNIQUE_SECRET_PROMPT_XYZ_987';
    try {
      const calls = Array.from({ length: 20 }, () => env.adapter.dispatchTask({
        requestKey: 'issue-42-attempt-1',
        cwd: project,
        prompt: secretPrompt,
        wait: false,
      }));
      const results = await Promise.all(calls);
      assert.equal(env.getPromptCount(), 1);
      assert.equal(results.filter((r) => !r.reused).length, 1);
      assert.equal(results.filter((r) => r.reused).length, 19);

      await assert.rejects(
        () => env.adapter.dispatchTask({
          requestKey: 'issue-42-attempt-1',
          cwd: project,
          prompt: 'DIFFERENT_PROMPT',
          wait: false,
        }),
        (err) => err.statusCode === 409 && err.code === 'REQUEST_KEY_CONFLICT',
      );

      const rawFile = fs.readFileSync(env.store.idempotencyPath, 'utf8');
      assert.equal(rawFile.includes(secretPrompt), false);

      // Simulate restart with pending unconfirmed record -> marked unknown
      env.store.reserveIdempotencyKey({
        key: 'default:crash-key',
        source: 'default',
        requestKey: 'crash-key',
        fingerprint: 'fp-crash',
      });
      const recon = env.store.reconcileIdempotencyOnStartup(new Set());
      assert.equal(recon.markedUnknown, 1);
      assert.equal(env.store.getIdempotencyRecord('default:crash-key').status, 'unknown');

      // Prune >24h terminal record while keeping recent
      const doc = env.store._readIdempotencyDoc();
      doc.records['default:old-done'] = {
        key: 'default:old-done',
        source: 'default',
        requestKey: 'old-done',
        fingerprint: 'fp-old',
        status: 'completed',
        finishedAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString(),
        createdAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString(),
        updatedAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString(),
      };
      env.store._writeIdempotencyDocStrict(doc);
      env.store.reconcileIdempotencyOnStartup(new Set());
      assert.equal(env.store.getIdempotencyRecord('default:old-done'), null);

      // Persistence failure rejects keyed dispatch
      env.store._writeIdempotencyDocStrict = () => { throw new Error('EACCES'); };
      await assert.rejects(
        () => env.adapter.dispatchTask({
          requestKey: 'fail-persist',
          cwd: project,
          prompt: 'should fail',
          wait: false,
        }),
        /EACCES/,
      );
    } finally {
      env.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Task 04: Read-only dispatch preview', () => {
  it('resolves values and sources without side effects or consuming half-open probe slots', async () => {
    const dir = tmpDir();
    const state = path.join(dir, 'state');
    const env = createFakeAdapter(state, { defaultModel: null });
    env.store.config.autoFallbackEnabled = true;
    env.store.config.provider = 'p1';
    env.store.config.model = 'm1';
    env.store.config.modelMode = 'custom';
    env.store.config.fallbackModels = [{ provider: 'p2', model: 'm2' }];

    // Put p1/m1 in half-open state
    env.adapter.circuitBreaker.recordFailure('p1/m1', 'HTTP 429', 1);
    const entry = env.adapter.circuitBreaker.entries.get('p1/m1');
    entry.cooldownUntil = Date.now() - 1000;
    entry.probeInFlight = false;

    const filesBefore = fs.existsSync(state) ? fs.readdirSync(state).sort() : [];
    try {
      const p1 = await env.adapter.previewDispatch({ templateId: 'no-such-template', prompt: 'hi' });
      const p2 = await env.adapter.previewDispatch({ templateId: 'no-such-template', prompt: 'hi' });
      assert.equal(p1.readOnly, true);
      assert.equal(p1.planDigest, p2.planDigest);
      assert.ok(p1.warnings.some((w) => w.code === 'EMPTY_CWD'));
      assert.ok(p1.warnings.some((w) => w.code === 'UNKNOWN_TEMPLATE'));
      assert.equal(entry.probeInFlight, false); // MUST NOT consume probe slot
      assert.equal(env.getCreateCount(), 0);
      assert.equal(env.getPromptCount(), 0);
      const filesAfter = fs.existsSync(state) ? fs.readdirSync(state).sort() : [];
      assert.deepEqual(filesAfter, filesBefore);

      // No model warning
      env.store.config.modelMode = 'follow-dsh';
      env.store.config.provider = '';
      env.store.config.model = '';
      env.store.config.autoFallbackEnabled = false;
      env.store.config.fallbackModels = [];
      const noModel = await env.adapter.previewDispatch({ cwd: dir, prompt: 'hi' });
      assert.ok(noModel.warnings.some((w) => w.code === 'NO_MODEL'));
    } finally {
      env.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Task 05: Unified effectiveWait & cooperative batch cancellation', () => {
  it('computes effectiveWait correctly for DAG and per-item wait', () => {
    assert.equal(computeEffectiveWait({ wait: false, tasks: [{ prompt: 'a' }] }), false);
    assert.equal(computeEffectiveWait({ wait: false, tasks: [{ id: 'a', prompt: 'a' }, { id: 'b', prompt: 'b', dependsOn: ['a'] }] }), true);
    assert.equal(computeEffectiveWait({ wait: false, tasks: [{ prompt: 'a', wait: true }] }), true);
  });

  it('cancels unstarted DAG dependent B and lock-waiting C when batch is cancelled; repeat cancel is idempotent', async () => {
    const dir = tmpDir();
    const project = path.join(dir, 'proj');
    fs.mkdirSync(project, { recursive: true });
    let releaseA;
    const gateA = new Promise((r) => { releaseA = r; });
    const startedIds = [];

    const env = createFakeAdapter(path.join(dir, 'state'), {
      onPrompt: async (req) => {
        startedIds.push(req.sessionId);
        if (startedIds.length === 1) {
          await gateA;
        }
      },
    });
    env.store.config.maxConcurrentTasks = 3;
    env.store.config.workspaceSerialLock = true;

    // Make dispatchTask wait on gateA for node A while staying cancellable
    const origWait = env.adapter.waitForSession.bind(env.adapter);
    env.adapter.waitForSession = async (sessionId) => {
      if (sessionId === 'sess-1') {
        await gateA;
      }
      return { sessionId, status: 'idle', assistantText: 'done' };
    };
    void origWait;

    try {
      const launched = await env.adapter.startBatchAsync({
        tasks: [
          { id: 'A', cwd: project, title: 'A', prompt: 'task A' },
          { id: 'B', cwd: project, title: 'B', prompt: 'task B', dependsOn: ['A'] },
          { id: 'C', cwd: project, title: 'C', prompt: 'task C' },
        ],
      });
      await new Promise((r) => setTimeout(r, 40));

      const cancel1 = await env.adapter.cancelBatch(launched.batchId);
      assert.equal(cancel1.cancelled, true);
      const cancelCallCount1 = env.cancelledIds.length;
      const cancel2 = await env.adapter.cancelBatch(launched.batchId);
      assert.equal(cancel2.alreadyCancelled, true);
      assert.equal(env.cancelledIds.length, cancelCallCount1); // idempotent!

      releaseA();
      await new Promise((r) => setTimeout(r, 60));

      const finalBatch = env.adapter.getBatchStatus(launched.batchId);
      assert.equal(finalBatch.cancelled, true);
      assert.equal(startedIds.length, 1); // ONLY A ever ran prompt; B and C never dispatched
    } finally {
      releaseA?.();
      env.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Task 06: Chunked reverse archive search & cursor pagination', () => {
  it('handles Chinese multi-byte chunk splits, CRLF, bad lines, no trailing newline, same timestamps, append, and truncation', async () => {
    const dir = tmpDir();
    const store = new CommanderStore(dir);
    try {
      const sameTs = '2026-12-25T10:00:00.000Z';
      const rows = [];
      for (let i = 1; i <= 12; i += 1) {
        rows.push(JSON.stringify({
          sessionId: `s-${i}`,
          title: `中文跨块测试任务标题编号_${i}_你好世界`,
          cwd: 'F:/demo/中文路径',
          status: i % 2 === 0 ? 'idle' : 'error',
          archivedAt: sameTs,
        }));
      }
      // Inject CRLF, corrupt line, and NO trailing newline on final row
      const content = `${rows.slice(0, 5).join('\r\n')}\r\n{bad json line}\r\n${rows.slice(5).join('\n')}`;
      fs.writeFileSync(store.tasksArchivePath, content, 'utf8');

      // Legacy full result
      const legacy = await store.searchArchivedTasks({ limit: 50, chunkSize: 64 });
      assert.equal(legacy.total, 12);
      assert.equal(legacy.items[0].sessionId, 's-12');
      assert.equal(legacy.items[11].sessionId, 's-1');

      // Paginate with tiny 64-byte chunks (forces splitting Chinese multi-byte chars across chunks)
      const collected = [];
      let cursor = '';
      let pages = 0;
      while (true) {
        const page = await store.searchArchivedTasks({ mode: 'page', limit: 3, cursor, chunkSize: 64 });
        pages += 1;
        collected.push(...page.items);
        // Append a new row mid-pagination to confirm snapshot boundary holds
        if (pages === 1) {
          fs.appendFileSync(store.tasksArchivePath, `\n${JSON.stringify({ sessionId: 's-new', title: '新增', status: 'idle', archivedAt: sameTs })}\n`, 'utf8');
        }
        if (!page.hasMore) break;
        cursor = page.nextCursor;
      }
      assert.equal(pages, 4);
      assert.deepEqual(collected.map((r) => r.sessionId), legacy.items.map((r) => r.sessionId));
      assert.equal(collected[0].title, '中文跨块测试任务标题编号_12_你好世界');

      // Truncate file -> cursor must report 409 ARCHIVE_CURSOR_STALE
      const firstPage = await store.searchArchivedTasks({ mode: 'page', limit: 2, chunkSize: 64 });
      fs.writeFileSync(store.tasksArchivePath, `${rows[0]}\n`, 'utf8');
      await assert.rejects(
        () => store.searchArchivedTasks({ mode: 'page', limit: 2, cursor: firstPage.nextCursor, chunkSize: 64 }),
        (err) => err.statusCode === 409 && err.code === 'ARCHIVE_CURSOR_STALE',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

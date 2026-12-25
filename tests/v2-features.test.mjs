import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createCheckpoint, gcCheckpoints, rollbackCheckpoint } from '../dsh-plugin/lib/checkpoint.js';
import { ModelCircuitBreaker } from '../dsh-plugin/lib/circuit-breaker.js';
import { runDagPipeline, validateDagTasks } from '../dsh-plugin/lib/dag-scheduler.js';
import { buildSafetyFailureFollowup, evaluateChangeSafety, globToRegExp } from '../dsh-plugin/lib/safety-guard.js';
import { CommanderStore } from '../dsh-plugin/lib/store.js';
import { appendTimelinePhase, summarizeTimeline } from '../dsh-plugin/lib/timeline.js';
import { buildWebhookRequest, sanitizeWebhookUrl, sendWebhookNotification } from '../dsh-plugin/lib/webhook-notifier.js';

function tmpDir(prefix = 'dsh-v2-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('v2 circuit-breaker persistence', () => {
  it('serializes active cooldowns, drops expired entries, and clears probeInFlight on restore', () => {
    const cb1 = new ModelCircuitBreaker();
    let changedCount = 0;
    cb1.setChangeListener(() => { changedCount += 1; });

    cb1.recordFailure('p1/m1', 'HTTP 429 rate limit', 120);
    assert.ok(changedCount >= 1);
    const snap = cb1.serialize();
    assert.equal(snap.items.length, 1);
    assert.equal(snap.items[0].modelKey, 'p1/m1');

    // Add an expired entry to verify load() prunes stale records
    snap.items.push({
      modelKey: 'p2/stale',
      failures: 2,
      totalFailures: 2,
      lastFailedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      cooldownUntil: Date.now() - 1000,
    });

    const cb2 = new ModelCircuitBreaker();
    const loaded = cb2.load(snap);
    assert.equal(loaded, 1);
    assert.equal(cb2.getStatus('p1/m1').coolingDown, true);
    assert.equal(cb2.getStatus('p1/m1').probeInFlight, false);
    assert.equal(cb2.getStatus('p2/stale').failures, 0);
  });
});

describe('v2 store cold archive & model health snapshot & config defaults', () => {
  it('archives evicted tasks beyond MAX_TASKS into tasks-archive.jsonl and supports search', async () => {
    const dir = tmpDir();
    try {
      const store = new CommanderStore(dir);
      for (let i = 1; i <= 55; i += 1) {
        store.upsertTask({
          sessionId: `s_${i}`,
          title: i === 2 ? 'SpecialArchiveNeedle 任务' : `Task ${i}`,
          cwd: i === 2 ? 'F:/proj/alpha' : 'F:/proj/beta',
          status: i === 2 ? 'error' : 'idle',
          inputTokens: 100 * i,
          outputTokens: 50 * i,
        });
      }
      assert.equal(store.tasks.length, 50);
      const stats = store.getArchiveStats();
      assert.equal(stats.count, 5);
      const found = await store.searchArchivedTasks({ query: 'SpecialArchiveNeedle', status: 'error' });
      assert.equal(found.total, 1);
      assert.equal(found.items[0].sessionId, 's_2');
      const byProj = await store.searchArchivedTasks({ project: 'alpha' });
      assert.equal(byProj.total, 1);

      // Model health snapshot round-trip
      assert.equal(store.saveModelHealthSnapshot({ items: [{ modelKey: 'x/y', failures: 1 }] }), true);
      assert.equal(store.loadModelHealthSnapshot().items[0].modelKey, 'x/y');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('v2 checkpoint .dshignore & content-hash blob dedup & GC', () => {
  it('ignores .dshignore entries, deduplicates identical blobs across snapshots, rolls back cleanly, and GCs unreferenced blobs', () => {
    const work = tmpDir('dsh-v2-cp-work-');
    const cpDir = tmpDir('dsh-v2-cp-store-');
    try {
      fs.writeFileSync(path.join(work, '.dshignore'), 'ignored_dir/**\n*.secret\n', 'utf8');
      fs.mkdirSync(path.join(work, 'ignored_dir'), { recursive: true });
      fs.writeFileSync(path.join(work, 'ignored_dir', 'huge.txt'), 'skip me', 'utf8');
      fs.writeFileSync(path.join(work, 'a.secret'), 'skip secret', 'utf8');
      fs.writeFileSync(path.join(work, 'keep.txt'), 'ORIGINAL_CONTENT_123456', 'utf8');
      fs.writeFileSync(path.join(work, 'shared.txt'), 'SHARED_CONTENT_ABCDEFGH', 'utf8');

      const cp1 = createCheckpoint(work, 'sess_1', cpDir);
      assert.equal(cp1.kind, 'snapshot');
      assert.equal(cp1.dedupMode, 'blobs');
      assert.ok(cp1.ignoredCount >= 2);
      assert.ok(cp1.uniqueBytes > 0);
      assert.equal(cp1.dedupSavedBytes, 0);

      // Second identical checkpoint should deduplicate 100% of bytes
      const cp2 = createCheckpoint(work, 'sess_2', cpDir);
      assert.equal(cp2.dedupSavedBytes, cp1.copiedBytes);
      assert.equal(cp2.uniqueBytes, 0);

      // Modify file and roll back via blob store
      fs.writeFileSync(path.join(work, 'keep.txt'), 'MODIFIED_BY_WORKER', 'utf8');
      const rb = rollbackCheckpoint('sess_2', cpDir);
      assert.equal(rb.ok, true);
      assert.equal(fs.readFileSync(path.join(work, 'keep.txt'), 'utf8'), 'ORIGINAL_CONTENT_123456');

      // GC all checkpoints -> unreferenced blobs must be removed too
      const gc = gcCheckpoints(cpDir, { maxCount: 0, maxTotalMb: 1, keepSessionIds: [] });
      assert.equal(gc.removedCount, 2);
      assert.ok(gc.removedBlobs >= 2);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
      fs.rmSync(cpDir, { recursive: true, force: true });
    }
  });
});

describe('v2 safety-guard', () => {
  it('matches globs, reports violations, and distinguishes warn vs block modes', () => {
    assert.ok(globToRegExp('.env*').test('.env.local'));
    assert.ok(globToRegExp('.env*').test('apps/web/.env'));
    assert.ok(globToRegExp('**/*.pem').test('certs/server.pem'));
    assert.ok(!globToRegExp('**/*.pem').test('src/index.js'));

    const summary = {
      added: ['src/new.js'],
      modified: ['.env.production', 'certs/key.pem'],
      deleted: [],
    };
    const warnRes = evaluateChangeSafety(summary, {
      enabled: true,
      mode: 'warn',
      blockedPathGlobs: ['.env*', '**/*.pem'],
      maxChangedFiles: 2,
    });
    assert.equal(warnRes.ok, false);
    assert.equal(warnRes.blocked, false);
    assert.equal(warnRes.blockedFiles.length, 2);
    assert.equal(warnRes.exceedsMaxFiles, true);

    const blockRes = evaluateChangeSafety(summary, {
      enabled: true,
      mode: 'block',
      blockedPathGlobs: ['.env*'],
      maxChangedFiles: 0,
    });
    assert.equal(blockRes.blocked, true);
    const followup = buildSafetyFailureFollowup(blockRes);
    assert.match(followup, /安全护栏未通过/);
    assert.match(followup, /\.env\.production/);
  });
});

describe('v2 dag-scheduler', () => {
  it('detects cycles and missing dependencies', () => {
    assert.throws(() => validateDagTasks([
      { id: 'a', dependsOn: ['missing'] },
    ]), /unknown id/);
    assert.throws(() => validateDagTasks([
      { id: 'a', dependsOn: ['b'] },
      { id: 'b', dependsOn: ['a'] },
    ]), /Cycle detected/);
    assert.throws(() => validateDagTasks([
      { id: 'a', dependsOn: ['a'] },
    ]), /itself/);
  });

  it('executes ready roots in parallel, unlocks dependents after upstream completes, and skips on upstream failure', async () => {
    const events = [];
    const res = await runDagPipeline([
      { id: 'a', prompt: 'A' },
      { id: 'b', prompt: 'B' },
      { id: 'c', prompt: 'C', dependsOn: ['a', 'b'] },
      { id: 'd', prompt: 'D' },
      { id: 'e', prompt: 'E', dependsOn: ['d'] },
    ], async (node, upstream) => {
      events.push(`start:${node.id}`);
      await new Promise((r) => setTimeout(r, node.id === 'a' || node.id === 'b' ? 20 : 5));
      if (node.id === 'd') {
        events.push('fail:d');
        return { ok: false, status: 'error', error: 'boom' };
      }
      if (node.id === 'c') {
        assert.ok(upstream.a && upstream.b);
      }
      events.push(`done:${node.id}`);
      return { ok: true, status: 'idle', assistantText: `out-${node.id}` };
    }, { maxParallel: 3 });

    assert.equal(res.stats.total, 5);
    assert.equal(res.stats.succeeded, 3);
    assert.equal(res.stats.failed, 1);
    assert.equal(res.stats.skipped, 1);
    assert.ok(events.indexOf('done:a') < events.indexOf('start:c'));
    assert.ok(events.indexOf('done:b') < events.indexOf('start:c'));
    const nodeE = res.results.find((r) => r.id === 'e');
    assert.equal(nodeE.skipped, true);
    assert.equal(nodeE.status, 'skipped');
  });
});

describe('v2 timeline', () => {
  it('deduplicates consecutive phases and computes normalized waterfall percentages', () => {
    let tl = [];
    tl = appendTimelinePhase(tl, 'queued', { at: '2026-12-24T00:00:00.000Z' });
    tl = appendTimelinePhase(tl, 'queued', { at: '2026-12-24T00:00:02.000Z' });
    assert.equal(tl.length, 1);
    tl = appendTimelinePhase(tl, 'running', { at: '2026-12-24T00:00:10.000Z' });
    tl = appendTimelinePhase(tl, 'verifying', { at: '2026-12-24T00:00:40.000Z' });
    tl = appendTimelinePhase(tl, 'rework', { at: '2026-12-24T00:00:50.000Z' });
    tl = appendTimelinePhase(tl, 'done', { at: '2026-12-24T00:01:00.000Z' });
    const summary = summarizeTimeline(tl, { isTerminal: true });
    assert.equal(summary.totalMs, 60000);
    assert.equal(summary.reworkCount, 1);
    assert.equal(summary.verifyCount, 1);
    assert.equal(summary.segments.length, 4);
    assert.equal(summary.segments[1].phase, 'running');
    assert.equal(summary.segments[1].durationMs, 30000);
    assert.equal(summary.segments[1].pct, 50);
  });
});

describe('v2 webhook-notifier', () => {
  it('sanitizes URLs, formats payloads per channel, signs generic/dingtalk/feishu, and sends via fetchImpl', async () => {
    assert.equal(sanitizeWebhookUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeWebhookUrl('https://example.com/hook'), 'https://example.com/hook');

    const feishu = buildWebhookRequest({ type: 'feishu', url: 'https://open.feishu.cn/hook', secret: 's1', title: 'T', body: 'B' });
    assert.equal(feishu.body.msg_type, 'text');
    assert.ok(feishu.body.timestamp && feishu.body.sign);

    const ding = buildWebhookRequest({ type: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=x', secret: 's2', title: 'T', body: 'B' });
    assert.ok(ding.url.includes('timestamp=') && ding.url.includes('sign='));

    const tgMissing = buildWebhookRequest({ type: 'telegram', url: 'https://api.telegram.org/bot123/sendMessage', title: 'T' });
    assert.ok(tgMissing.error);

    let captured = null;
    const sendRes = await sendWebhookNotification({
      enabled: true,
      type: 'generic',
      url: 'https://example.com/webhook',
      secret: 'topsecret',
      event: 'task-completed',
      title: '完成',
      body: 'ok',
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return { ok: true, status: 200, text: async () => '{"ok":true}' };
      },
    });
    assert.equal(sendRes.sent, true);
    assert.equal(sendRes.statusCode, 200);
    assert.ok(captured.init.headers['X-DSH-Signature'].startsWith('sha256='));

    const filtered = await sendWebhookNotification({
      enabled: true,
      events: ['input-required'],
      event: 'task-completed',
      url: 'https://example.com/webhook',
      fetchImpl: async () => { throw new Error('should not be called'); },
    });
    assert.equal(filtered.sent, false);
    assert.equal(filtered.reason, 'event-filtered');
  });
});

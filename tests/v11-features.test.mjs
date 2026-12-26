import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommanderBridgeServer } from '../dsh-plugin/lib/bridge-server.js';
import { ModelCircuitBreaker } from '../dsh-plugin/lib/circuit-breaker.js';
import { detectExternalClients, installExternalClientMcp, verifyMcpStdio } from '../dsh-plugin/lib/client-installer.js';
import { DshAdapter } from '../dsh-plugin/lib/dsh-adapter.js';
import { CommanderStore, resolveMcpServerPath } from '../dsh-plugin/lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockCtx() {
  const sessions = new Map();
  let seq = 0;
  return {
    sessions,
    get(name) {
      if (name === 'sessionController') {
        return {
          async createSession({ workspaceId } = {}) {
            const id = `sess_${++seq}`;
            sessions.set(id, { id, workspaceId: workspaceId || '', status: 'idle', pendingInput: null, messages: [] });
            return { sessionId: id };
          },
          async listSessions() {
            return [...sessions.values()].map((s) => ({ id: s.id, status: s.status }));
          },
          async state(req) {
            const sessionId = typeof req === 'string' ? req : req?.sessionId;
            const s = sessions.get(sessionId);
            return s ? { status: s.status, cursor: s.messages.length, pendingInput: s.pendingInput } : { status: 'idle', cursor: 0, pendingInput: null };
          },
          async getState(req) {
            const sessionId = typeof req === 'string' ? req : req?.sessionId;
            const s = sessions.get(sessionId);
            return s ? { status: s.status, cursor: s.messages.length, pendingInput: s.pendingInput } : { status: 'idle', cursor: 0, pendingInput: null };
          },
          async readMessages(req) {
            const sessionId = typeof req === 'string' ? req : req?.sessionId;
            return { records: sessions.get(sessionId)?.messages || [] };
          },
          async prompt({ sessionId, content }) {
            const s = sessions.get(sessionId);
            if (s) s.messages.push({ seq: s.messages.length + 1, role: 'user', content });
            return { ok: true };
          },
          async wait(req, signal) {
            const sessionId = typeof req === 'string' ? req : req?.sessionId;
            const s = sessions.get(sessionId);
            if (s?.waitFn) return await s.waitFn(signal);
            return { reason: 'idle', status: 'idle', cursor: s?.messages?.length || 0 };
          },
          async abort() { return { ok: true }; },
        };
      }
      return null;
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
}

function callStdioJsonRpc(scriptPath, requests, env = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [scriptPath], {
      env: { ...process.env, ...env },
      windowsHide: true,
      timeout: 8000,
    }, (err) => {
      if (err && responses.length < requests.length) reject(err);
    });
    const responses = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line));
          if (responses.length >= requests.length) {
            child.kill();
            resolve(responses);
          }
        } catch { /* ignore partial */ }
      }
    });
    child.on('error', reject);
    for (const r of requests) child.stdin.write(`${JSON.stringify(r)}\n`);
  });
}

test('v11 runtime staging prefers stateDir runtime over legacy path', () => {
  const stateDir = makeTempDir('dsh-v11-stage-');
  try {
    const store = new CommanderStore(stateDir);
    const manifest = store.stageRuntimeFiles(path.join(repoRoot, 'dsh-plugin', 'runtime'));
    assert.ok(manifest?.mcpHash);
    assert.ok(manifest?.readonlyMcpHash);
    const resolved = resolveMcpServerPath(stateDir);
    assert.equal(resolved, path.join(stateDir, 'runtime', 'mcp-server.mjs'));
    assert.ok(fs.existsSync(resolved));
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('v11 client-installer refuses missing entry, tracks hash drift, injects caller env, and probes stdio', async () => {
  const fakeHome = makeTempDir('dsh-v11-home-');
  try {
    const missing = path.join(fakeHome, 'missing-mcp.mjs');
    assert.throws(
      () => installExternalClientMcp('codex', fakeHome, missing),
      (err) => err?.code === 'MCP_SERVER_MISSING' && err?.statusCode === 400,
    );
    assert.equal(fs.existsSync(path.join(fakeHome, '.codex', 'config.toml')), false);

    const realServer = path.join(repoRoot, 'dsh-plugin', 'runtime', 'mcp-server.mjs');
    const res = installExternalClientMcp('codex', fakeHome, realServer);
    assert.equal(res.ok, true);
    const toml = fs.readFileSync(res.configPath, 'utf8');
    assert.match(toml, /\[mcp_servers\.dsh-commander\.env\]/);
    assert.match(toml, /DSH_COMMANDER_CALLER = "codex"/);

    const detected = detectExternalClients(fakeHome, realServer).find((c) => c.id === 'codex');
    assert.equal(detected.configured, true);
    assert.equal(detected.configuredScriptExists, true);
    assert.equal(detected.hashMatches, true);

    const probe = await verifyMcpStdio(realServer);
    assert.equal(probe.ok, true);
    assert.equal(probe.toolCount, 36);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('v11 circuit breaker probeToken prevents permanent lock and late release clobbering', () => {
  const origNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const cb = new ModelCircuitBreaker();
    cb.recordFailure('p/m1', '429 rate limit', 60);
    // Advance past cooldown -> half-open
    now += 61_000;
    const p1 = cb.acquireProbeWithToken('p/m1', 10_000);
    assert.equal(p1.acquired, true);
    assert.ok(p1.token);
    assert.equal(cb.canAttemptProbe('p/m1'), false);

    // Wrong token cannot release
    assert.equal(cb.releaseProbe('p/m1', 'wrong-token'), false);
    assert.equal(cb.canAttemptProbe('p/m1'), false);

    // Advance past TTL -> auto-reclaimed with new token p2
    now += 11_000;
    assert.equal(cb.canAttemptProbe('p/m1'), true);
    const p2 = cb.acquireProbeWithToken('p/m1', 10_000);
    assert.equal(p2.acquired, true);
    assert.notEqual(p2.token, p1.token);

    // Late callback using p1 MUST NOT release p2!
    assert.equal(cb.releaseProbe('p/m1', p1.token), false);
    assert.equal(cb.canAttemptProbe('p/m1'), false);

    // Matching token p2 releases cleanly
    assert.equal(cb.releaseProbe('p/m1', p2.token), true);
    assert.equal(cb.canAttemptProbe('p/m1'), true);
  } finally {
    Date.now = origNow;
  }
});

test('v11 respondInput rejects stale approvals and never injects fake approval text', async () => {
  const stateDir = makeTempDir('dsh-v11-appr-');
  try {
    const store = new CommanderStore(stateDir);
    const ctx = createMockCtx();
    const adapter = new DshAdapter(ctx, store, ctx.logger);
    const { sessionId } = await ctx.get('sessionController').createSession({});
    store.upsertTask({ sessionId, title: 'test', status: 'idle' });

    // No pendingInput -> 409 APPROVAL_NOT_PENDING
    await assert.rejects(
      () => adapter.respondInput(sessionId, { decision: 'approve' }),
      (err) => err?.statusCode === 409 && err?.code === 'APPROVAL_NOT_PENDING',
    );
    assert.equal(ctx.sessions.get(sessionId).messages.length, 0);

    // Pending input with requestId mismatch -> 409 APPROVAL_STALE_REQUEST_ID
    ctx.sessions.get(sessionId).pendingInput = { requestId: 'req_new' };
    await assert.rejects(
      () => adapter.respondInput(sessionId, { decision: 'approve', requestId: 'req_old' }),
      (err) => err?.statusCode === 409 && err?.code === 'APPROVAL_STALE_REQUEST_ID',
    );

    // Matching pendingInput but host lacks native approval API -> 409 APPROVAL_API_UNAVAILABLE (NO prompt injection!)
    await assert.rejects(
      () => adapter.respondInput(sessionId, { decision: 'approve', requestId: 'req_new' }),
      (err) => err?.statusCode === 409 && err?.code === 'APPROVAL_API_UNAVAILABLE',
    );
    assert.equal(ctx.sessions.get(sessionId).messages.length, 0);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('v11 handoffTask transfers ownership, rejects stale expectedOwner, and blocks former owner writes', async () => {
  const stateDir = makeTempDir('dsh-v11-handoff-');
  try {
    const store = new CommanderStore(stateDir);
    const ctx = createMockCtx();
    const adapter = new DshAdapter(ctx, store, ctx.logger);
    const { sessionId } = await ctx.get('sessionController').createSession({});
    store.upsertTask({ sessionId, title: 'handoff test', status: 'idle', ownerClient: 'antigravity', handoffSeq: 0 });

    // Wrong expectedOwner -> 409
    assert.throws(
      () => adapter.handoffTask(sessionId, { expectedOwner: 'codex', toClient: 'cursor' }),
      (err) => err?.statusCode === 409 && err?.code === 'HANDOFF_CONFLICT',
    );

    // Valid handoff antigravity -> codex
    const ho = adapter.handoffTask(sessionId, {
      fromClient: 'antigravity',
      expectedOwner: 'antigravity',
      toClient: 'codex',
      reason: 'Switch reviewer to Codex',
    });
    assert.equal(ho.ok, true);
    assert.equal(ho.packet.ownerClient, 'codex');
    assert.equal(ho.packet.handoffSeq, 1);
    assert.ok(ho.packet.observerClients.includes('antigravity'));

    // Former owner trying to write followup -> 409 NOT_TASK_OWNER
    await assert.rejects(
      () => adapter.dispatchTask({ sessionId, prompt: 'overwrite' }, null, { clientSource: 'antigravity' }),
      (err) => err?.statusCode === 409 && err?.code === 'NOT_TASK_OWNER',
    );

    // Reverse handoff codex -> antigravity succeeds
    const back = adapter.handoffTask(sessionId, { expectedOwner: 'codex', toClient: 'antigravity' });
    assert.equal(back.packet.ownerClient, 'antigravity');
    assert.equal(back.packet.handoffSeq, 2);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('v11 waitForSession shares one monitor loop across concurrent subscribers', async () => {
  const stateDir = makeTempDir('dsh-v11-mon-');
  try {
    const store = new CommanderStore(stateDir);
    const ctx = createMockCtx();
    const adapter = new DshAdapter(ctx, store, ctx.logger);
    const { sessionId } = await ctx.get('sessionController').createSession({});
    store.upsertTask({ sessionId, title: 'monitor test', status: 'running' });

    let waitCalls = 0;
    ctx.sessions.get(sessionId).waitFn = async () => {
      waitCalls += 1;
      await new Promise((r) => setTimeout(r, 80));
      return { reason: 'idle', status: 'idle', cursor: 1 };
    };

    const ac = new AbortController();
    const p1 = adapter.waitForSession(sessionId, { timeoutMs: 5000, autoContinue: false });
    const p2 = adapter.waitForSession(sessionId, { timeoutMs: 5000, autoContinue: false, signal: ac.signal });
    setTimeout(() => ac.abort(), 15);
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(waitCalls, 1);
    assert.equal(r1.status, 'idle');
    assert.equal(r2.aborted, true);
    assert.equal(r2.sharedMonitor, true);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('v11 bridge enforces foreign Origin 403, readonly scoped allowlist, redaction, revoke, stale caller warning, and readonly MCP', async () => {
  const stateDir = makeTempDir('dsh-v11-bridge-');
  const store = new CommanderStore(stateDir);
  store.saveConfig({ port: 0, readonlyEnabled: true, readonlyAllowedProjects: ['proj-alpha'] });
  store.stageRuntimeFiles(path.join(repoRoot, 'dsh-plugin', 'runtime'));
  store.upsertTask({
    sessionId: 's_alpha',
    title: 'Alpha task sk-1234567890abcdef',
    cwd: 'C:\\Users\\Alice\\proj-alpha',
    status: 'idle',
    lastSummary: 'Done with token Bearer abcdef1234567890',
  });
  store.upsertTask({
    sessionId: 's_secret',
    title: 'Private project task',
    cwd: 'C:\\Users\\Alice\\proj-secret',
    status: 'idle',
  });

  const ctx = createMockCtx();
  const adapter = new DshAdapter(ctx, store, ctx.logger);
  const bridge = new CommanderBridgeServer(adapter, store, ctx.logger);
  const port = await bridge.start();
  const url = `http://127.0.0.1:${port}`;
  try {
    // 1. Foreign Origin blocked on GET (non-OPTIONS)
    const badOrigin = await fetch(`${url}/v1/health`, {
      headers: { Authorization: `Bearer ${store.token}`, Origin: 'https://evil.example.com' },
    });
    assert.equal(badOrigin.status, 403);

    // 2. Stale MCP hash tracked on /v1/health
    await fetch(`${url}/v1/health`, {
      headers: {
        Authorization: `Bearer ${store.token}`,
        'x-dsh-caller': 'old-codex',
        'x-dsh-mcp-version': '10.0.0',
        'x-dsh-mcp-hash': 'deadbeef00000000',
      },
    });
    const health = await (await fetch(`${url}/v1/health`, { headers: { Authorization: `Bearer ${store.token}` } })).json();
    assert.equal(health.bridgeProtocolVersion, 2);
    assert.ok(health.staleCallers.some((c) => c.caller === 'old-codex'));

    // 3. Readonly token allowed ONLY on readonly routes & allowlisted project
    const roToken = store.readonlyToken;
    assert.ok(roToken && roToken !== store.token);
    const roWrite = await fetch(`${url}/v1/dispatch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${roToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'should be denied' }),
    });
    assert.equal(roWrite.status, 403);

    const roList = await (await fetch(`${url}/v1/readonly/tasks`, { headers: { Authorization: `Bearer ${roToken}` } })).json();
    assert.equal(roList.count, 1);
    assert.equal(roList.tasks[0].sessionId, 's_alpha');
    assert.ok(!roList.tasks[0].title.includes('sk-1234567890abcdef'));
    assert.ok(!roList.tasks[0].summary.includes('abcdef1234567890'));

    const roDeniedProj = await fetch(`${url}/v1/readonly/task/s_secret`, { headers: { Authorization: `Bearer ${roToken}` } });
    assert.equal(roDeniedProj.status, 403);

    // 4. Dedicated readonly MCP exposes strictly 3 tools & reads ONLY readonly-bridge.json
    const roMcp = path.join(stateDir, 'runtime', 'mcp-readonly.mjs');
    const rpc = await callStdioJsonRpc(
      roMcp,
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dsh_readonly_list_tasks', arguments: {} } },
      ],
      { DSH_COMMANDER_READONLY_BRIDGE_FILE: store.readonlyBridgePath },
    );
    assert.equal(rpc[1].result.tools.length, 3);
    assert.equal(rpc[2].result.isError, false);
    assert.match(rpc[2].result.content[0].text, /s_alpha/);
    assert.ok(!rpc[2].result.content[0].text.includes('s_secret'));

    // 5. Revoke immediately invalidates readonly token & deletes readonly-bridge.json
    const rev = await fetch(`${url}/v1/readonly/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store.token}` },
    });
    assert.equal(rev.status, 200);
    assert.equal(fs.existsSync(store.readonlyBridgePath), false);
    const afterRev = await fetch(`${url}/v1/readonly/tasks`, { headers: { Authorization: `Bearer ${roToken}` } });
    assert.equal(afterRev.status, 401);
  } finally {
    await bridge.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('v11 idempotency finalizeIdempotencyForSession moves running -> completed', () => {
  const stateDir = makeTempDir('dsh-v11-idemp-');
  try {
    const store = new CommanderStore(stateDir);
    store.reserveIdempotencyKey({ key: 'codex:req1', source: 'codex', requestKey: 'req1', fingerprint: 'fp1' });
    store.updateIdempotencyRecord('codex:req1', { sessionId: 's_1', status: 'running' });
    const count = store.finalizeIdempotencyForSession('s_1', 'completed');
    assert.equal(count, 1);
    const rec = store.getIdempotencyRecord('codex:req1');
    assert.equal(rec.status, 'completed');
    assert.ok(rec.finishedAt);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

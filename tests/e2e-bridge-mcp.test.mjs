import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CommanderBridgeServer } from '../dsh-plugin/lib/bridge-server.js';
import { DshAdapter } from '../dsh-plugin/lib/dsh-adapter.js';
import { PANEL_ROUTES, registerPanelRoutes } from '../dsh-plugin/lib/panel-routes.js';
import { CommanderStore } from '../dsh-plugin/lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = path.resolve(__dirname, '../antigravity-plugin/server/mcp-server.mjs');

function mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-e2e-${prefix}-`));
}

/**
 * Full-fidelity in-memory Cordis DSH host simulator for end-to-end testing of
 * Bridge HTTP/SSE, Panel routes, and real child-process MCP stdio server.
 */
function createMockDshHost(defaultWorkspaceDir) {
  let seqCounter = 0;
  let sessionSeq = 0;
  const sessions = new Map();
  const workspaces = new Map([
    ['ws-default', { id: 'ws-default', title: 'DefaultProj', path: defaultWorkspaceDir, sessionIds: [] }],
  ]);
  const panelHandlers = new Map();

  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    get(name) { return services[name]; },
  };

  let adapterRef = null;

  const services = {
    connection: {
      fetch: {
        register(spec) {
          panelHandlers.set(spec.path, spec);
        },
      },
    },
    workspaceRegistry: {
      list: () => [...workspaces.values()],
      get: (id) => workspaces.get(id),
      create: async (p, title) => {
        const id = `ws-${workspaces.size + 1}`;
        const ws = { id, title, path: p, sessionIds: [] };
        workspaces.set(id, ws);
        return ws;
      },
    },
    permissionPresets: {
      catalog: () => ({
        defaultPreset: 'full-access',
        options: [
          { name: 'full-access', label: 'Full Access', sandbox: 'danger-full-access', approval: 'never' },
          { name: 'safe', label: 'Safe', sandbox: 'workspace-write', approval: 'on-request' },
        ],
      }),
      setPreset: async () => {},
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: '' }),
    },
    modelController: {
      catalog: async () => ({
        groups: [
          {
            id: 'deepseek',
            label: 'DeepSeek',
            models: [
              { id: 'deepseek-chat', label: 'DeepSeek Chat', inputModalities: ['text'], reasoning: { efforts: ['low', 'high'] } },
              { id: 'deepseek-reasoner', label: 'DeepSeek R1', inputModalities: ['text'] },
            ],
          },
          {
            id: 'openai',
            label: 'OpenAI',
            models: [
              { id: 'gpt-5', label: 'GPT-5', inputModalities: ['text', 'image'] },
            ],
          },
        ],
      }),
    },
    llm: {
      resolveModelInfo: async (provider, model) => ({
        inputModalities: model === 'gpt-5' ? ['text', 'image'] : ['text'],
      }),
      resolveCallConfig: async () => ({}),
    },
    agents: {
      get: (sid) => sessions.get(sid)?.agent || null,
    },
    approval: {
      respond: async ({ sessionId, decision }) => {
        const s = sessions.get(sessionId);
        if (!s) throw new Error('session not found');
        s.pendingInput = null;
        s.lastApprovalDecision = decision;
        s.running = false;
        seqCounter += 1;
        s.cursor = seqCounter;
        s.events.push({
          seq: seqCounter,
          type: 'assistant/message',
          time: new Date().toISOString(),
          data: { message: { content: `审批已处理(${decision})，任务完成 [[TASK_DONE]]` } },
        });
      },
    },
    sessionQuery: {
      observeSession: async (sessionId) => {
        const s = sessions.get(sessionId);
        return {
          events: s ? [...s.events] : [],
          dispose: () => {},
        };
      },
    },
    sessionController: {
      create: async (req) => {
        sessionSeq += 1;
        const sessionId = `sess_${sessionSeq}`;
        const ws = req.workspaceId ? workspaces.get(req.workspaceId) : null;
        const cwd = req.cwd || ws?.path || defaultWorkspaceDir;
        const sessionObj = {
          id: sessionId,
          cwd,
          title: '',
          running: false,
          cursor: 0,
          pendingInput: null,
          events: [],
          model: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: '' },
          agent: {
            id: sessionId,
            status: 'idle',
            model: {
              current: () => sessionObj.model,
              select: (m) => { sessionObj.model = { ...m }; },
            },
          },
        };
        sessions.set(sessionId, sessionObj);
        return { sessionId };
      },
      rename: async ({ sessionId, title }) => {
        const s = sessions.get(sessionId);
        if (s) s.title = title;
      },
      resolveAgent: async (sessionId) => sessions.get(sessionId)?.agent,
      selectModel: async ({ sessionId, provider, model, reasoningEffort }) => {
        const s = sessions.get(sessionId);
        if (s) s.model = { provider, model, reasoningEffort: reasoningEffort || '' };
      },
      state: async ({ sessionId }) => {
        const s = sessions.get(sessionId);
        if (!s) throw new Error(`Session not found: ${sessionId}`);
        return {
          cursor: s.cursor,
          active: true,
          running: s.running,
          pendingInput: s.pendingInput,
          queue: [],
        };
      },
      prompt: async ({ sessionId, content }) => {
        const s = sessions.get(sessionId);
        if (!s) throw new Error('Session not found');
        const text = (content || []).map((b) => b.text || '').join('\n');
        seqCounter += 1;
        s.cursor = seqCounter;
        s.events.push({ seq: seqCounter, type: 'user/message', time: new Date().toISOString(), data: { message: { content: text } } });
        s.running = true;
        s.agent.status = 'running';

        // Scenario hooks driven by prompt keywords
        if (text.includes('TRIGGER_429') && s.model.model === 'deepseek-chat') {
          seqCounter += 1;
          s.cursor = seqCounter;
          s.events.push({ seq: seqCounter, type: 'turn/error', time: new Date().toISOString(), data: { error: 'HTTP 429 rate limit exceeded' } });
          s.running = false;
          s.agent.status = 'idle';
          return;
        }

        if (text.includes('NEED_APPROVAL')) {
          s.pendingInput = { requestId: 'req-42', tool: 'shell', command: 'npm publish' };
          s.running = false;
          s.agent.status = 'idle';
          return;
        }

        if (text.includes('EDIT_FILES')) {
          fs.writeFileSync(path.join(s.cwd, 'demo.txt'), 'modified-by-dsh\n', 'utf8');
          fs.writeFileSync(path.join(s.cwd, 'extra.txt'), 'created-by-dsh\n', 'utf8');
        }

        if (text.includes('自动验收门禁未通过')) {
          const target = path.join(s.cwd, 'ok.flag');
          fs.writeFileSync(target, 'fixed', 'utf8');
        }

        if (text.includes('SLOW_STREAM')) {
          setTimeout(() => {
            adapterRef?.emitSessionEvent(sessionId, { type: 'tool', toolName: 'edit_file', summary: '正在写入文件' });
          }, 80);
          setTimeout(() => {
            seqCounter += 1;
            s.cursor = seqCounter;
            s.events.push({ seq: seqCounter, type: 'assistant/message', time: new Date().toISOString(), data: { message: { content: '流式任务完成 [[TASK_DONE]]' } } });
            s.running = false;
            s.agent.status = 'idle';
            adapterRef?.onSessionStatusChanged(sessionId, 'idle');
          }, 220);
          return;
        }

        if (text.includes('HANG_FOREVER')) {
          // Stay running until cancelled or aborted
          return;
        }

        if (text.includes('EMPTY_WAIT_RECORDS')) {
          seqCounter += 1;
          s.cursor = seqCounter;
          s.events.push({ seq: seqCounter, type: 'assistant/message', time: new Date().toISOString(), data: { message: { content: '实际已完成 [[TASK_DONE]]' } } });
          s.running = false;
          s.agent.status = 'idle';
          s._omitWaitOutput = true;
          return;
        }

        // Standard fast completion
        seqCounter += 1;
        s.cursor = seqCounter;
        const reply = text.includes('WRITE_WT')
          ? (() => {
            fs.writeFileSync(path.join(s.cwd, `wt-${sessionId}.txt`), `from ${sessionId}\n`, 'utf8');
            return `worktree 写入完成 [[TASK_DONE]]`;
          })()
          : `任务已完成 (${s.model.provider}/${s.model.model}) [[TASK_DONE]]`;
        s.events.push({ seq: seqCounter, type: 'assistant/message', time: new Date().toISOString(), data: { message: { content: reply } } });
        s.running = false;
        s.agent.status = 'idle';
      },
      wait: async ({ sessionId, afterSeq, timeoutMs }, signal) => {
        const s = sessions.get(sessionId);
        if (!s) throw new Error('Session not found');
        const deadline = Date.now() + (timeoutMs || 5000);
        while (s.running) {
          if (signal?.aborted) throw new Error('aborted');
          if (Date.now() > deadline) throw new Error('wait-timeout');
          await new Promise((r) => setTimeout(r, 25));
        }
        const recs = s._omitWaitOutput
          ? []
          : s.events
            .filter((e) => e.seq > afterSeq && e.type === 'assistant/message')
            .map((e) => ({ seq: e.seq, message: e.data.message }));
        s._omitWaitOutput = false;
        return {
          reason: s.pendingInput ? 'input-required' : 'idle',
          state: { cursor: s.cursor, active: true, running: false, pendingInput: s.pendingInput, queue: [] },
          output: { records: recs, truncated: false },
        };
      },
      cancel: ({ sessionId }) => {
        const s = sessions.get(sessionId);
        if (s) {
          s.running = false;
          s.agent.status = 'idle';
        }
        return { accepted: true };
      },
      delete: async ({ sessionId }) => {
        sessions.delete(sessionId);
      },
    },
  };

  return {
    ctx,
    sessions,
    panelHandlers,
    bindAdapter(a) { adapterRef = a; },
    async callPanel(routePath, body = undefined) {
      const handler = panelHandlers.get(routePath);
      assert.ok(handler, `Panel route missing: ${routePath}`);
      const req = new Request(`http://127.0.0.1${routePath}`, {
        method: body !== undefined ? 'POST' : 'GET',
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const resp = await handler.fetch(req);
      return { status: resp.status, data: await resp.json() };
    },
  };
}

function createMcpClient(bridgeFilePath) {
  const child = spawn(process.execPath, [MCP_SERVER_PATH], {
    env: { ...process.env, DSH_COMMANDER_BRIDGE_FILE: bridgeFilePath },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  const pending = new Map();
  const notifications = [];
  let buf = '';

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      } else {
        notifications.push(msg);
      }
    }
  });

  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`MCP RPC timeout: ${method}`));
    }, 15000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  const notify = (method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  const callTool = async (name, args = {}, meta = undefined) => {
    const resp = await rpc('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
    const text = resp.result?.content?.[0]?.text || '';
    if (resp.result?.isError) {
      throw new Error(text);
    }
    return JSON.parse(text);
  };

  return {
    child,
    rpc,
    notify,
    callTool,
    notifications,
    close: () => {
      try { child.kill(); } catch { /* ignore */ }
    },
  };
}

describe('E2E: Bridge + Adapter + Panel Routes + real MCP stdio server', () => {
  it('runs full lifecycle across all new & fixed capabilities', async () => {
    const stateDir = mkTempDir('state');
    const repoDir = mkTempDir('repo');
    execFileSync('git', ['init'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'demo.txt'), 'original\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir, windowsHide: true });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, windowsHide: true });

    const store = new CommanderStore(stateDir);
    store.saveConfig({
      port: 0,
      modelMode: 'custom',
      provider: 'deepseek',
      model: 'deepseek-chat',
      fallbackModels: [{ provider: 'openai', model: 'gpt-5' }],
      desktopNotificationsEnabled: false,
      modelCooldownSec: 180,
    });

    const host = createMockDshHost(repoDir);
    const adapter = new DshAdapter(host.ctx, store, host.ctx.logger);
    host.bindAdapter(adapter);
    const bridge = new CommanderBridgeServer(adapter, store, host.ctx.logger);
    registerPanelRoutes(host.ctx, adapter, store, bridge, host.ctx.logger);
    await bridge.start();

    const mcp = createMcpClient(store.bridgePath);
    try {
      // 1. Initialize & list all 28 MCP tools & verify repo version consistency (VERSION vN <-> N.0.0)
      const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
      const rawVersionFile = fs.readFileSync(path.join(repoRoot, 'VERSION'), 'utf8').trim();
      const versionMatch = rawVersionFile.match(/^v([1-9]\d*)$/);
      assert.ok(versionMatch, `VERSION must match vN (got ${JSON.stringify(rawVersionFile)})`);
      const expectedSemver = `${versionMatch[1]}.0.0`;
      const dshPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'dsh-plugin', 'package.json'), 'utf8'));
      const agyPlugin = JSON.parse(fs.readFileSync(path.join(repoRoot, 'antigravity-plugin', 'plugin.json'), 'utf8'));
      assert.equal(dshPkg.version, expectedSemver);
      assert.equal(agyPlugin.version, expectedSemver);

      const init = await mcp.rpc('initialize', { protocolVersion: '2024-11-05' });
      assert.equal(init.result.serverInfo.version, expectedSemver);
      const toolsResp = await mcp.rpc('tools/list');
      assert.equal(toolsResp.result.tools.length, 34);

      // 2. dsh_status & concurrency sanity (queuedTasks must be 0 when idle)
      const st = await mcp.callTool('dsh_status');
      assert.equal(st.ok, true);
      assert.equal(st.version, expectedSemver);
      assert.equal(st.concurrency.queuedTasks, 0);

      // 3. Fallback + Circuit Breaker cooldown + manual reset
      const fbRes = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'TRIGGER_429 测试自动切备用与断路器',
        cwd: repoDir,
      });
      assert.equal(fbRes.model.model, 'gpt-5', `fbRes=${JSON.stringify(fbRes)}`);
      assert.equal(fbRes.fallbackHistory.length, 1);

      const health = await mcp.callTool('dsh_model_health', { action: 'status' });
      assert.equal(health.coolingCount, 1);
      assert.equal(health.items[0].modelKey, 'deepseek/deepseek-chat');

      const resetRes = await mcp.callTool('dsh_model_health', { action: 'reset', modelKey: 'deepseek/deepseek-chat' });
      assert.equal(resetRes.cleared, 1);
      assert.equal(resetRes.modelHealth.coolingCount, 0);

      // 4. Project Profile (.dsh-commander.json) + Auto-Verify bounce & fix
      const flagPath = path.join(repoDir, 'ok.flag');
      fs.writeFileSync(path.join(repoDir, '.dsh-commander.json'), JSON.stringify({
        verifyCommand: 'node -e "const fs=require(\'fs\'); process.exit(fs.existsSync(\'ok.flag\') ? 0 : 1)"',
      }), 'utf8');
      const vTask = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'VERIFY_FIX_FLOW 验证自动验收打回修复',
        cwd: repoDir,
      });
      assert.equal(vTask.verifyResult.passed, true);
      assert.equal(vTask.verifyResult.attempts, 2);
      assert.ok(fs.existsSync(flagPath));
      fs.unlinkSync(path.join(repoDir, '.dsh-commander.json'));
      fs.unlinkSync(flagPath);

      // 5. Remote approval loop (input-required -> dsh_respond_input)
      const appTask = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'NEED_APPROVAL 需要远程审批',
        cwd: repoDir,
      });
      assert.equal(appTask.status, 'input-required');
      const respRes = await mcp.callTool('dsh_respond_input', {
        sessionId: appTask.sessionId,
        decision: 'approve',
        wait: true,
      });
      assert.equal(respRes.ok, true);
      assert.equal(respRes.handledVia, 'approval.respond');
      assert.equal(respRes.waitResult.status, 'idle');

      // 6. Unified Diff + Selective per-file rollback
      const editTask = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'EDIT_FILES 修改和新增文件',
        cwd: repoDir,
      });
      const diffRes = await mcp.callTool('dsh_get_diff', { sessionId: editTask.sessionId });
      assert.equal(diffRes.available, true);
      assert.match(diffRes.diff, /modified-by-dsh/);
      assert.match(diffRes.diff, /created-by-dsh/);

      const selRb = await mcp.callTool('dsh_rollback_task', {
        sessionId: editTask.sessionId,
        files: ['demo.txt'],
      });
      assert.equal(selRb.selective, true);
      assert.equal(fs.readFileSync(path.join(repoDir, 'demo.txt'), 'utf8').replace(/\r\n/g, '\n'), 'original\n');
      assert.equal(fs.existsSync(path.join(repoDir, 'extra.txt')), true);

      // Full rollback removes extra.txt too
      await mcp.callTool('dsh_rollback_task', { sessionId: editTask.sessionId });
      assert.equal(fs.existsSync(path.join(repoDir, 'extra.txt')), false);

      // 7. SSE streaming + MCP notifications/progress + wait:false deferred lock
      const bgTask = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'SLOW_STREAM 测试实时流',
        cwd: repoDir,
        wait: false,
      });
      assert.equal(bgTask.status, 'running');
      assert.equal(adapter.getConcurrencyStatus().heldBackgroundLocks, 1);

      const waited = await mcp.callTool(
        'dsh_wait_session',
        { sessionId: bgTask.sessionId, timeoutSec: 10 },
        { progressToken: 'prog-1' },
      );
      assert.equal(waited.status, 'idle');
      assert.equal(adapter.getConcurrencyStatus().heldBackgroundLocks, 0);
      assert.ok(
        mcp.notifications.some((n) => n.method === 'notifications/progress' && n.params?.progressToken === 'prog-1'),
        `Expected notifications/progress, got ${JSON.stringify(mcp.notifications)}`,
      );

      // 8. MCP notifications/cancelled aborts in-flight wait cleanly
      const hangTask = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'HANG_FOREVER 测试取消',
        cwd: repoDir,
        wait: false,
      });
      const waitReqId = 9999;
      const cancelPromise = new Promise((resolve) => {
        const onData = (chunk) => {
          const text = chunk.toString('utf8');
          if (text.includes(`"id":${waitReqId}`)) {
            mcp.child.stdout.off('data', onData);
            resolve(text);
          }
        };
        mcp.child.stdout.on('data', onData);
      });
      mcp.child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: waitReqId,
        method: 'tools/call',
        params: { name: 'dsh_wait_session', arguments: { sessionId: hangTask.sessionId, timeoutSec: 30 } },
      })}\n`);
      await new Promise((r) => setTimeout(r, 80));
      mcp.notify('notifications/cancelled', { requestId: waitReqId });
      const cancelReply = await cancelPromise;
      assert.match(cancelReply, /取消/);
      await mcp.callTool('dsh_cancel_session', { sessionId: hangTask.sessionId });

      // 9. Git Worktree isolated parallel batch + cleanup
      const batch = await mcp.callTool('dsh_dispatch_batch', {
        isolateWorktree: true,
        wait: true,
        tasks: [
          { prompt: 'WRITE_WT 并行子任务A', cwd: repoDir, title: 'wt-a' },
          { prompt: 'WRITE_WT 并行子任务B', cwd: repoDir, title: 'wt-b' },
        ],
      });
      assert.equal(batch.succeeded, 2);
      assert.equal(batch.worktrees.length, 2);
      assert.notEqual(batch.results[0].worktree.worktreeRoot, batch.results[1].worktree.worktreeRoot);

      for (const wt of batch.worktrees) {
        const rmWt = await mcp.callTool('dsh_cleanup_worktree', { action: 'remove', id: wt.id, deleteBranch: true });
        assert.equal(rmWt.ok, true);
      }

      // 10. Manage profiles, checkpoints GC, delete session cleans checkpoint, and Panel routes work
      const profUp = await mcp.callTool('dsh_manage_profiles', {
        action: 'upsert',
        profile: { id: 'p-demo', name: 'Demo', matchCwd: repoDir, verifyCommand: 'echo ok' },
      });
      assert.equal(profUp.profiles.length, 1);

      const cpStats = await mcp.callTool('dsh_cleanup_checkpoints', { action: 'status' });
      assert.ok(cpStats.count >= 1);

      const delSid = editTask.sessionId;
      assert.ok(fs.existsSync(path.join(store.checkpointsDir, delSid)));
      await mcp.callTool('dsh_delete_session', { sessionId: delSid });
      assert.equal(fs.existsSync(path.join(store.checkpointsDir, delSid)), false);

      // 11. Regression test: when sessionController.wait omits output.records while observeSession has [[TASK_DONE]],
      // waitForSession must recover text via observeSession and NEVER trigger false empty-reply nudges.
      const noFalseNudge = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'EMPTY_WAIT_RECORDS 防止误催',
        cwd: repoDir,
        wait: true,
      });
      assert.equal(noFalseNudge.autoContinueCount, 0);
      assert.equal(noFalseNudge.stoppedEarly, false);
      assert.match(noFalseNudge.assistantText, /\[\[TASK_DONE\]\]/);

      // Panel routes smoke check (.state / .meta / .live / .logs / .delete-completed)
      const pState = await host.callPanel(PANEL_ROUTES.state);
      assert.equal(pState.status, 200);
      assert.equal(pState.data.version, expectedSemver);
      const pLive = await host.callPanel(PANEL_ROUTES.live);
      assert.equal(pLive.status, 200);
      assert.equal(pLive.data.ok, true);
      const pMeta = await host.callPanel(PANEL_ROUTES.meta);
      assert.equal(pMeta.status, 200);
      assert.ok(pMeta.data.catalog.groups.length >= 2);

      // Batch delete completed remote sessions (must protect active `running` sessions!)
      const activeKeep = await mcp.callTool('dsh_dispatch_task', {
        prompt: 'HANG_FOREVER 保留运行中不被批量删',
        cwd: repoDir,
        wait: false,
      });
      const delBatchRes = await host.callPanel(PANEL_ROUTES.deleteCompleted, {});
      assert.equal(delBatchRes.status, 200);
      assert.ok(delBatchRes.data.deletedCount >= 1);
      assert.equal(delBatchRes.data.skippedActiveCount, 1);
      assert.ok(host.sessions.has(activeKeep.sessionId), 'active running session must be preserved');
      await mcp.callTool('dsh_cancel_session', { sessionId: activeKeep.sessionId });

      // Now clean up via MCP deleteCompleted=true
      const mcpBatchDel = await mcp.callTool('dsh_delete_session', { deleteCompleted: true });
      assert.equal(mcpBatchDel.deletedCount, 1);
      assert.equal(host.sessions.has(activeKeep.sessionId), false);
    } finally {
      mcp.close();
      adapter.dispose();
      await bridge.stop();
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });
});

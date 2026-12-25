import { detectExternalClients, installExternalClientMcp } from './client-installer.js';
import {
  DEFAULT_COMMANDER_WORKFLOW_PROMPT,
  DEFAULT_WORKER_DELIVERY_PROMPT,
  PLUGIN_ID,
  PLUGIN_VERSION,
  resolveMcpServerPath,
} from './store.js';

export const PANEL_ROUTES = Object.freeze({
  state: '/api/dsh-commander.state',
  meta: '/api/dsh-commander.meta',
  live: '/api/dsh-commander.live',
  stream: '/api/dsh-commander.stream',
  config: '/api/dsh-commander.config',
  cancel: '/api/dsh-commander.cancel',
  deleteSession: '/api/dsh-commander.delete',
  deleteCompleted: '/api/dsh-commander.delete-completed',
  bulkDelete: '/api/dsh-commander.bulk-delete',
  clear: '/api/dsh-commander.clear',
  changes: '/api/dsh-commander.changes',
  diff: '/api/dsh-commander.diff',
  rollback: '/api/dsh-commander.rollback',
  nudge: '/api/dsh-commander.nudge',
  verify: '/api/dsh-commander.verify',
  respond: '/api/dsh-commander.respond',
  logs: '/api/dsh-commander.logs',
  switchModel: '/api/dsh-commander.switch-model',
  resetModelHealth: '/api/dsh-commander.reset-model-health',
  gcCheckpoints: '/api/dsh-commander.gc-checkpoints',
  profiles: '/api/dsh-commander.profiles',
  preview: '/api/dsh-commander.preview',
  dispatch: '/api/dsh-commander.dispatch',
  installClient: '/api/dsh-commander.install-client',
  testNotify: '/api/dsh-commander.test-notify',
  testWebhook: '/api/dsh-commander.test-webhook',
  archive: '/api/dsh-commander.archive',
  promoteTask: '/api/dsh-commander.promote-task',
  worktreeCleanup: '/api/dsh-commander.worktree-cleanup',
  worktreeMerge: '/api/dsh-commander.worktree-merge',
  queue: '/api/dsh-commander.queue',
  templates: '/api/dsh-commander.templates',
  recovery: '/api/dsh-commander.recovery',
  exportReport: '/api/dsh-commander.export',
  updateStatus: '/api/dsh-commander.update-status',
});

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function readBody(request) {
  const text = await request.text();
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function errorStatus(err, fallback = 500) {
  return Number.isInteger(err?.statusCode) ? err.statusCode : fallback;
}

export function registerPanelRoutes(ctx, adapter, store, bridge, logger) {
  const services = adapter.getServices();
  const connection = services.connection;
  const register = connection?.fetch?.register;
  if (typeof register !== 'function') {
    logger?.warn?.('[dsh-commander] connection.fetch.register unavailable; panel routes skipped');
    return false;
  }

  const buildLivePayload = async () => {
    const tasks = await adapter.listTasksWithLiveStatus();
    return {
      ok: true,
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      bridge: {
        running: Boolean(bridge.server && bridge.port),
        host: '127.0.0.1',
        port: bridge.port,
        bridgeFile: store.bridgePath,
        mcpServerPath: resolveMcpServerPath(),
      },
      config: store.config,
      effectiveModel: adapter.resolveEffectiveModel(),
      dshDefaultModel: adapter.getDshDefaultModel(),
      modelHealth: adapter.getModelHealth(),
      checkpoints: adapter.getCheckpointsStatus(),
      archiveStats: adapter.getArchiveStats?.() || { count: 0, sizeBytes: 0, sizeKb: 0 },
      worktrees: adapter.listWorktrees(),
      queue: adapter.getQueueStatus?.(),
      crashRecovery: adapter.getCrashRecovery?.(),
      updateStatus: adapter.getPluginUpdateStatus?.(),
      templates: adapter.listTemplates?.(),
      tasks,
      stats: store.getStatsSummary(),
      concurrency: adapter.getConcurrencyStatus(),
    };
  };

  // Full bootstrap state (backward compatible)
  register.call(connection.fetch, {
    path: PANEL_ROUTES.state,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        const [models, live] = await Promise.all([
          adapter.listModels(),
          buildLivePayload(),
        ]);
        return jsonResponse(200, {
          ...live,
          defaultPrompts: {
            commanderWorkflowPrompt: DEFAULT_COMMANDER_WORKFLOW_PROMPT,
            workerDeliveryPrompt: DEFAULT_WORKER_DELIVERY_PROMPT,
          },
          catalog: models.catalog,
          workspaces: adapter.listWorkspaces(),
          permissionPresets: adapter.listPermissionPresets(),
          clients: detectExternalClients(),
          capabilities: adapter.capabilities(),
        });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  // Heavy static metadata (loaded on mount & manual refresh only)
  register.call(connection.fetch, {
    path: PANEL_ROUTES.meta,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        const models = await adapter.listModels();
        return jsonResponse(200, {
          ok: true,
          defaultPrompts: {
            commanderWorkflowPrompt: DEFAULT_COMMANDER_WORKFLOW_PROMPT,
            workerDeliveryPrompt: DEFAULT_WORKER_DELIVERY_PROMPT,
          },
          catalog: models.catalog,
          workspaces: adapter.listWorkspaces(),
          permissionPresets: adapter.listPermissionPresets(),
          clients: detectExternalClients(),
          capabilities: adapter.capabilities(),
        });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  // Lightweight live poll endpoint (no catalog scan, no disk scan of 5 external clients)
  register.call(connection.fetch, {
    path: PANEL_ROUTES.live,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        return jsonResponse(200, await buildLivePayload());
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  // Global real-time SSE stream for panel UI
  register.call(connection.fetch, {
    path: PANEL_ROUTES.stream,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      const encoder = new TextEncoder();
      let unsubscribe = () => {};
      let heartbeat = null;
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        try { unsubscribe(); } catch { /* ignore */ }
      };
      const stream = new ReadableStream({
        start(controller) {
          const push = (chunk) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              cleanup();
            }
          };
          push(`event: connected\ndata: ${JSON.stringify({ scope: 'global', time: new Date().toISOString() })}\n\n`);
          unsubscribe = typeof adapter.subscribeGlobal === 'function'
            ? adapter.subscribeGlobal((ev) => {
              push(`event: ${ev?.type || 'activity'}\ndata: ${JSON.stringify(ev)}\n\n`);
            })
            : adapter.subscribeSessionEvents('*', (ev) => {
              push(`event: ${ev?.type || 'activity'}\ndata: ${JSON.stringify(ev)}\n\n`);
            }, { replay: 0 });
          heartbeat = setInterval(() => {
            push(': ping\n\n');
          }, 15000);
          heartbeat.unref?.();
        },
        cancel() {
          cleanup();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.config,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const patch = await readBody(request);
        const config = store.saveConfig(patch);
        return jsonResponse(200, {
          ok: true,
          config,
          effectiveModel: adapter.resolveEffectiveModel(),
        });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.preview,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const plan = await adapter.previewDispatch(body || {});
        return jsonResponse(200, { ok: true, ...plan });
      } catch (err) {
        return jsonResponse(errorStatus(err), {
          ok: false,
          ...(err?.code ? { code: err.code } : {}),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.dispatch,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = await adapter.dispatchTask({ ...body, wait: false });
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.cancel,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = await adapter.cancelSession(body.sessionId);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.deleteSession,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = await adapter.deleteSession(body.sessionId);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.deleteCompleted,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = await adapter.deleteCompletedSessions({
          sessionIds: Array.isArray(body?.sessionIds) ? body.sessionIds : [],
        });
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.clear,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        const { remaining, removed } = store.clearCompletedTasks();
        return jsonResponse(200, { ok: true, tasks: remaining, removedCount: removed.length });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.changes,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = adapter.getTaskChanges(body.sessionId);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.diff,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = adapter.getTaskDiff(body.sessionId, {
          files: Array.isArray(body.files) ? body.files : [],
          maxChars: body.maxChars,
        });
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.rollback,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = adapter.rollbackTask(body.sessionId, {
          files: Array.isArray(body.files) ? body.files : [],
        });
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.nudge,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = await adapter.nudgeSession(body.sessionId, body.prompt);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.verify,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = await adapter.verifyTask(body.sessionId, body.verifyCommand);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.respond,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = await adapter.respondInput(body.sessionId, body);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.logs,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        return jsonResponse(200, {
          ok: true,
          sessionId: body.sessionId,
          logs: adapter.getSessionLogs(body.sessionId, body.limit || 40),
        });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.switchModel,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.sessionId || !body.provider || !body.model) {
          return jsonResponse(400, { ok: false, error: 'sessionId, provider, and model are required' });
        }
        const res = await adapter.switchSessionModel(body.sessionId, {
          provider: body.provider,
          model: body.model,
          reasoningEffort: body.reasoningEffort || '',
        });
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.resetModelHealth,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = adapter.resetModelHealth(body.modelKey || '');
        return jsonResponse(200, { ok: true, ...res, modelHealth: adapter.getModelHealth() });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.gcCheckpoints,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = adapter.runCheckpointsGc(body);
        return jsonResponse(200, { ok: true, ...res, checkpoints: adapter.getCheckpointsStatus() });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.profiles,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!Array.isArray(body?.profiles)) {
          return jsonResponse(400, { ok: false, error: 'profiles must be an array' });
        }
        const config = store.saveConfig({ workspaceProfiles: body.profiles });
        return jsonResponse(200, { ok: true, profiles: config.workspaceProfiles });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.worktreeCleanup,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = adapter.cleanupWorktree(body);
        return jsonResponse(200, {
          ok: true,
          ...res,
          worktrees: adapter.listWorktrees(),
          autoCleanedWorktrees: adapter.recentAutoCleanedWorktrees || [],
        });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.worktreeMerge,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = adapter.mergeWorktree(body);
        return jsonResponse(res?.ok === false ? 409 : 200, {
          ...res,
          worktrees: adapter.listWorktrees(),
          autoCleanedWorktrees: adapter.recentAutoCleanedWorktrees || [],
        });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.queue,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if ((request.method || 'GET').toUpperCase() === 'GET') {
          return jsonResponse(200, { ok: true, ...adapter.getQueueStatus() });
        }
        const body = await readBody(request);
        const action = String(body?.action || '').trim().toLowerCase();
        if (action === 'pause') {
          return jsonResponse(200, { ok: true, ...adapter.pauseQueue() });
        }
        if (action === 'resume') {
          return jsonResponse(200, { ok: true, ...adapter.resumeQueue() });
        }
        if (action === 'priority') {
          const res = adapter.setTaskPriority(body.sessionId, body.priority);
          return jsonResponse(200, { ok: true, ...res });
        }
        return jsonResponse(400, { ok: false, error: 'Invalid queue action; expected pause, resume, or priority' });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.templates,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if ((request.method || 'GET').toUpperCase() === 'GET') {
          return jsonResponse(200, { ok: true, templates: adapter.listTemplates() });
        }
        const body = await readBody(request);
        const action = String(body?.action || 'upsert').trim().toLowerCase();
        if (action === 'delete') {
          const res = adapter.deleteTemplate(body.id);
          return jsonResponse(200, { ok: true, ...res });
        }
        const tpl = body?.template && typeof body.template === 'object' ? body.template : body;
        const res = adapter.upsertTemplate(tpl);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.recovery,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if ((request.method || 'GET').toUpperCase() === 'GET') {
          return jsonResponse(200, { ok: true, candidates: adapter.getCrashRecovery() });
        }
        const body = await readBody(request);
        const action = String(body?.action || '').trim().toLowerCase();
        if (action === 'dismiss') {
          const res = adapter.dismissCrashRecovery(body.sessionId);
          return jsonResponse(200, { ok: true, ...res });
        }
        if (action === 'resume') {
          const res = await adapter.resumeCrashedTask(body.sessionId);
          return jsonResponse(200, { ok: true, ...res });
        }
        return jsonResponse(400, { ok: false, error: 'Invalid recovery action; expected dismiss or resume' });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.exportReport,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        let format = 'json';
        if ((request.method || 'GET').toUpperCase() === 'POST') {
          const body = await readBody(request);
          format = String(body?.format || 'json').toLowerCase();
        } else {
          const url = new URL(request.url || 'http://127.0.0.1/');
          format = String(url.searchParams.get('format') || 'json').toLowerCase();
        }
        const report = adapter.exportStatsReport(format);
        const isMd = format === 'markdown' || format === 'md';
        return new Response(report, {
          status: 200,
          headers: {
            'Content-Type': isMd ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.updateStatus,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        return jsonResponse(200, { ok: true, ...adapter.getPluginUpdateStatus() });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.bulkDelete,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = await adapter.bulkDeleteSessions(body?.sessionIds);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.installClient,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body.clientId) return jsonResponse(400, { ok: false, error: 'clientId is required' });
        const res = installExternalClientMcp(body.clientId);
        return jsonResponse(200, { ...res, clients: detectExternalClients() });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.testNotify,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        const res = await adapter.testNotification();
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.testWebhook,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = await adapter.testWebhook(body || {});
        return jsonResponse(200, { ok: Boolean(res.sent), ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.archive,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url, 'http://127.0.0.1');
        const res = await adapter.searchArchivedTasks({
          query: url.searchParams.get('query') || '',
          status: url.searchParams.get('status') || '',
          project: url.searchParams.get('project') || '',
          limit: Number(url.searchParams.get('limit')) || 50,
          mode: url.searchParams.get('mode') || '',
          cursor: url.searchParams.get('cursor') || '',
        });
        return jsonResponse(200, { ok: true, stats: adapter.getArchiveStats(), ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err), {
          ok: false,
          ...(err?.code ? { code: err.code } : {}),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.promoteTask,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        if (!body?.sessionId) return jsonResponse(400, { ok: false, error: 'sessionId is required' });
        const res = adapter.promoteTask(body.sessionId, {
          target: body.target || 'template',
          id: body.id || '',
          name: body.name || '',
        });
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(errorStatus(err, 400), { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  return true;
}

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
  config: '/api/dsh-commander.config',
  cancel: '/api/dsh-commander.cancel',
  deleteSession: '/api/dsh-commander.delete',
  deleteCompleted: '/api/dsh-commander.delete-completed',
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
  dispatch: '/api/dsh-commander.dispatch',
  installClient: '/api/dsh-commander.install-client',
  testNotify: '/api/dsh-commander.test-notify',
  worktreeCleanup: '/api/dsh-commander.worktree-cleanup',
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
  try {
    const text = await request.text();
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    return {};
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
      worktrees: adapter.listWorktrees(),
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
    path: PANEL_ROUTES.dispatch,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readBody(request);
        const res = await adapter.dispatchTask({ wait: false, ...body });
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
        const config = store.saveConfig({ workspaceProfiles: Array.isArray(body.profiles) ? body.profiles : [] });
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
        return jsonResponse(200, { ok: true, ...res, worktrees: adapter.listWorktrees() });
      } catch (err) {
        return jsonResponse(errorStatus(err), { ok: false, error: err instanceof Error ? err.message : String(err) });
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

  return true;
}

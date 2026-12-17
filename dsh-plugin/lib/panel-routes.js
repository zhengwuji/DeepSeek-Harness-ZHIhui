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
  config: '/api/dsh-commander.config',
  cancel: '/api/dsh-commander.cancel',
  clear: '/api/dsh-commander.clear',
  changes: '/api/dsh-commander.changes',
  rollback: '/api/dsh-commander.rollback',
  nudge: '/api/dsh-commander.nudge',
  verify: '/api/dsh-commander.verify',
  installClient: '/api/dsh-commander.install-client',
  testNotify: '/api/dsh-commander.test-notify',
});

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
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

export function registerPanelRoutes(ctx, adapter, store, bridge, logger) {
  const services = adapter.getServices();
  const connection = services.connection;
  const register = connection?.fetch?.register;
  if (typeof register !== 'function') {
    logger?.warn?.('[dsh-commander] connection.fetch.register unavailable; panel routes skipped');
    return false;
  }

  register.call(connection.fetch, {
    path: PANEL_ROUTES.state,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        const [models, tasks] = await Promise.all([
          adapter.listModels(),
          adapter.listTasksWithLiveStatus(),
        ]);
        const mcpServerPath = resolveMcpServerPath();
        return jsonResponse(200, {
          ok: true,
          plugin: PLUGIN_ID,
          version: PLUGIN_VERSION,
          bridge: {
            running: Boolean(bridge.server && bridge.port),
            host: '127.0.0.1',
            port: bridge.port,
            bridgeFile: store.bridgePath,
            mcpServerPath,
          },
          config: store.config,
          defaultPrompts: {
            commanderWorkflowPrompt: DEFAULT_COMMANDER_WORKFLOW_PROMPT,
            workerDeliveryPrompt: DEFAULT_WORKER_DELIVERY_PROMPT,
          },
          effectiveModel: models.effective,
          dshDefaultModel: models.dshDefault,
          catalog: models.catalog,
          workspaces: adapter.listWorkspaces(),
          permissionPresets: adapter.listPermissionPresets(),
          tasks,
          stats: store.getStatsSummary(),
          concurrency: adapter.getConcurrencyStatus(),
          clients: detectExternalClients(),
          capabilities: adapter.capabilities(),
        });
      } catch (err) {
        return jsonResponse(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(400, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  register.call(connection.fetch, {
    path: PANEL_ROUTES.clear,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        const tasks = store.clearCompletedTasks();
        return jsonResponse(200, { ok: true, tasks });
      } catch (err) {
        return jsonResponse(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        const res = adapter.rollbackTask(body.sessionId);
        return jsonResponse(200, { ok: true, ...res });
      } catch (err) {
        return jsonResponse(err?.statusCode || 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(err?.statusCode || 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(err?.statusCode || 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(err?.statusCode || 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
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
        return jsonResponse(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  });

  return true;
}

import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { detectExternalClients, installExternalClientMcp } from './client-installer.js';
import { DEFAULT_PORT, PLUGIN_ID, PLUGIN_VERSION } from './store.js';

const MAX_BODY_BYTES = 25 * 1024 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large (max 25MB)'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function isTokenValid(expected, header) {
  if (!header || typeof header !== 'string') return false;
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(match[1].trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class CommanderBridgeServer {
  constructor(adapter, store, logger) {
    this.adapter = adapter;
    this.store = store;
    this.logger = logger;
    this.server = null;
    this.port = null;
  }

  async start() {
    if (this.server) return this.port;
    const preferredPort = Number.isInteger(this.store.config.port) ? this.store.config.port : DEFAULT_PORT;

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    const listenOn = (port) => new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });

    try {
      this.port = await listenOn(preferredPort);
    } catch (err) {
      if (preferredPort !== 0 && (err?.code === 'EADDRINUSE' || err?.code === 'EACCES')) {
        this.logger?.warn?.(`[dsh-commander] port ${preferredPort} unavailable (${err.code}), falling back to ephemeral port`);
        this.port = await listenOn(0);
      } else {
        throw err;
      }
    }

    this.server = server;
    this.store.writeBridgeInfo(this.port);
    this.logger?.info?.(`[dsh-commander] local bridge listening on http://127.0.0.1:${this.port}`);
    return this.port;
  }

  async stop() {
    this.store.removeBridgeInfo();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = null;
    await new Promise((resolve) => {
      srv.close(() => resolve());
    });
  }

  async handleRequest(req, res) {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (!isTokenValid(this.store.token, req.headers.authorization)) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized: missing or invalid Bearer token' });
      }

      if (method === 'GET' && pathname === '/v1/health') {
        const tasks = await this.adapter.listTasksWithLiveStatus();
        return sendJson(res, 200, {
          ok: true,
          plugin: PLUGIN_ID,
          version: PLUGIN_VERSION,
          port: this.port,
          pid: process.pid,
          enabled: this.store.config.enabled,
          effectiveModel: this.adapter.resolveEffectiveModel(),
          dshDefaultModel: this.adapter.getDshDefaultModel(),
          roleModels: this.store.config.roleModels,
          autoVisionSwitch: this.store.config.autoVisionSwitch,
          autoEscalateOnRetry: this.store.config.autoEscalateOnRetry,
          autoFallbackEnabled: this.store.config.autoFallbackEnabled,
          fallbackModels: this.store.config.fallbackModels,
          favoriteModels: this.store.config.favoriteModels,
          autoCheckpoint: this.store.config.autoCheckpoint,
          autoContinueEnabled: this.store.config.autoContinueEnabled,
          maxAutoContinues: this.store.config.maxAutoContinues,
          autoVerifyEnabled: this.store.config.autoVerifyEnabled,
          defaultVerifyCommand: this.store.config.defaultVerifyCommand,
          budgetGuard: {
            enabled: this.store.config.budgetGuardEnabled,
            maxTaskTokens: this.store.config.maxTaskTokens,
            maxTaskTurns: this.store.config.maxTaskTurns,
            maxTaskDurationMin: this.store.config.maxTaskDurationMin,
          },
          concurrency: this.adapter.getConcurrencyStatus(),
          desktopNotificationsEnabled: this.store.config.desktopNotificationsEnabled,
          stallThresholdSec: this.store.config.stallThresholdSec,
          permissionPreset: this.adapter.resolveBestPermissionPreset(this.store.config.permissionPreset),
          workspaceCount: this.adapter.listWorkspaces().length,
          runningTasks: tasks.filter((t) => t.status === 'running').length,
          stalledTasks: tasks.filter((t) => t.isStalled).length,
          workflowPrompt: this.store.config.commanderWorkflowPrompt,
          workerDeliveryPrompt: this.store.config.workerDeliveryPrompt,
          autoAttachWorkerPrompt: this.store.config.autoAttachWorkerPrompt,
          capabilities: this.adapter.capabilities(),
        });
      }

      if (method === 'GET' && pathname === '/v1/prompt') {
        return sendJson(res, 200, {
          ok: true,
          plugin: PLUGIN_ID,
          version: PLUGIN_VERSION,
          effectiveModel: this.adapter.resolveEffectiveModel(),
          workflowPrompt: this.store.config.commanderWorkflowPrompt,
          workerDeliveryPrompt: this.store.config.workerDeliveryPrompt,
          autoAttachWorkerPrompt: this.store.config.autoAttachWorkerPrompt,
        });
      }

      if (method === 'GET' && pathname === '/v1/stats') {
        return sendJson(res, 200, {
          ok: true,
          stats: this.store.getStatsSummary(),
          concurrency: this.adapter.getConcurrencyStatus(),
        });
      }

      if (method === 'GET' && pathname === '/v1/clients') {
        return sendJson(res, 200, {
          ok: true,
          clients: detectExternalClients(),
        });
      }

      if (method === 'POST' && pathname === '/v1/clients/install') {
        const body = await readJsonBody(req);
        const result = installExternalClientMcp(body.clientId);
        return sendJson(res, 200, { ...result, clients: detectExternalClients() });
      }

      if (method === 'POST' && pathname === '/v1/notify-test') {
        const result = await this.adapter.testNotification();
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'GET' && pathname === '/v1/models') {
        const models = await this.adapter.listModels();
        return sendJson(res, 200, { ok: true, ...models });
      }

      if (method === 'GET' && pathname === '/v1/workspaces') {
        return sendJson(res, 200, {
          ok: true,
          workspaces: this.adapter.listWorkspaces(),
          defaultWorkspaceId: this.store.config.defaultWorkspaceId,
          permissionPresets: this.adapter.listPermissionPresets(),
        });
      }

      if (method === 'GET' && pathname === '/v1/tasks') {
        const tasks = await this.adapter.listTasksWithLiveStatus();
        return sendJson(res, 200, { ok: true, tasks });
      }

      if (method === 'POST' && pathname === '/v1/dispatch') {
        const body = await readJsonBody(req);
        const result = await this.adapter.dispatchTask(body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/v1/dispatch-batch') {
        const body = await readJsonBody(req);
        const result = await this.adapter.dispatchBatch(body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/v1/followup') {
        const body = await readJsonBody(req);
        if (!body.sessionId) {
          return sendJson(res, 400, { ok: false, error: 'sessionId is required for followup' });
        }
        const result = await this.adapter.dispatchTask(body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/v1/config') {
        const body = await readJsonBody(req);
        const config = this.store.saveConfig(body);
        return sendJson(res, 200, {
          ok: true,
          config,
          effectiveModel: this.adapter.resolveEffectiveModel(),
        });
      }

      const sessionMatch = pathname.match(/^\/v1\/session\/([^/]+)\/(status|wait|messages|cancel|changes|rollback|switch-model|nudge|verify)$/);
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        const action = sessionMatch[2];

        if (method === 'GET' && action === 'status') {
          const state = await this.adapter.readSessionState(sessionId);
          return sendJson(res, 200, { ok: true, ...state });
        }

        if (method === 'POST' && action === 'wait') {
          const body = await readJsonBody(req);
          const result = await this.adapter.waitForSession(sessionId, body);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'GET' && action === 'messages') {
          const limit = Number(url.searchParams.get('limit') || '30');
          const result = await this.adapter.getSessionMessages(sessionId, limit);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'cancel') {
          const result = await this.adapter.cancelSession(sessionId);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'GET' && action === 'changes') {
          const result = this.adapter.getTaskChanges(sessionId);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'rollback') {
          const result = this.adapter.rollbackTask(sessionId);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'switch-model') {
          const body = await readJsonBody(req);
          const result = await this.adapter.switchSessionModel(sessionId, body);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'nudge') {
          const body = await readJsonBody(req);
          const result = await this.adapter.nudgeSession(sessionId, body.prompt);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'verify') {
          const body = await readJsonBody(req);
          const result = await this.adapter.verifyTask(sessionId, body.verifyCommand);
          return sendJson(res, 200, { ok: true, ...result });
        }
      }

      return sendJson(res, 404, { ok: false, error: `Unknown route: ${method} ${pathname}` });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const message = err instanceof Error ? err.message : String(err);
      this.logger?.warn?.(`[dsh-commander] bridge error (${status}): ${message}`);
      return sendJson(res, status, { ok: false, error: message });
    }
  }
}

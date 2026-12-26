import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { detectExternalClients, installExternalClientMcp, verifyMcpStdio } from './client-installer.js';
import { BRIDGE_PROTOCOL_VERSION, DEFAULT_PORT, PLUGIN_ID, PLUGIN_VERSION, resolveMcpServerPath } from './store.js';

const __bridgeDir = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_DASHBOARD_PATH = path.resolve(__bridgeDir, '..', 'runtime', 'dashboard.html');

const BODY_READ_TIMEOUT_MS = 15_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 600;
const ALLOWED_LOCAL_HOST_RE = /^(?:\[::1\]|127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;
const ALLOWED_LOCAL_ORIGIN_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

function isAllowedLocalHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  return ALLOWED_LOCAL_HOST_RE.test(hostHeader.trim());
}

function getAllowedCorsOrigin(originHeader) {
  if (!originHeader || typeof originHeader !== 'string') return '';
  const trimmed = originHeader.trim();
  return ALLOWED_LOCAL_ORIGIN_RE.test(trimmed) ? trimmed : '';
}

function clampQueryInt(raw, fallback, min, max) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, timeoutMs = BODY_READ_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      done(reject, Object.assign(new Error(`Request body read timeout (${timeoutMs}ms)`), { statusCode: 408 }));
      req.destroy();
    }, timeoutMs);
    timer.unref?.();

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > 20 * 1024 * 1024) {
        done(reject, Object.assign(new Error('Request body too large (max 20MB)'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return done(resolve, {});
      try {
        done(resolve, JSON.parse(raw));
      } catch {
        done(reject, Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => done(reject, err));
    req.on('close', () => {
      if (!settled) {
        done(reject, Object.assign(new Error('Request aborted before body completed'), { statusCode: 400 }));
      }
    });
  });
}

function isTokenValid(expected, header) {
  if (!header || typeof header !== 'string') return false;
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(m[1].trim(), 'utf8');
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
    this._stopped = false;
    this.activeSseResponses = new Set();
    this.requestTimestamps = [];
    this.seenCallers = new Map(); // callerId -> { caller, mcpVersion, mcpHash, stale, lastSeenAt }
    this.rateLimitWindowMs = RATE_LIMIT_WINDOW_MS;
    this.rateLimitMax = RATE_LIMIT_MAX_REQUESTS;
  }

  _recordCaller(req) {
    const caller = String(req.headers['x-dsh-caller'] || '').trim().slice(0, 64);
    const mcpVersion = String(req.headers['x-dsh-mcp-version'] || '').trim().slice(0, 32);
    const mcpHash = String(req.headers['x-dsh-mcp-hash'] || '').trim().slice(0, 32);
    if (!caller && !mcpVersion && !mcpHash) return;
    const key = caller || 'unknown';
    const expectedHash = this.store.expectedMcpHash || '';
    const stale = Boolean(
      (mcpVersion && mcpVersion !== PLUGIN_VERSION)
      || (expectedHash && mcpHash && mcpHash !== expectedHash),
    );
    this.seenCallers.set(key, {
      caller: key,
      mcpVersion,
      mcpHash,
      stale,
      lastSeenAt: new Date().toISOString(),
    });
  }

  _getStaleCallers() {
    return [...this.seenCallers.values()].filter((c) => c.stale);
  }

  _resolveAuthScope(authHeader) {
    if (isTokenValid(this.store.token, authHeader)) return 'commander';
    if (
      this.store.config.readonlyEnabled
      && this.store.readonlyToken
      && isTokenValid(this.store.readonlyToken, authHeader)
    ) {
      return 'readonly';
    }
    return '';
  }

  _checkRateLimit() {
    const now = Date.now();
    const cutoff = now - this.rateLimitWindowMs;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0] <= cutoff) {
      this.requestTimestamps.shift();
    }
    if (this.requestTimestamps.length >= this.rateLimitMax) {
      const retryAfterSec = Math.max(1, Math.ceil((this.requestTimestamps[0] + this.rateLimitWindowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    this.requestTimestamps.push(now);
    return { allowed: true, retryAfterSec: 0 };
  }

  async start() {
    this._stopped = false;
    if (this.server) return this.port;
    const preferredPort = Number.isInteger(this.store.config.port) ? this.store.config.port : DEFAULT_PORT;

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    // Disable Node's default 300s request timeout so long wait / verify / batch calls never get dropped mid-flight
    server.requestTimeout = 0;
    server.headersTimeout = 60000;
    server.keepAliveTimeout = 65000;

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

    let boundPort = null;
    try {
      boundPort = await listenOn(preferredPort);
    } catch (err) {
      if (this._stopped) {
        try { server.close(); } catch { /* ignore */ }
        return null;
      }
      if (preferredPort !== 0 && (err?.code === 'EADDRINUSE' || err?.code === 'EACCES')) {
        this.logger?.warn?.(`[dsh-commander] port ${preferredPort} unavailable (${err.code}), falling back to ephemeral port`);
        boundPort = await listenOn(0);
      } else {
        throw err;
      }
    }

    if (this._stopped) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
      return null;
    }

    this.port = boundPort;
    this.server = server;
    this.store.writeBridgeInfo(this.port);
    this.logger?.info?.(`[dsh-commander] local bridge listening on http://127.0.0.1:${this.port}`);
    return this.port;
  }

  async stop() {
    this._stopped = true;
    this.store.removeBridgeInfo();
    for (const res of [...this.activeSseResponses]) {
      try {
        if (!res.writableEnded && !res.destroyed) res.end();
      } catch { /* ignore */ }
      try {
        if (!res.destroyed) res.destroy();
      } catch { /* ignore */ }
    }
    this.activeSseResponses.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = null;
    srv.closeAllConnections?.();
    await new Promise((resolve) => {
      srv.close(() => resolve());
    });
  }

  _attachSseStream(req, res, { connectedPayload, subscribe, extraHeaders = {} }) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...extraHeaders,
    });
    this.activeSseResponses.add(res);

    let backpressured = false;
    let cleaned = false;
    const onDrain = () => { backpressured = false; };
    res.on('drain', onDrain);

    const safeWrite = (chunk, { allowDrop = true } = {}) => {
      if (cleaned || res.writableEnded || res.destroyed) return false;
      if (backpressured && allowDrop) return false;
      try {
        const ok = res.write(chunk);
        if (!ok) backpressured = true;
        return ok;
      } catch {
        cleanup();
        return false;
      }
    };

    safeWrite(`event: connected\ndata: ${JSON.stringify(connectedPayload)}\n\n`, { allowDrop: false });

    const unsubscribe = subscribe((ev) => {
      safeWrite(`event: ${ev?.type || 'activity'}\ndata: ${JSON.stringify(ev)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      safeWrite(': ping\n\n', { allowDrop: true });
    }, 15000);
    heartbeat.unref?.();

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      res.off('drain', onDrain);
      this.activeSseResponses.delete(res);
      try { unsubscribe?.(); } catch { /* ignore */ }
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  handleSseStream(req, res, sessionId, extraHeaders = {}) {
    this._attachSseStream(req, res, {
      connectedPayload: { sessionId, time: new Date().toISOString() },
      extraHeaders,
      subscribe: (listener) => this.adapter.subscribeSessionEvents(sessionId, listener, { replay: 20 }),
    });
  }

  handleGlobalSseStream(req, res, extraHeaders = {}) {
    this._attachSseStream(req, res, {
      connectedPayload: { scope: 'global', time: new Date().toISOString() },
      extraHeaders,
      subscribe: (listener) => (typeof this.adapter.subscribeGlobal === 'function'
        ? this.adapter.subscribeGlobal(listener)
        : this.adapter.subscribeSessionEvents('*', listener, { replay: 0 })),
    });
  }

  async handleRequest(req, res) {
    const reqAbort = new AbortController();
    // Note: in Node 18+, `req.on('close')` fires right after the POST body finishes reading;
    // listen on `res.on('close')` so we ONLY abort when the client disconnects before response ends.
    res.on('close', () => {
      if (!res.writableEnded) reqAbort.abort();
    });

    const allowedOrigin = getAllowedCorsOrigin(req.headers.origin);
    const corsHeaders = allowedOrigin
      ? { 'Access-Control-Allow-Origin': allowedOrigin, Vary: 'Origin' }
      : {};

    try {
      if (!isAllowedLocalHost(req.headers.host)) {
        return sendJson(res, 403, { ok: false, error: 'Forbidden: invalid Host header' });
      }

      const method = (req.method || 'GET').toUpperCase();
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (method === 'OPTIONS') {
        if (req.headers.origin && !allowedOrigin) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: CORS origin not allowed' });
        }
        res.writeHead(204, {
          ...corsHeaders,
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-dsh-caller, x-dsh-mcp-version, x-dsh-mcp-hash',
          'Access-Control-Max-Age': '600',
        });
        res.end();
        return;
      }

      // Enforce Origin restriction on non-OPTIONS requests too (blocks browser CSRF from foreign origins)
      if (req.headers.origin && !allowedOrigin) {
        return sendJson(res, 403, { ok: false, error: 'Forbidden: origin not allowed' });
      }

      // Universal local Web UI shell (zero secrets embedded; API calls still require Bearer token)
      if (method === 'GET' && (pathname === '/ui' || pathname === '/ui/')) {
        const stagedPath = path.join(this.store.runtimeDir, 'dashboard.html');
        const htmlPath = fs.existsSync(stagedPath) ? stagedPath : BUNDLED_DASHBOARD_PATH;
        if (!fs.existsSync(htmlPath)) {
          return sendJson(res, 404, { ok: false, error: 'Web UI dashboard.html not found' });
        }
        const htmlBuf = fs.readFileSync(htmlPath);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': htmlBuf.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(htmlBuf);
        return;
      }

      const authScope = this._resolveAuthScope(req.headers.authorization);
      if (!authScope) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized: missing or invalid Bearer token' }, corsHeaders);
      }

      this._recordCaller(req);

      // Strict server-side route allowlist for `readonly` scope (cannot dispatch/approve/rollback/config)
      if (authScope === 'readonly') {
        const isAllowedReadonly = (
          (method === 'GET' && pathname === '/v1/health')
          || (method === 'GET' && pathname === '/v1/readonly/tasks')
          || (method === 'GET' && /^\/v1\/readonly\/task\/[^/]+$/.test(pathname))
        );
        if (!isAllowedReadonly) {
          return sendJson(res, 403, {
            ok: false,
            code: 'SCOPE_FORBIDDEN',
            error: 'Read-only credential is not permitted to access this endpoint',
          }, corsHeaders);
        }
      }

      if (pathname !== '/v1/stream' && pathname !== '/v1/health') {
        const rl = this._checkRateLimit();
        if (!rl.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: 'Too many requests; rate limit exceeded' },
            { ...corsHeaders, 'Retry-After': String(rl.retryAfterSec) },
          );
        }
      }

      if (method === 'GET' && pathname === '/v1/stream') {
        this.handleGlobalSseStream(req, res, corsHeaders);
        return;
      }

      if (method === 'GET' && pathname === '/v1/health') {
        if (authScope === 'readonly') {
          const roTasks = await this.adapter.listReadonlyTasks();
          return sendJson(res, 200, {
            ok: true,
            scope: 'readonly',
            plugin: PLUGIN_ID,
            version: PLUGIN_VERSION,
            bridgeProtocolVersion: BRIDGE_PROTOCOL_VERSION,
            authorizedProjectsCount: (this.store.config.readonlyAllowedProjects || []).length,
            visibleTasksCount: roTasks.length,
          }, corsHeaders);
        }
        const tasks = await this.adapter.listTasksWithLiveStatus();
        const includeTasks = url.searchParams.get('includeTasks') === '1';
        return sendJson(res, 200, {
          ok: true,
          scope: 'commander',
          plugin: PLUGIN_ID,
          version: PLUGIN_VERSION,
          bridgeProtocolVersion: BRIDGE_PROTOCOL_VERSION,
          expectedMcpHash: this.store.expectedMcpHash || '',
          expectedReadonlyMcpHash: this.store.expectedReadonlyMcpHash || '',
          staleCallers: this._getStaleCallers(),
          readonly: {
            enabled: Boolean(this.store.config.readonlyEnabled),
            tokenActive: Boolean(this.store.config.readonlyEnabled && this.store.readonlyToken),
            allowedProjectsCount: (this.store.config.readonlyAllowedProjects || []).length,
          },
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
          modelHealth: this.adapter.getModelHealth(),
          autoCheckpoint: this.store.config.autoCheckpoint,
          checkpoints: this.adapter.getCheckpointsStatus(),
          autoContinueEnabled: this.store.config.autoContinueEnabled,
          maxAutoContinues: this.store.config.maxAutoContinues,
          autoVerifyEnabled: this.store.config.autoVerifyEnabled,
          defaultVerifyCommand: this.store.config.defaultVerifyCommand,
          verifyTimeoutSec: this.store.config.verifyTimeoutSec,
          budgetGuard: {
            enabled: this.store.config.budgetGuardEnabled,
            maxTaskTokens: this.store.config.maxTaskTokens,
            maxTaskTurns: this.store.config.maxTaskTurns,
            maxTaskDurationMin: this.store.config.maxTaskDurationMin,
          },
          concurrency: this.adapter.getConcurrencyStatus(),
          desktopNotificationsEnabled: this.store.config.desktopNotificationsEnabled,
          notifySound: this.store.config.notifySound,
          stallThresholdSec: this.store.config.stallThresholdSec,
          permissionPreset: this.adapter.resolveBestPermissionPreset(this.store.config.permissionPreset),
          unmatchedWorkspacePolicy: this.store.config.unmatchedWorkspacePolicy,
          autoTitleEnabled: this.store.config.autoTitleEnabled,
          autoTitlePrefix: this.store.config.autoTitlePrefix,
          workspaceProfilesCount: (this.store.config.workspaceProfiles || []).length,
          workspaceCount: this.adapter.listWorkspaces().length,
          runningTasks: tasks.filter((t) => t.status === 'running').length,
          pendingApprovalTasks: tasks.filter((t) => t.status === 'input-required').length,
          stalledTasks: tasks.filter((t) => t.isStalled).length,
          ...(includeTasks ? { tasks: tasks.slice(0, 15) } : {}),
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
          modelHealth: this.adapter.getModelHealth(),
          checkpoints: this.adapter.getCheckpointsStatus(),
        });
      }

      if (method === 'GET' && pathname === '/v1/model-health') {
        return sendJson(res, 200, {
          ok: true,
          ...this.adapter.getModelHealth(),
        });
      }

      if (method === 'POST' && pathname === '/v1/model-health/reset') {
        const body = await readJsonBody(req);
        const result = this.adapter.resetModelHealth(body.modelKey || '');
        return sendJson(res, 200, {
          ok: true,
          ...result,
          modelHealth: this.adapter.getModelHealth(),
        });
      }

      if (method === 'GET' && pathname === '/v1/checkpoints') {
        return sendJson(res, 200, {
          ok: true,
          ...this.adapter.getCheckpointsStatus(),
        });
      }

      if (method === 'POST' && pathname === '/v1/checkpoints/gc') {
        const body = await readJsonBody(req);
        const result = this.adapter.runCheckpointsGc(body);
        return sendJson(res, 200, {
          ok: true,
          ...result,
          checkpoints: this.adapter.getCheckpointsStatus(),
        });
      }

      if (method === 'GET' && pathname === '/v1/profiles') {
        return sendJson(res, 200, {
          ok: true,
          profiles: this.store.config.workspaceProfiles || [],
        });
      }

      if (method === 'POST' && pathname === '/v1/profiles') {
        const body = await readJsonBody(req);
        const action = body.action || 'replace';
        let nextProfiles = [...(this.store.config.workspaceProfiles || [])];
        if (action === 'replace' && Array.isArray(body.profiles)) {
          nextProfiles = body.profiles;
        } else if (action === 'upsert' && body.profile) {
          const idx = nextProfiles.findIndex((p) => p.id && p.id === body.profile.id);
          if (idx >= 0) nextProfiles[idx] = { ...nextProfiles[idx], ...body.profile };
          else nextProfiles.push(body.profile);
        } else if (action === 'delete' && body.id) {
          nextProfiles = nextProfiles.filter((p) => p.id !== body.id);
        } else {
          return sendJson(res, 400, { ok: false, error: 'Invalid profiles request; pass { profiles: [...] } or { action: "upsert"|"delete", ... }' });
        }
        const config = this.store.saveConfig({ workspaceProfiles: nextProfiles });
        return sendJson(res, 200, {
          ok: true,
          profiles: config.workspaceProfiles,
        });
      }

      if (method === 'GET' && pathname === '/v1/worktrees') {
        return sendJson(res, 200, {
          ok: true,
          worktrees: this.adapter.listWorktrees(),
          autoCleanedWorktrees: this.adapter.recentAutoCleanedWorktrees || [],
        });
      }

      if (method === 'GET' && pathname === '/v1/stats/export') {
        const format = String(url.searchParams.get('format') || 'json').toLowerCase();
        const report = this.adapter.exportStatsReport(format);
        if (res.writableEnded || res.destroyed) return;
        const isMd = format === 'markdown' || format === 'md';
        res.writeHead(200, {
          'Content-Type': isMd ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(report, 'utf8'),
          'Cache-Control': 'no-store',
          ...corsHeaders,
        });
        res.end(report);
        return;
      }

      if (method === 'GET' && pathname === '/v1/update-status') {
        return sendJson(res, 200, {
          ok: true,
          ...this.adapter.getPluginUpdateStatus(),
        }, corsHeaders);
      }

      if (method === 'GET' && pathname === '/v1/queue') {
        return sendJson(res, 200, {
          ok: true,
          ...this.adapter.getQueueStatus(),
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/queue/pause') {
        return sendJson(res, 200, {
          ok: true,
          ...this.adapter.pauseQueue(),
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/queue/resume') {
        return sendJson(res, 200, {
          ok: true,
          ...this.adapter.resumeQueue(),
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/queue/priority') {
        const body = await readJsonBody(req);
        const result = this.adapter.setTaskPriority(body.sessionId, body.priority);
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      if (method === 'GET' && pathname === '/v1/recovery') {
        return sendJson(res, 200, {
          ok: true,
          candidates: this.adapter.getCrashRecovery(),
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/recovery/dismiss') {
        const body = await readJsonBody(req);
        const result = this.adapter.dismissCrashRecovery(body.sessionId);
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/recovery/resume') {
        const body = await readJsonBody(req);
        const result = await this.adapter.resumeCrashedTask(body.sessionId);
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      if (method === 'GET' && pathname === '/v1/templates') {
        return sendJson(res, 200, {
          ok: true,
          templates: this.adapter.listTemplates(),
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/templates') {
        const body = await readJsonBody(req);
        const tpl = body?.template && typeof body.template === 'object' ? body.template : body;
        const result = this.adapter.upsertTemplate(tpl);
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      const tplDeleteMatch = pathname.match(/^\/v1\/templates\/([^/]+)$/);
      if (method === 'DELETE' && tplDeleteMatch) {
        const id = decodeURIComponent(tplDeleteMatch[1]);
        const result = this.adapter.deleteTemplate(id);
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/worktrees/merge') {
        const body = await readJsonBody(req);
        const result = this.adapter.mergeWorktree(body);
        return sendJson(res, result?.ok === false ? 409 : 200, { ...result }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/worktree/cleanup') {
        const body = await readJsonBody(req);
        const result = this.adapter.cleanupWorktree(body);
        return sendJson(res, 200, { ok: true, ...result });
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

      if (method === 'POST' && pathname === '/v1/sessions/delete-completed') {
        const body = await readJsonBody(req);
        const result = await this.adapter.deleteCompletedSessions({
          sessionIds: Array.isArray(body?.sessionIds) ? body.sessionIds : [],
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'GET' && pathname === '/v1/archive') {
        const query = url.searchParams.get('query') || '';
        const status = url.searchParams.get('status') || '';
        const project = url.searchParams.get('project') || '';
        const mode = url.searchParams.get('mode') || '';
        const cursor = url.searchParams.get('cursor') || '';
        const limit = clampQueryInt(url.searchParams.get('limit'), 50, 1, 200);
        const searchRes = await this.adapter.searchArchivedTasks({ query, status, project, limit, mode, cursor });
        return sendJson(res, 200, {
          ok: true,
          stats: this.adapter.getArchiveStats(),
          ...searchRes,
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/webhook/test') {
        const body = await readJsonBody(req);
        const result = await this.adapter.testWebhook(body || {});
        return sendJson(res, 200, { ok: Boolean(result.sent), ...result }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/task/promote') {
        const body = await readJsonBody(req);
        if (!body?.sessionId) {
          return sendJson(res, 400, { ok: false, error: 'sessionId is required' });
        }
        const result = this.adapter.promoteTask(body.sessionId, {
          target: body.target || 'template',
          id: body.id || '',
          name: body.name || '',
        });
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/dispatch/preview') {
        const body = await readJsonBody(req);
        const plan = await this.adapter.previewDispatch(body || {});
        return sendJson(res, 200, { ok: true, ...plan }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/dispatch') {
        const body = await readJsonBody(req);
        const dispatchPayload = {
          ...body,
          ...(body?.templateId !== undefined ? { templateId: body.templateId } : {}),
          ...(body?.priority !== undefined ? { priority: body.priority } : {}),
        };
        const clientSource = String(req.headers['x-dsh-caller'] || body?.clientSource || 'bridge').trim();
        const result = await this.adapter.dispatchTask(dispatchPayload, reqAbort.signal, { clientSource });
        return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/dispatch-batch') {
        const body = await readJsonBody(req);
        if (body?.requireIsolation !== undefined && typeof body.requireIsolation !== 'boolean') {
          return sendJson(res, 400, { ok: false, code: 'INVALID_REQUIRE_ISOLATION', error: 'requireIsolation must be a boolean' });
        }
        const result = await this.adapter.dispatchBatch(body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/v1/batches') {
        const body = await readJsonBody(req);
        if (body?.requireIsolation !== undefined && typeof body.requireIsolation !== 'boolean') {
          return sendJson(res, 400, { ok: false, code: 'INVALID_REQUIRE_ISOLATION', error: 'requireIsolation must be a boolean' });
        }
        const result = await this.adapter.startBatchAsync(body || {});
        return sendJson(res, 202, { ok: true, ...result });
      }

      const batchMatch = pathname.match(/^\/v1\/batches\/([^/]+)(\/cancel)?$/);
      if (batchMatch) {
        const batchId = decodeURIComponent(batchMatch[1]);
        const isCancel = Boolean(batchMatch[2]);
        if (method === 'GET' && !isCancel) {
          const batch = this.adapter.getBatchStatus(batchId);
          if (!batch) {
            return sendJson(res, 404, { ok: false, code: 'BATCH_NOT_FOUND', error: `Batch "${batchId}" not found` });
          }
          return sendJson(res, 200, { ok: true, batch });
        }
        if (method === 'POST' && isCancel) {
          const result = await this.adapter.cancelBatch(batchId);
          return sendJson(res, 200, result);
        }
      }

      if (method === 'GET' && pathname === '/v1/readonly/tasks') {
        const items = await this.adapter.listReadonlyTasks();
        return sendJson(res, 200, { ok: true, scope: 'readonly', count: items.length, tasks: items }, corsHeaders);
      }

      const roTaskMatch = pathname.match(/^\/v1\/readonly\/task\/([^/]+)$/);
      if (method === 'GET' && roTaskMatch) {
        const sid = decodeURIComponent(roTaskMatch[1]);
        const task = await this.adapter.getReadonlyTask(sid);
        return sendJson(res, 200, { ok: true, scope: 'readonly', task }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/readonly/config') {
        const body = await readJsonBody(req);
        const patch = {};
        if (typeof body?.enabled === 'boolean') patch.readonlyEnabled = body.enabled;
        if (Array.isArray(body?.allowedProjects)) patch.readonlyAllowedProjects = body.allowedProjects;
        const cfg = this.store.saveConfig(patch);
        if (cfg.readonlyEnabled) {
          this.store.writeReadonlyBridgeInfo(this.port ?? cfg.port);
        } else {
          this.store.revokeReadonlyToken();
        }
        return sendJson(res, 200, {
          ok: true,
          enabled: cfg.readonlyEnabled,
          tokenActive: Boolean(cfg.readonlyEnabled && this.store.readonlyToken),
          allowedProjects: cfg.readonlyAllowedProjects,
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/readonly/rotate') {
        const resRot = this.store.rotateReadonlyToken(this.port);
        return sendJson(res, 200, { ok: true, ...resRot }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/readonly/revoke') {
        const resRev = this.store.revokeReadonlyToken();
        this.store.saveConfig({ readonlyEnabled: false });
        return sendJson(res, 200, { ok: true, ...resRev, enabled: false }, corsHeaders);
      }

      if (method === 'GET' && pathname === '/v1/doctor') {
        const mcpPath = resolveMcpServerPath(this.store.stateDir);
        const clients = detectExternalClients(undefined, mcpPath);
        const runProbe = url.searchParams.get('probe') === '1';
        const stdioProbe = runProbe ? await verifyMcpStdio(mcpPath) : null;
        return sendJson(res, 200, {
          ok: true,
          version: PLUGIN_VERSION,
          bridgeProtocolVersion: BRIDGE_PROTOCOL_VERSION,
          mcpServerPath: mcpPath,
          expectedMcpHash: this.store.expectedMcpHash || '',
          expectedReadonlyMcpHash: this.store.expectedReadonlyMcpHash || '',
          staleCallers: this._getStaleCallers(),
          seenCallers: [...this.seenCallers.values()],
          stdioProbe,
          readonly: {
            enabled: Boolean(this.store.config.readonlyEnabled),
            tokenActive: Boolean(this.store.config.readonlyEnabled && this.store.readonlyToken),
            allowedProjectsCount: (this.store.config.readonlyAllowedProjects || []).length,
          },
          clients,
        }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/clients/install') {
        const body = await readJsonBody(req);
        const mcpPath = resolveMcpServerPath(this.store.stateDir);
        const resInstall = installExternalClientMcp(body?.clientId, undefined, mcpPath);
        return sendJson(res, 200, { ...resInstall, clients: detectExternalClients(undefined, mcpPath) }, corsHeaders);
      }

      if (method === 'POST' && pathname === '/v1/followup') {
        const body = await readJsonBody(req);
        if (!body.sessionId) {
          return sendJson(res, 400, { ok: false, error: 'sessionId is required for followup' });
        }
        const clientSource = String(req.headers['x-dsh-caller'] || body?.clientSource || 'bridge').trim();
        const result = await this.adapter.dispatchTask(body, reqAbort.signal, { clientSource });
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

      const sessionMatch = pathname.match(/^\/v1\/session\/([^/]+)\/(status|wait|messages|cancel|changes|diff|rollback|switch-model|nudge|verify|delete|respond|logs|stream|handoff)$/);
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        const action = sessionMatch[2];

        if (method === 'GET' && action === 'stream') {
          this.handleSseStream(req, res, sessionId, corsHeaders);
          return;
        }

        if (method === 'GET' && action === 'logs') {
          const limit = clampQueryInt(url.searchParams.get('limit'), 40, 1, 200);
          return sendJson(res, 200, { ok: true, sessionId, logs: this.adapter.getSessionLogs(sessionId, limit) }, corsHeaders);
        }

        if (method === 'GET' && action === 'status') {
          const state = await this.adapter.readSessionState(sessionId);
          return sendJson(res, 200, { ok: true, ...state }, corsHeaders);
        }

        if (method === 'POST' && action === 'wait') {
          const body = await readJsonBody(req);
          const waitParams = { ...body, signal: reqAbort.signal };
          if (waitParams.afterSeq !== undefined) {
            waitParams.afterSeq = clampQueryInt(waitParams.afterSeq, -1, -1, Number.MAX_SAFE_INTEGER);
          }
          const result = await this.adapter.waitForSession(sessionId, waitParams);
          return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
        }

        if (method === 'GET' && action === 'messages') {
          const limit = clampQueryInt(url.searchParams.get('limit'), 30, 1, 200);
          const result = await this.adapter.getSessionMessages(sessionId, limit);
          return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
        }

        if (method === 'POST' && action === 'cancel') {
          const result = await this.adapter.cancelSession(sessionId);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'GET' && action === 'changes') {
          const result = this.adapter.getTaskChanges(sessionId);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'GET' && action === 'diff') {
          const rawFiles = url.searchParams.get('files') || '';
          const files = rawFiles ? rawFiles.split(',').map((s) => s.trim()).filter(Boolean) : [];
          const maxChars = clampQueryInt(url.searchParams.get('maxChars'), 16000, 1000, 200000);
          const result = this.adapter.getTaskDiff(sessionId, { files, maxChars });
          return sendJson(res, 200, { ok: true, ...result }, corsHeaders);
        }

        if (method === 'POST' && action === 'rollback') {
          const body = await readJsonBody(req);
          const result = this.adapter.rollbackTask(sessionId, {
            files: Array.isArray(body?.files) ? body.files : [],
          });
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'respond') {
          const body = await readJsonBody(req);
          const caller = String(req.headers['x-dsh-caller'] || body?.caller || 'bridge').trim();
          const result = await this.adapter.respondInput(sessionId, { ...body, caller });
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (method === 'POST' && action === 'handoff') {
          const body = await readJsonBody(req);
          const fromClient = String(body?.fromClient || req.headers['x-dsh-caller'] || '').trim();
          const result = this.adapter.handoffTask(sessionId, { ...body, fromClient });
          return sendJson(res, 200, { ...result }, corsHeaders);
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

        if (method === 'POST' && action === 'delete') {
          const result = await this.adapter.deleteSession(sessionId);
          return sendJson(res, 200, { ok: true, ...result });
        }
      }

      return sendJson(res, 404, { ok: false, error: `Unknown route: ${method} ${pathname}` });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const message = err instanceof Error ? err.message : String(err);
      this.logger?.warn?.(`[dsh-commander] bridge error (${status}): ${message}`);
      return sendJson(res, status, {
        ok: false,
        ...(err?.code ? { code: err.code } : {}),
        error: message,
      });
    }
  }
}

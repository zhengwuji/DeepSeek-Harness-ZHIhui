import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommanderBridgeServer } from './lib/bridge-server.js';
import { DshAdapter, hasDoneMarker } from './lib/dsh-adapter.js';
import { registerPanelRoutes } from './lib/panel-routes.js';
import { CommanderStore, PLUGIN_ID } from './lib/store.js';

const __pluginDir = path.dirname(fileURLToPath(import.meta.url));

export { hasDoneMarker };

export const name = PLUGIN_ID;

export const inject = [];

function extractToolAndUsage(event) {
  let toolName = '';
  let toolInc = 0;
  let inTok = 0;
  let outTok = 0;
  let cacheReadTok = 0;
  let cacheWriteTok = 0;
  let textSnippet = '';
  let fullText = '';

  const msg = event?.data?.message ?? event?.data;
  const content = msg?.content;
  if (Array.isArray(content)) {
    const textParts = [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use' || block.type === 'tool-call') {
        toolName = block.name || block.toolName || toolName;
        toolInc += 1;
      } else if ((block.type === 'text' || block.type === 'output_text') && typeof block.text === 'string') {
        textParts.push(block.text);
        if (!textSnippet) textSnippet = block.text.trim().slice(0, 140);
      }
    }
    fullText = textParts.join('\n').trim();
  } else if (typeof content === 'string') {
    fullText = content.trim();
    textSnippet = fullText.slice(0, 140);
  }
  const usage = msg?.usage ?? event?.data?.usage;
  if (usage && typeof usage === 'object') {
    inTok = Number(usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0;
    outTok = Number(usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0) || 0;
    cacheReadTok = Number(
      usage.cacheReadTokens
      ?? usage.cache_read_input_tokens
      ?? usage.prompt_tokens_details?.cached_tokens
      ?? 0,
    ) || 0;
    cacheWriteTok = Number(
      usage.cacheWriteTokens
      ?? usage.cache_creation_input_tokens
      ?? 0,
    ) || 0;
  }
  return { toolName, toolInc, inTok, outTok, cacheReadTok, cacheWriteTok, textSnippet, fullText };
}

export function apply(ctx) {
  const logger = ctx.logger || console;
  const store = new CommanderStore();
  try {
    const manifest = store.stageRuntimeFiles(path.join(__pluginDir, 'runtime'));
    if (manifest) {
      logger?.info?.(`[dsh-commander] staged authoritative runtime MCP v${manifest.version} (hash=${manifest.mcpHash})`);
    }
  } catch (err) {
    logger?.warn?.(`[dsh-commander] failed to stage runtime MCP files: ${String(err)}`);
  }
  const adapter = new DshAdapter(ctx, store, logger);
  const bridge = new CommanderBridgeServer(adapter, store, logger);

  let routesRegistered = false;
  const tryRegisterRoutes = () => {
    if (routesRegistered) return;
    routesRegistered = registerPanelRoutes(ctx, adapter, store, bridge, logger);
  };
  tryRegisterRoutes();
  if (!routesRegistered && typeof ctx.inject === 'function') {
    ctx.inject(['connection'], () => {
      tryRegisterRoutes();
    });
  }

  bridge.start().catch((err) => {
    logger?.error?.(`[dsh-commander] failed to start bridge server: ${String(err)}`);
  });

  const eventDisposers = [];
  const pendingTimers = new Set();
  let disposed = false;

  const trackListener = (disposer) => {
    if (typeof disposer === 'function') {
      eventDisposers.push(disposer);
    }
  };

  if (typeof ctx.on === 'function') {
    trackListener(ctx.on('agent/status', ({ agent, status }) => {
      if (disposed || !agent?.id) return;
      const existing = store.getTask(agent.id);
      if (!existing) return;
      const nextStatus = status === 'running' ? 'running' : 'idle';
      adapter.onSessionStatusChanged(agent.id, nextStatus);
      if (existing.status !== nextStatus && !['budget-tripped', 'rolled-back', 'cancelled', 'input-required'].includes(existing.status)) {
        store.upsertTask({
          sessionId: agent.id,
          status: nextStatus,
          lastActivityAt: new Date().toISOString(),
        });
      }
      if (nextStatus === 'idle' && store.config.autoContinueEnabled && !adapter.isSessionManaged?.(agent.id)) {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer);
          if (disposed || adapter.isSessionManaged?.(agent.id)) return;
          void adapter.checkAndAutoContinueBackground(agent.id);
        }, 1500);
        timer.unref?.();
        pendingTimers.add(timer);
      }
    }));

    trackListener(ctx.on('agent/error', ({ agent, error }) => {
      if (disposed || !agent?.id) return;
      const msg = error instanceof Error ? error.message : String(error);
      adapter.recordSessionError(agent.id, msg);
      const existing = store.getTask(agent.id);
      if (!existing) return;
      store.upsertTask({
        sessionId: agent.id,
        status: 'error',
        lastError: msg.slice(0, 500),
      });
    }));

    trackListener(ctx.on('session/event', (session, event) => {
      if (disposed) return;
      const sid = session?.id;
      if (!sid) return;
      const existing = store.getTask(sid);
      if (!existing) return;
      if (event?.type === 'turn/error' || event?.type === 'agent/error') {
        const msg = JSON.stringify(event?.data ?? 'turn/error').slice(0, 500);
        adapter.recordSessionError(sid, msg);
        store.touchTaskActivity(sid, { lastError: msg });
        return;
      }
      if (event?.type === 'assistant/message') {
        const { toolName, toolInc, inTok, outTok, cacheReadTok, cacheWriteTok, textSnippet, fullText } = extractToolAndUsage(event);
        const sawDoneMarker = hasDoneMarker(fullText);
        const updated = store.touchTaskActivity(sid, {
          ...(toolName ? { lastToolName: toolName } : {}),
          ...(sawDoneMarker ? {
            doneMarkerSeen: true,
            lastDoneMarkerSeq: Number.isFinite(event?.seq) ? event.seq : Date.now(),
            lastAssistantText: fullText.slice(-1000),
          } : {}),
          toolCallCount: (existing.toolCallCount || 0) + toolInc,
          inputTokens: (existing.inputTokens || 0) + inTok,
          outputTokens: (existing.outputTokens || 0) + outTok,
          ...(cacheReadTok > 0 ? { cacheReadTokens: (existing.cacheReadTokens || 0) + cacheReadTok } : {}),
          ...(cacheWriteTok > 0 ? { cacheWriteTokens: (existing.cacheWriteTokens || 0) + cacheWriteTok } : {}),
        });
        adapter.emitSessionEvent(sid, {
          type: toolName ? 'tool' : 'assistant',
          toolName,
          toolCallCount: updated?.toolCallCount || 0,
          inputTokens: updated?.inputTokens || 0,
          outputTokens: updated?.outputTokens || 0,
          cacheReadTokens: updated?.cacheReadTokens || 0,
          cacheWriteTokens: updated?.cacheWriteTokens || 0,
          summary: toolName ? `调用工具 ${toolName}` : (textSnippet || '输出回复'),
        });
        if (inTok > 0 || outTok > 0 || cacheReadTok > 0 || cacheWriteTok > 0) {
          const mKey = existing.model?.provider && existing.model?.model
            ? `${existing.model.provider}/${existing.model.model}`
            : '';
          const projectKey = existing.cwd || existing.workspaceId || existing.title || '';
          const usagePayload = {
            inputTokens: inTok,
            outputTokens: outTok,
            cacheReadTokens: cacheReadTok,
            cacheWriteTokens: cacheWriteTok,
            modelKey: mKey,
            projectKey,
          };
          if (typeof store.recordUsage === 'function') {
            store.recordUsage(usagePayload);
          } else {
            store.recordMetric(usagePayload);
          }
        }
        if (updated && store.config.budgetGuardEnabled) {
          void adapter.enforceBudgetIfNeeded(sid);
        }
      } else {
        store.touchTaskActivity(sid, {});
        adapter.emitSessionEvent(sid, {
          type: event?.type || 'activity',
          summary: event?.type || 'activity',
        });
      }
    }));
  }

  ctx.effect(() => () => {
    disposed = true;
    for (const timer of pendingTimers) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    for (const disposeListener of eventDisposers) {
      try { disposeListener(); } catch { /* ignore */ }
    }
    eventDisposers.length = 0;
    adapter.dispose();
    void bridge.stop();
  }, 'dsh-commander: stop local bridge');
}

export default {
  name,
  inject,
  apply,
};

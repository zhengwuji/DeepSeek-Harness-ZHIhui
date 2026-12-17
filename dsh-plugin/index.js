import { CommanderBridgeServer } from './lib/bridge-server.js';
import { DshAdapter } from './lib/dsh-adapter.js';
import { registerPanelRoutes } from './lib/panel-routes.js';
import { CommanderStore, PLUGIN_ID } from './lib/store.js';

export const name = PLUGIN_ID;

export const inject = [];

function extractToolAndUsage(event) {
  let toolName = '';
  let toolInc = 0;
  let inTok = 0;
  let outTok = 0;

  const msg = event?.data?.message ?? event?.data;
  const content = msg?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block && (block.type === 'tool_use' || block.type === 'tool-call')) {
        toolName = block.name || block.toolName || toolName;
        toolInc += 1;
      }
    }
  }
  const usage = msg?.usage ?? event?.data?.usage;
  if (usage && typeof usage === 'object') {
    inTok = Number(usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0;
    outTok = Number(usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0) || 0;
  }
  return { toolName, toolInc, inTok, outTok };
}

export function apply(ctx) {
  const logger = ctx.logger || console;
  const store = new CommanderStore();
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

  if (typeof ctx.on === 'function') {
    ctx.on('agent/status', ({ agent, status }) => {
      if (!agent?.id) return;
      const existing = store.getTask(agent.id);
      if (!existing) return;
      const nextStatus = status === 'running' ? 'running' : 'idle';
      if (existing.status !== nextStatus && !['budget-tripped', 'rolled-back', 'cancelled'].includes(existing.status)) {
        store.upsertTask({
          sessionId: agent.id,
          status: nextStatus,
          lastActivityAt: new Date().toISOString(),
        });
      }
      if (nextStatus === 'idle' && store.config.autoContinueEnabled) {
        setTimeout(() => {
          void adapter.checkAndAutoContinueBackground(agent.id);
        }, 1500);
      }
    });

    ctx.on('agent/error', ({ agent, error }) => {
      if (!agent?.id) return;
      const msg = error instanceof Error ? error.message : String(error);
      adapter.recordSessionError(agent.id, msg);
      const existing = store.getTask(agent.id);
      if (!existing) return;
      store.upsertTask({
        sessionId: agent.id,
        status: 'error',
        lastError: msg.slice(0, 500),
      });
    });

    ctx.on('session/event', (session, event) => {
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
        const { toolName, toolInc, inTok, outTok } = extractToolAndUsage(event);
        const updated = store.touchTaskActivity(sid, {
          ...(toolName ? { lastToolName: toolName } : {}),
          toolCallCount: (existing.toolCallCount || 0) + toolInc,
          inputTokens: (existing.inputTokens || 0) + inTok,
          outputTokens: (existing.outputTokens || 0) + outTok,
        });
        if (inTok > 0 || outTok > 0) {
          const mKey = existing.model?.provider && existing.model?.model
            ? `${existing.model.provider}/${existing.model.model}`
            : '';
          store.recordMetric({ inputTokens: inTok, outputTokens: outTok, modelKey: mKey });
        }
        if (updated && store.config.budgetGuardEnabled) {
          void adapter.enforceBudgetIfNeeded(sid);
        }
      } else {
        store.touchTaskActivity(sid, {});
      }
    });
  }

  ctx.effect(() => () => {
    void bridge.stop();
  }, 'dsh-commander: stop local bridge');
}

export default {
  name,
  inject,
  apply,
};

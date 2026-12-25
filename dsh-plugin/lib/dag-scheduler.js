/**
 * Validate a batch of tasks with optional `id` and `dependsOn: string[]` edges.
 * Checks duplicate IDs, missing dependencies, self-dependencies, and cycles.
 */
export function validateDagTasks(tasks = []) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw Object.assign(new Error('tasks must be a non-empty array'), { statusCode: 400 });
  }
  const ids = [];
  const byId = new Map();
  const hasDagEdges = tasks.some((t) => Array.isArray(t?.dependsOn) && t.dependsOn.length > 0);

  for (let i = 0; i < tasks.length; i += 1) {
    const t = tasks[i];
    const id = typeof t?.id === 'string' && t.id.trim() ? t.id.trim() : `task_${i + 1}`;
    if (byId.has(id)) {
      throw Object.assign(new Error(`Duplicate task id in batch DAG: "${id}"`), { statusCode: 400 });
    }
    ids.push(id);
    byId.set(id, { index: i, id, task: t, dependsOn: [] });
  }

  for (const node of byId.values()) {
    const deps = Array.isArray(node.task?.dependsOn)
      ? Array.from(new Set(node.task.dependsOn.map((d) => String(d || '').trim()).filter(Boolean)))
      : [];
    for (const dep of deps) {
      if (dep === node.id) {
        throw Object.assign(new Error(`Task "${node.id}" cannot depend on itself`), { statusCode: 400 });
      }
      if (!byId.has(dep)) {
        throw Object.assign(new Error(`Task "${node.id}" depends on unknown id "${dep}"`), { statusCode: 400 });
      }
    }
    node.dependsOn = deps;
  }

  // Kahn's topological sort for cycle detection
  const inDegree = new Map();
  const dependents = new Map();
  for (const id of ids) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }
  for (const node of byId.values()) {
    for (const dep of node.dependsOn) {
      inDegree.set(node.id, (inDegree.get(node.id) || 0) + 1);
      dependents.get(dep).push(node.id);
    }
  }
  const queue = [];
  for (const id of ids) {
    if (inDegree.get(id) === 0) queue.push(id);
  }
  const order = [];
  while (queue.length > 0) {
    const cur = queue.shift();
    order.push(cur);
    for (const nxt of dependents.get(cur) || []) {
      const rem = (inDegree.get(nxt) || 0) - 1;
      inDegree.set(nxt, rem);
      if (rem === 0) queue.push(nxt);
    }
  }
  if (order.length !== ids.length) {
    const cyclic = ids.filter((id) => !order.includes(id));
    throw Object.assign(new Error(`Cycle detected in batch DAG involving: ${cyclic.join(', ')}`), { statusCode: 400 });
  }

  return {
    hasDagEdges,
    order,
    nodes: ids.map((id) => byId.get(id)),
    dependents,
  };
}

const TERMINAL_SUCCESS_STATUSES = new Set(['idle', 'done', 'succeeded', 'completed']);
const EXPLICIT_FAILURE_STATUSES = new Set(['error', 'failed', 'cancelled', 'canceled']);
const BLOCKING_REASONS = new Set([
  'client-aborted',
  'timeout',
  'stalled',
  'stopped-early',
  'no-usable-reply',
  'input-required',
]);

/**
 * Shared classification for single-task results across DAG scheduling,
 * batch summaries, and completion notifications.
 * Unknown or incomplete statuses are handled conservatively (never counted as succeeded).
 */
export function classifyTaskResult(res) {
  if (!res || typeof res !== 'object') {
    return { category: 'unknown', succeeded: false, blocksAllowOnFailure: true, reason: 'missing-result' };
  }
  const status = String(res.status || '').trim().toLowerCase();
  const reason = String(res.reason || '').trim().toLowerCase();

  if (res.skipped === true || status === 'skipped') {
    return { category: 'skipped', succeeded: false, blocksAllowOnFailure: false, reason: reason || 'skipped' };
  }
  if (res.budgetTripped === true || status === 'budget-tripped') {
    return { category: 'failed', succeeded: false, blocksAllowOnFailure: false, reason: 'budget-tripped' };
  }
  if (res.verifyResult && (res.verifyResult.passed === false || res.verifyResult.ok === false)) {
    return { category: 'failed', succeeded: false, blocksAllowOnFailure: false, reason: 'verify-failed' };
  }
  if ((res.finalSafety && res.finalSafety.blocked === true) || (res.safetyResult && res.safetyResult.blocked === true)) {
    return { category: 'failed', succeeded: false, blocksAllowOnFailure: false, reason: 'safety-blocked' };
  }
  if (EXPLICIT_FAILURE_STATUSES.has(status) || res.ok === false) {
    return { category: 'failed', succeeded: false, blocksAllowOnFailure: false, reason: status || reason || 'failed' };
  }
  if (res.aborted === true || reason === 'client-aborted') {
    return { category: 'pending', succeeded: false, blocksAllowOnFailure: true, reason: reason || 'client-aborted' };
  }
  if (status === 'input-required' || reason === 'input-required') {
    return { category: 'pending', succeeded: false, blocksAllowOnFailure: true, reason: 'input-required' };
  }
  if (
    status === 'accepted'
    || status === 'running'
    || status === 'queued'
    || (res.accepted === true && !TERMINAL_SUCCESS_STATUSES.has(status))
  ) {
    return { category: 'accepted', succeeded: false, blocksAllowOnFailure: true, reason: status || 'accepted' };
  }
  if (
    res.stoppedEarly === true
    || res.needsImmediateAction === true
    || BLOCKING_REASONS.has(reason)
  ) {
    return {
      category: 'pending',
      succeeded: false,
      blocksAllowOnFailure: true,
      reason: reason || (res.stoppedEarly ? 'stopped-early' : 'needs-immediate-action'),
    };
  }
  if (TERMINAL_SUCCESS_STATUSES.has(status)) {
    return { category: 'succeeded', succeeded: true, blocksAllowOnFailure: false, reason: status };
  }
  return {
    category: 'unknown',
    succeeded: false,
    blocksAllowOnFailure: true,
    reason: status || reason || 'unknown-status',
  };
}

export function isUpstreamSucceeded(res) {
  return classifyTaskResult(res).succeeded;
}

/**
 * Compute consistent batch counts and detailed category breakdown.
 * Keeps legacy `failed` as `total - succeeded` while exposing exact `breakdown`.
 */
export function summarizeBatchResults(results = []) {
  const breakdown = {
    succeeded: 0,
    failed: 0,
    skipped: 0,
    pending: 0,
    accepted: 0,
    unknown: 0,
  };
  for (const res of results) {
    const cls = classifyTaskResult(res);
    if (breakdown[cls.category] !== undefined) breakdown[cls.category] += 1;
    else breakdown.unknown += 1;
  }
  const total = results.length;
  const succeeded = breakdown.succeeded;
  return {
    total,
    succeeded,
    // Legacy compatibility: `failed` counts all non-succeeded items so succeeded + failed === total
    failed: total - succeeded,
    breakdown,
  };
}

/**
 * Unified effective-wait rule shared by adapter and MCP server.
 */
export function computeEffectiveWait(params = {}) {
  const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
  const hasDag = rawTasks.some((t) => Array.isArray(t?.dependsOn) && t.dependsOn.length > 0);
  if (hasDag) return true;
  if (params?.wait !== false) return true;
  return rawTasks.some((t) => t?.wait === true);
}

/**
 * Execute validated DAG nodes respecting dependency edges, maxParallel concurrency,
 * conservative upstream classification, and optional cooperative cancellation.
 * `runNode(node, upstreamResults)` returns the node's execution result object.
 */
export async function runDagPipeline(tasks, runNode, { maxParallel = 3, isCancelled = null, onNodeStart = null, onNodeDone = null } = {}) {
  const dag = validateDagTasks(tasks);
  const limit = Math.max(1, Math.floor(Number(maxParallel) || 3));
  const state = new Map(); // id -> 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'blocked'
  const resultsById = new Map();
  const nodeById = new Map();
  for (const n of dag.nodes) {
    state.set(n.id, 'pending');
    nodeById.set(n.id, n);
  }

  const orderedResults = new Array(dag.nodes.length);
  const checkCancelled = () => (typeof isCancelled === 'function' ? Boolean(isCancelled()) : false);

  await new Promise((resolve) => {
    let active = 0;

    const finishAllIfDone = () => {
      for (const s of state.values()) {
        if (s === 'pending' || s === 'running') return false;
      }
      resolve();
      return true;
    };

    const schedule = () => {
      const cancelledNow = checkCancelled();
      // First, propagate skips for cancelled batches or blocked/failed required dependencies
      let propagated = true;
      while (propagated) {
        propagated = false;
        for (const node of dag.nodes) {
          if (state.get(node.id) !== 'pending') continue;
          if (cancelledNow) {
            const skippedRes = {
              id: node.id,
              index: node.index,
              ok: false,
              skipped: true,
              cancelled: true,
              status: 'cancelled',
              cancelStatus: 'skipped-cancelled',
              dependsOn: node.dependsOn,
              error: 'Batch was cancelled before this task started',
            };
            state.set(node.id, 'skipped');
            resultsById.set(node.id, skippedRes);
            orderedResults[node.index] = skippedRes;
            onNodeDone?.(node, skippedRes);
            propagated = true;
            continue;
          }
          const allowOnFailure = Boolean(node.task?.allowOnFailure);
          const blockedDeps = node.dependsOn.filter((dep) => state.get(dep) === 'blocked');
          const failedDeps = node.dependsOn.filter((dep) => {
            const ds = state.get(dep);
            return ds === 'failed' || ds === 'skipped';
          });
          // allowOnFailure NEVER bypasses incomplete/pending/accepted/unknown upstream nodes
          if (blockedDeps.length > 0) {
            const blockedSessions = {};
            for (const dep of blockedDeps) {
              const sid = resultsById.get(dep)?.sessionId;
              if (sid) blockedSessions[dep] = sid;
            }
            const firstSid = Object.values(blockedSessions)[0];
            const skippedRes = {
              id: node.id,
              index: node.index,
              ok: false,
              skipped: true,
              status: 'skipped',
              dependsOn: node.dependsOn,
              blockedBy: blockedDeps,
              ...(firstSid ? { sessionId: firstSid } : {}),
              ...(Object.keys(blockedSessions).length > 0 ? { blockedBySessions: blockedSessions } : {}),
              error: `Skipped because upstream task(s) are not yet completed/approved: ${blockedDeps.join(', ')}. Complete or approve them first, then re-dispatch downstream.`,
            };
            state.set(node.id, 'blocked');
            resultsById.set(node.id, skippedRes);
            orderedResults[node.index] = skippedRes;
            onNodeDone?.(node, skippedRes);
            propagated = true;
            continue;
          }
          if (!allowOnFailure && failedDeps.length > 0) {
            const skippedRes = {
              id: node.id,
              index: node.index,
              ok: false,
              skipped: true,
              status: 'skipped',
              dependsOn: node.dependsOn,
              blockedBy: failedDeps,
              error: `Skipped because upstream task(s) did not succeed: ${failedDeps.join(', ')}`,
            };
            state.set(node.id, 'skipped');
            resultsById.set(node.id, skippedRes);
            orderedResults[node.index] = skippedRes;
            onNodeDone?.(node, skippedRes);
            propagated = true;
          }
        }
      }

      if (finishAllIfDone()) return;

      for (const node of dag.nodes) {
        if (active >= limit) break;
        if (state.get(node.id) !== 'pending') continue;
        const ready = node.dependsOn.every((dep) => {
          const ds = state.get(dep);
          return ds === 'done' || (Boolean(node.task?.allowOnFailure) && (ds === 'failed' || ds === 'skipped'));
        });
        if (!ready) continue;

        state.set(node.id, 'running');
        active += 1;
        const upstream = {};
        for (const dep of node.dependsOn) {
          upstream[dep] = resultsById.get(dep);
        }
        onNodeStart?.(node);

        Promise.resolve()
          .then(() => runNode(node, upstream))
          .then((res) => {
            const normalized = { id: node.id, index: node.index, dependsOn: node.dependsOn, ...(res || {}) };
            const cls = classifyTaskResult(normalized);
            if (cls.succeeded) {
              state.set(node.id, 'done');
            } else if (cls.blocksAllowOnFailure) {
              state.set(node.id, 'blocked');
            } else if (cls.category === 'skipped') {
              state.set(node.id, 'skipped');
            } else {
              state.set(node.id, 'failed');
            }
            resultsById.set(node.id, normalized);
            orderedResults[node.index] = normalized;
            onNodeDone?.(node, normalized);
          })
          .catch((err) => {
            const errRes = {
              id: node.id,
              index: node.index,
              dependsOn: node.dependsOn,
              ok: false,
              status: 'error',
              error: err instanceof Error ? err.message : String(err),
            };
            state.set(node.id, 'failed');
            resultsById.set(node.id, errRes);
            orderedResults[node.index] = errRes;
            onNodeDone?.(node, errRes);
          })
          .finally(() => {
            active -= 1;
            schedule();
          });
      }
    };

    schedule();
  });

  const summary = summarizeBatchResults(orderedResults);
  const stats = {
    total: summary.total,
    succeeded: summary.succeeded,
    failed: summary.breakdown.failed,
    skipped: summary.breakdown.skipped,
    pending: summary.breakdown.pending,
    accepted: summary.breakdown.accepted,
    unknown: summary.breakdown.unknown,
    breakdown: summary.breakdown,
  };

  return {
    hasDagEdges: dag.hasDagEdges,
    order: dag.order,
    stats,
    results: orderedResults,
  };
}

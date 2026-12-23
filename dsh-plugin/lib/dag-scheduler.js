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

function isUpstreamSucceeded(res) {
  if (!res || typeof res !== 'object') return false;
  if (res.ok === false || res.skipped === true) return false;
  const status = String(res.status || '').toLowerCase();
  if (['error', 'failed', 'cancelled', 'canceled', 'budget-tripped', 'skipped'].includes(status)) return false;
  if (res.verifyResult && (res.verifyResult.passed === false || res.verifyResult.ok === false)) return false;
  return true;
}

/**
 * Execute validated DAG nodes respecting dependency edges and maxParallel concurrency.
 * `runNode(node, upstreamResults)` returns the node's execution result object.
 */
export async function runDagPipeline(tasks, runNode, { maxParallel = 3 } = {}) {
  const dag = validateDagTasks(tasks);
  const limit = Math.max(1, Math.floor(Number(maxParallel) || 3));
  const state = new Map(); // id -> 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  const resultsById = new Map();
  const nodeById = new Map();
  for (const n of dag.nodes) {
    state.set(n.id, 'pending');
    nodeById.set(n.id, n);
  }

  const orderedResults = new Array(dag.nodes.length);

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
      // First, propagate skips for any pending node with a failed/skipped required dependency
      let propagated = true;
      while (propagated) {
        propagated = false;
        for (const node of dag.nodes) {
          if (state.get(node.id) !== 'pending') continue;
          const allowOnFailure = Boolean(node.task?.allowOnFailure);
          const failedDeps = node.dependsOn.filter((dep) => {
            const ds = state.get(dep);
            return ds === 'failed' || ds === 'skipped';
          });
          if (!allowOnFailure && failedDeps.length > 0) {
            const skippedRes = {
              id: node.id,
              index: node.index,
              ok: false,
              skipped: true,
              status: 'skipped',
              dependsOn: node.dependsOn,
              error: `Skipped because upstream task(s) did not succeed: ${failedDeps.join(', ')}`,
            };
            state.set(node.id, 'skipped');
            resultsById.set(node.id, skippedRes);
            orderedResults[node.index] = skippedRes;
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

        Promise.resolve()
          .then(() => runNode(node, upstream))
          .then((res) => {
            const normalized = { id: node.id, index: node.index, dependsOn: node.dependsOn, ...(res || {}) };
            const ok = isUpstreamSucceeded(normalized);
            state.set(node.id, ok ? 'done' : 'failed');
            resultsById.set(node.id, normalized);
            orderedResults[node.index] = normalized;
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
          })
          .finally(() => {
            active -= 1;
            schedule();
          });
      }
    };

    schedule();
  });

  const stats = {
    total: dag.nodes.length,
    succeeded: 0,
    failed: 0,
    skipped: 0,
  };
  for (const s of state.values()) {
    if (s === 'done') stats.succeeded += 1;
    else if (s === 'failed') stats.failed += 1;
    else if (s === 'skipped') stats.skipped += 1;
  }

  return {
    hasDagEdges: dag.hasDagEdges,
    order: dag.order,
    stats,
    results: orderedResults,
  };
}

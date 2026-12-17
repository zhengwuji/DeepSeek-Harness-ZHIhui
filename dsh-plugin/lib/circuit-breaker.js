const RECOVERABLE_UPSTREAM_RE = /\b(403|429|500|502|503|504)\b|rate[\s_-]?limit|too many requests|quota|insufficient|overloaded|temporarily unavailable|upstream|bad gateway|gateway timeout|timed?\s*out|econnreset|etimedout|socket hang up|service unavailable|forbidden|exhausted/i;

export function isCircuitTrippableError(msg) {
  const s = String(msg || '');
  return RECOVERABLE_UPSTREAM_RE.test(s);
}

export function toModelKey(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  const p = String(entry.provider || '').trim();
  const m = String(entry.model || '').trim();
  return p && m ? `${p}/${m}` : '';
}

/**
 * Per-model short-term circuit breaker.
 * When a model fails with upstream rate-limit / quota / 5xx / timeout errors,
 * it enters a temporary cooldown window so subsequent dispatches route directly
 * to healthy fallback models instead of repeatedly hitting a dead endpoint.
 */
export class ModelCircuitBreaker {
  constructor() {
    this.entries = new Map();
  }

  recordFailure(modelOrKey, errorMessage = '', cooldownSec = 240) {
    const key = toModelKey(modelOrKey);
    if (!key) return null;
    const now = Date.now();
    const prev = this.entries.get(key) || {
      modelKey: key,
      failures: 0,
      totalFailures: 0,
      lastError: '',
      lastFailedAt: '',
      lastSuccessAt: '',
      cooldownUntil: 0,
    };
    const nextFailures = prev.failures + 1;
    const trippable = isCircuitTrippableError(errorMessage);
    const cdSec = Math.max(0, Number(cooldownSec) || 0);
    const shouldTrip = cdSec > 0 && (trippable || nextFailures >= 2);

    const entry = {
      ...prev,
      failures: nextFailures,
      totalFailures: prev.totalFailures + 1,
      lastError: String(errorMessage || 'unknown error').slice(0, 300),
      lastFailedAt: new Date(now).toISOString(),
      cooldownUntil: shouldTrip ? Math.max(prev.cooldownUntil, now + cdSec * 1000) : prev.cooldownUntil,
    };
    this.entries.set(key, entry);
    return this.formatEntry(entry, now);
  }

  recordSuccess(modelOrKey) {
    const key = toModelKey(modelOrKey);
    if (!key) return;
    const now = Date.now();
    const prev = this.entries.get(key);
    this.entries.set(key, {
      modelKey: key,
      failures: 0,
      totalFailures: prev?.totalFailures || 0,
      lastError: '',
      lastFailedAt: prev?.lastFailedAt || '',
      lastSuccessAt: new Date(now).toISOString(),
      cooldownUntil: 0,
    });
  }

  getStatus(modelOrKey) {
    const key = toModelKey(modelOrKey);
    const entry = this.entries.get(key);
    if (!entry) {
      return {
        modelKey: key,
        healthy: true,
        coolingDown: false,
        remainingSec: 0,
        failures: 0,
        totalFailures: 0,
        lastError: '',
        lastFailedAt: '',
        lastSuccessAt: '',
      };
    }
    return this.formatEntry(entry, Date.now());
  }

  isCoolingDown(modelOrKey) {
    return this.getStatus(modelOrKey).coolingDown;
  }

  /**
   * Re-orders candidate models so healthy models come first and cooling-down models
   * are pushed to the tail (sorted by earliest cooldown expiry as last-resort fallback).
   */
  orderCandidates(candidates = []) {
    const now = Date.now();
    const healthy = [];
    const cooling = [];
    for (const c of candidates) {
      const key = toModelKey(c);
      const entry = key ? this.entries.get(key) : null;
      const until = entry?.cooldownUntil || 0;
      if (until > now) {
        cooling.push({ candidate: c, until });
      } else {
        healthy.push(c);
      }
    }
    cooling.sort((a, b) => a.until - b.until);
    return {
      ordered: [...healthy, ...cooling.map((x) => x.candidate)],
      skippedCooling: cooling.map((x) => ({
        modelKey: toModelKey(x.candidate),
        remainingSec: Math.max(1, Math.ceil((x.until - now) / 1000)),
      })),
    };
  }

  reset(modelOrKey = '') {
    const key = toModelKey(modelOrKey);
    if (key) {
      const existed = this.entries.delete(key);
      return { resetAll: false, modelKey: key, cleared: existed ? 1 : 0 };
    }
    const count = this.entries.size;
    this.entries.clear();
    return { resetAll: true, modelKey: '', cleared: count };
  }

  getSnapshot() {
    const now = Date.now();
    const items = [];
    let coolingCount = 0;
    for (const entry of this.entries.values()) {
      const formatted = this.formatEntry(entry, now);
      if (formatted.coolingDown) coolingCount += 1;
      items.push(formatted);
    }
    items.sort((a, b) => {
      if (a.coolingDown !== b.coolingDown) return a.coolingDown ? -1 : 1;
      return b.remainingSec - a.remainingSec;
    });
    return {
      totalTracked: items.length,
      coolingCount,
      items,
    };
  }

  formatEntry(entry, now) {
    const remainingMs = Math.max(0, (entry.cooldownUntil || 0) - now);
    const coolingDown = remainingMs > 0;
    return {
      modelKey: entry.modelKey,
      healthy: !coolingDown,
      coolingDown,
      remainingSec: coolingDown ? Math.ceil(remainingMs / 1000) : 0,
      cooldownUntil: coolingDown ? new Date(entry.cooldownUntil).toISOString() : '',
      failures: entry.failures,
      totalFailures: entry.totalFailures,
      lastError: entry.lastError,
      lastFailedAt: entry.lastFailedAt,
      lastSuccessAt: entry.lastSuccessAt,
    };
  }
}

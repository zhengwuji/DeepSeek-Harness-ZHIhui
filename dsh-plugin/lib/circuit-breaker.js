import { randomBytes } from 'node:crypto';

export const RECOVERABLE_UPSTREAM_RE = /\b(403|429|500|502|503|504)\b|rate[\s_-]?limit|too many requests|quota|insufficient|overloaded|temporarily unavailable|upstream|bad gateway|gateway timeout|timed?\s*out|econnreset|econnrefused|etimedout|fetch failed|socket hang up|service unavailable|forbidden|exhausted|ip_not_allowed|permission_error/i;

const FAILURE_DECAY_MS = 10 * 60 * 1000;
const MIN_RETRY_AFTER_SEC = 5;
const MAX_COOLDOWN_SEC = 1800;
export const DEFAULT_PROBE_TTL_MS = 15 * 60 * 1000;

export function isCircuitTrippableError(msg) {
  const s = String(msg || '');
  return RECOVERABLE_UPSTREAM_RE.test(s);
}

/**
 * Parse a Retry-After / "retry after X seconds" hint from an error message.
 * Returns a clamped integer in [5, 1800] seconds, or null if no hint is found.
 */
export function parseRetryAfterSec(errorMessage) {
  const s = String(errorMessage || '');
  if (!s) return null;
  const patterns = [
    /retry[-_\s]+after[:=\s]+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?)?\b/i,
    /try\s+again\s+in\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?)\b/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const rawVal = Number(m[1]);
    if (!Number.isFinite(rawVal) || rawVal <= 0) continue;
    const unit = String(m[2] || 's').toLowerCase();
    let sec = rawVal;
    if (unit.startsWith('ms') || unit.startsWith('millisecond')) {
      sec = rawVal / 1000;
    } else if (unit === 'm' || unit.startsWith('min')) {
      sec = rawVal * 60;
    }
    return Math.min(MAX_COOLDOWN_SEC, Math.max(MIN_RETRY_AFTER_SEC, Math.ceil(sec)));
  }
  return null;
}

export function toModelKey(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  const p = String(entry.provider || '').trim();
  const m = String(entry.model || '').trim();
  return p && m ? `${p}/${m}` : '';
}

function computeEntryState(entry, now) {
  if (!entry) return 'closed';
  const until = entry.cooldownUntil || 0;
  if (until > now) return 'open';
  if (until > 0 && entry.failures > 0) return 'half-open';
  return 'closed';
}

/**
 * Per-model short-term circuit breaker with Closed / Open / Half-Open single-probe
 * semantics, failure-streak decay (>10 min idle), exponential backoff, and Retry-After hints.
 */
export class ModelCircuitBreaker {
  constructor({ onChange = null } = {}) {
    this.entries = new Map();
    this.onChange = typeof onChange === 'function' ? onChange : null;
  }

  setChangeListener(fn) {
    this.onChange = typeof fn === 'function' ? fn : null;
  }

  _notifyChange() {
    if (this.onChange) {
      try { this.onChange(this.serialize()); } catch { /* ignore */ }
    }
  }

  /**
   * Export non-expired circuit-breaker state for disk persistence.
   * Never persists transient `probeInFlight` locks across restarts.
   */
  serialize() {
    const now = Date.now();
    const items = [];
    for (const entry of this.entries.values()) {
      const lastFailedMs = entry.lastFailedAt ? Date.parse(entry.lastFailedAt) : 0;
      const cooling = (entry.cooldownUntil || 0) > now;
      const recentFail = lastFailedMs > 0 && (now - lastFailedMs) <= FAILURE_DECAY_MS;
      if (!cooling && !recentFail && !entry.failures && !entry.totalFailures) continue;
      items.push({
        modelKey: entry.modelKey,
        failures: entry.failures || 0,
        totalFailures: entry.totalFailures || 0,
        lastError: entry.lastError || '',
        lastFailedAt: entry.lastFailedAt || '',
        lastSuccessAt: entry.lastSuccessAt || '',
        cooldownUntil: entry.cooldownUntil || 0,
      });
    }
    return { updatedAt: new Date(now).toISOString(), items };
  }

  /**
   * Restore previously persisted circuit-breaker entries, pruning stale cooldowns.
   */
  load(snapshot) {
    const items = Array.isArray(snapshot?.items) ? snapshot.items : (Array.isArray(snapshot) ? snapshot : []);
    const now = Date.now();
    let loaded = 0;
    for (const raw of items) {
      const key = toModelKey(raw?.modelKey);
      if (!key) continue;
      const until = Number(raw?.cooldownUntil) || 0;
      const lastFailedMs = raw?.lastFailedAt ? Date.parse(raw.lastFailedAt) : 0;
      const stillOpen = until > now;
      const recentFail = lastFailedMs > 0 && (now - lastFailedMs) <= FAILURE_DECAY_MS;
      if (!stillOpen && !recentFail) continue;
      this.entries.set(key, {
        modelKey: key,
        failures: Math.max(0, Math.floor(Number(raw?.failures) || 0)),
        totalFailures: Math.max(0, Math.floor(Number(raw?.totalFailures) || 0)),
        lastError: String(raw?.lastError || '').slice(0, 300),
        lastFailedAt: String(raw?.lastFailedAt || ''),
        lastSuccessAt: String(raw?.lastSuccessAt || ''),
        cooldownUntil: stillOpen ? until : 0,
        probeInFlight: false,
        probeToken: '',
        probeExpiresAt: 0,
      });
      loaded += 1;
    }
    return loaded;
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
      probeInFlight: false,
    };

    const lastFailedMs = prev.lastFailedAt ? Date.parse(prev.lastFailedAt) : 0;
    const wasCooling = (prev.cooldownUntil || 0) > now;
    const decayed = !wasCooling && lastFailedMs > 0 && (now - lastFailedMs) > FAILURE_DECAY_MS;
    const baseFailures = decayed ? 0 : prev.failures;
    const nextFailures = baseFailures + 1;

    const trippable = isCircuitTrippableError(errorMessage);
    const cdSec = Math.max(0, Number(cooldownSec) || 0);
    const shouldTrip = cdSec > 0 && (trippable || nextFailures >= 2);
    const retryAfterSec = parseRetryAfterSec(errorMessage);

    let nextCooldownUntil = prev.cooldownUntil || 0;
    if (shouldTrip) {
      const expBackoffSec = Math.min(MAX_COOLDOWN_SEC, cdSec * (2 ** Math.min(nextFailures - 1, 3)));
      const effectiveCdSec = retryAfterSec !== null
        ? Math.min(MAX_COOLDOWN_SEC, Math.max(expBackoffSec, retryAfterSec))
        : expBackoffSec;
      nextCooldownUntil = Math.max(nextCooldownUntil, now + effectiveCdSec * 1000);
    }

    const entry = {
      ...prev,
      failures: nextFailures,
      totalFailures: prev.totalFailures + 1,
      lastError: String(errorMessage || 'unknown error').slice(0, 300),
      lastFailedAt: new Date(now).toISOString(),
      cooldownUntil: nextCooldownUntil,
      probeInFlight: false,
      probeToken: '',
      probeExpiresAt: 0,
    };
    this.entries.set(key, entry);
    this._notifyChange();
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
      probeInFlight: false,
      probeToken: '',
      probeExpiresAt: 0,
    });
    this._notifyChange();
  }

  _reclaimExpiredProbe(entry, now = Date.now()) {
    if (entry?.probeInFlight && entry.probeExpiresAt > 0 && now >= entry.probeExpiresAt) {
      entry.probeInFlight = false;
      entry.probeToken = '';
      entry.probeExpiresAt = 0;
      return true;
    }
    return false;
  }

  /**
   * Returns true if a request is permitted to attempt this model.
   * For half-open models, only allows a probe when no live (non-expired) probe is in flight.
   */
  canAttemptProbe(modelOrKey) {
    const key = toModelKey(modelOrKey);
    const entry = key ? this.entries.get(key) : null;
    if (!entry) return true;
    const now = Date.now();
    const state = computeEntryState(entry, now);
    if (state === 'closed') return true;
    if (state === 'open') return false;
    this._reclaimExpiredProbe(entry, now);
    return !entry.probeInFlight;
  }

  /**
   * Acquire the single half-open probe slot and return `{ acquired, token, state }`.
   * Pass `token` to `releaseProbe(modelOrKey, token)` so late callbacks after TTL reclaim
   * cannot release or clobber a newer probe.
   */
  acquireProbeWithToken(modelOrKey, ttlMs = DEFAULT_PROBE_TTL_MS) {
    const key = toModelKey(modelOrKey);
    const entry = key ? this.entries.get(key) : null;
    if (!entry) return { acquired: true, token: '', state: 'closed' };
    const now = Date.now();
    const state = computeEntryState(entry, now);
    if (state === 'closed') return { acquired: true, token: '', state: 'closed' };
    if (state === 'open') return { acquired: false, token: '', state: 'open' };
    this._reclaimExpiredProbe(entry, now);
    if (entry.probeInFlight) return { acquired: false, token: '', state: 'half-open' };
    const token = randomBytes(8).toString('hex');
    entry.probeInFlight = true;
    entry.probeToken = token;
    entry.probeExpiresAt = ttlMs > 0 ? now + ttlMs : 0;
    return { acquired: true, token, state: 'half-open' };
  }

  /**
   * Release a half-open probe slot ONLY if `token` matches the active probe owner.
   * Returns true if released, false if stale/mismatched or not held.
   */
  releaseProbe(modelOrKey, token) {
    const key = toModelKey(modelOrKey);
    const entry = key ? this.entries.get(key) : null;
    if (!entry || !entry.probeInFlight || !token) return false;
    if (entry.probeToken !== token) return false;
    entry.probeInFlight = false;
    entry.probeToken = '';
    entry.probeExpiresAt = 0;
    return true;
  }

  /**
   * Acquire the single half-open probe slot for a model if available.
   * Returns true for closed models and for the single winning half-open probe caller.
   */
  acquireProbe(modelOrKey, ttlMs = DEFAULT_PROBE_TTL_MS) {
    return this.acquireProbeWithToken(modelOrKey, ttlMs).acquired;
  }

  getStatus(modelOrKey) {
    const key = toModelKey(modelOrKey);
    const entry = this.entries.get(key);
    if (!entry) {
      return {
        modelKey: key,
        state: 'closed',
        probeInFlight: false,
        healthy: true,
        coolingDown: false,
        remainingSec: 0,
        cooldownUntil: '',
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
   * Re-orders candidate models so healthy models come first (allowing at most one
   * expired half-open model ahead as probe candidate) and cooling/open models are
   * pushed to the tail (sorted by earliest cooldown expiry as last-resort fallback).
   */
  orderCandidates(candidates = []) {
    const now = Date.now();
    const preferred = [];
    const deferredHalfOpen = [];
    const cooling = [];
    let probePicked = false;

    for (const c of candidates) {
      const key = toModelKey(c);
      const entry = key ? this.entries.get(key) : null;
      const state = computeEntryState(entry, now);
      if (state === 'open') {
        cooling.push({ candidate: c, until: entry.cooldownUntil || 0 });
      } else if (state === 'half-open') {
        if (!entry.probeInFlight && !probePicked) {
          probePicked = true;
          preferred.push(c);
        } else {
          deferredHalfOpen.push(c);
        }
      } else {
        preferred.push(c);
      }
    }

    cooling.sort((a, b) => a.until - b.until);
    return {
      ordered: [...preferred, ...deferredHalfOpen, ...cooling.map((x) => x.candidate)],
      skippedCooling: cooling.map((x) => ({
        modelKey: toModelKey(x.candidate),
        remainingSec: Math.max(1, Math.ceil((x.until - now) / 1000)),
      })),
    };
  }

  /**
   * Pure read-only inspection of candidate model health states.
   * Never mutates `probeInFlight` or consumes a half-open probe slot.
   */
  peekCandidates(candidates = []) {
    const now = Date.now();
    const { ordered, skippedCooling } = this.orderCandidates(candidates);
    const details = candidates.map((c) => {
      const key = toModelKey(c);
      const entry = key ? this.entries.get(key) : null;
      const formatted = entry ? this.formatEntry(entry, now) : {
        modelKey: key,
        state: 'closed',
        coolingDown: false,
        remainingSec: 0,
        failures: 0,
        lastError: '',
        probeInFlight: false,
      };
      return {
        ...c,
        modelKey: key,
        health: formatted,
      };
    });
    return { ordered, skippedCooling, details };
  }

  reset(modelOrKey = '') {
    const key = toModelKey(modelOrKey);
    if (key) {
      const existed = this.entries.delete(key);
      if (existed) this._notifyChange();
      return { resetAll: false, modelKey: key, cleared: existed ? 1 : 0 };
    }
    const count = this.entries.size;
    this.entries.clear();
    if (count > 0) this._notifyChange();
    return { resetAll: true, modelKey: '', cleared: count };
  }

  getSnapshot() {
    const now = Date.now();
    const items = [];
    let coolingCount = 0;
    let halfOpenCount = 0;
    for (const entry of this.entries.values()) {
      const formatted = this.formatEntry(entry, now);
      if (formatted.state === 'open') coolingCount += 1;
      else if (formatted.state === 'half-open') halfOpenCount += 1;
      items.push(formatted);
    }
    const stateRank = { open: 0, 'half-open': 1, closed: 2 };
    items.sort((a, b) => {
      if (stateRank[a.state] !== stateRank[b.state]) {
        return stateRank[a.state] - stateRank[b.state];
      }
      return b.remainingSec - a.remainingSec;
    });
    return {
      totalTracked: items.length,
      coolingCount,
      halfOpenCount,
      items,
    };
  }

  formatEntry(entry, now) {
    const state = computeEntryState(entry, now);
    const remainingMs = Math.max(0, (entry.cooldownUntil || 0) - now);
    const coolingDown = state === 'open';
    return {
      modelKey: entry.modelKey,
      state,
      probeInFlight: Boolean(entry.probeInFlight),
      healthy: state !== 'open',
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

export const MAX_TIMELINE_EVENTS = 60;

export const PHASE_LABELS = Object.freeze({
  queued: '排队',
  running: '执行',
  waiting_input: '待审批',
  verifying: '验收',
  rework: '返工',
  done: '完成',
  error: '失败',
  cancelled: '已中止',
  budget_tripped: '熔断',
});

/**
 * Append a phase transition event onto a task's timeline array (mutating a cloned copy).
 * Deduplicates consecutive identical phases unless `allowRepeat` is true.
 */
export function appendTimelinePhase(existing, phase, {
  at = new Date().toISOString(),
  note = '',
  allowRepeat = false,
} = {}) {
  const list = Array.isArray(existing) ? existing.slice() : [];
  const p = String(phase || '').trim();
  if (!p) return list;
  const last = list[list.length - 1];
  if (last && last.phase === p && !allowRepeat) {
    if (note && !last.note) {
      list[list.length - 1] = { ...last, note: String(note).slice(0, 120) };
    }
    return list;
  }
  list.push({
    phase: p,
    at,
    ...(note ? { note: String(note).slice(0, 120) } : {}),
  });
  if (list.length > MAX_TIMELINE_EVENTS) {
    return list.slice(list.length - MAX_TIMELINE_EVENTS);
  }
  return list;
}

/**
 * Summarize a task's timeline into waterfall segments with durations & percentages.
 */
export function summarizeTimeline(timeline, { nowMs = Date.now(), isTerminal = false } = {}) {
  if (!Array.isArray(timeline) || timeline.length === 0) {
    return { totalMs: 0, reworkCount: 0, verifyCount: 0, segments: [] };
  }
  const parsed = timeline
    .map((ev) => ({
      phase: String(ev?.phase || 'running'),
      ms: Date.parse(ev?.at || ''),
      note: ev?.note || '',
    }))
    .filter((ev) => Number.isFinite(ev.ms));

  if (parsed.length === 0) {
    return { totalMs: 0, reworkCount: 0, verifyCount: 0, segments: [] };
  }

  const segments = [];
  let reworkCount = 0;
  let verifyCount = 0;
  for (let i = 0; i < parsed.length; i += 1) {
    const cur = parsed[i];
    if (cur.phase === 'rework') reworkCount += 1;
    if (cur.phase === 'verifying') verifyCount += 1;
    const isLast = i === parsed.length - 1;
    const nextMs = isLast
      ? (isTerminal ? cur.ms : Math.max(cur.ms, nowMs))
      : Math.max(cur.ms, parsed[i + 1].ms);
    const durMs = Math.max(0, nextMs - cur.ms);
    if (isLast && isTerminal && durMs === 0) continue;
    segments.push({
      phase: cur.phase,
      label: PHASE_LABELS[cur.phase] || cur.phase,
      startMs: cur.ms,
      durationMs: durMs,
      note: cur.note,
    });
  }

  const totalMs = segments.reduce((acc, s) => acc + s.durationMs, 0);
  const denom = Math.max(1, totalMs);
  for (const s of segments) {
    s.pct = Math.max(2, Math.round((s.durationMs / denom) * 100));
  }
  return { totalMs, reworkCount, verifyCount, segments };
}

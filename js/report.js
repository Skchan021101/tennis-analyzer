// The player report: what a session's strokes have in common. Each stroke's
// checkpoint rows (from analysis.evaluate) are pooled per shot, so the report
// names what a student does well most of the time and the fix that comes up
// most often, not what one stroke happened to show.

import { METRICS, metricCopy, formatMetric, SHOT_BY_ID } from './shots.js';
import { drillFor } from './drills.js';

const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mostCommon = (a) => {
  const n = new Map();
  for (const x of a) n.set(x, (n.get(x) || 0) + 1);
  return [...n.entries()].sort((p, q) => q[1] - p[1])[0]?.[0];
};

// A finding must show up in at least this share of a shot's strokes.
export const FIX_SHARE = 0.35;
export const WORK_SHARE = 0.6;

// items: [{ shot, rows }] — rows as returned by evaluate().
// Returns, per shot in `order`, the checkpoints usually on target (works)
// and the usual faults (fixes) with a drill each, plus the top ones overall.
export function aggregateFindings(items, order = Object.keys(SHOT_BY_ID), { refName = 'the reference' } = {}) {
  const shots = [];
  for (const shot of order) {
    const list = items.filter((it) => it.shot === shot && it.rows?.length);
    if (!list.length) continue;
    const n = list.length;
    const byKey = new Map();
    for (const it of list) {
      for (const r of it.rows) {
        if (r.status === 'none') continue;
        if (!byKey.has(r.key)) byKey.set(r.key, []);
        byKey.get(r.key).push(r);
      }
    }
    const works = [], fixes = [];
    for (const [key, rows] of byKey) {
      const rated = rows.length;
      const good = rows.filter((r) => r.status === 'good');
      if (good.length / rated >= WORK_SHARE && good.length >= Math.min(2, n)) {
        works.push({
          key, label: METRICS[key].label, share: good.length / rated, count: good.length, rated,
          source: mostCommon(rows.map((r) => r.source)),
          studentText: formatMetric(key, median(rows.map((r) => r.student))),
          targetText: mostCommon(rows.map((r) => r.targetText)),
        });
      }
      for (const direction of ['lo', 'hi']) {
        // Just outside the pros' range is no fault.
        const off = rows.filter((r) => (r.status === 'work' || (r.status === 'close' && r.source !== 'pros')) && r.direction === direction);
        if (!off.length || off.length / n < FIX_SHARE) continue;
        const source = mostCommon(off.map((r) => r.source));
        const s = formatMetric(key, median(off.map((r) => r.student)));
        const t = mostCommon(off.map((r) => r.targetText));
        const ref = source === 'ref' ? refName : source === 'pros' ? 'the pros' : 'the guide range';
        fixes.push({
          key, direction, label: METRICS[key].label, share: off.length / n, count: off.length, rated,
          severity: off.reduce((a, r) => a + r.severity, 0) / off.length,
          studentText: s, targetText: t, source,
          text: metricCopy(key, shot, direction).replaceAll('{s}', s).replaceAll('{t}', t).replaceAll('{ref}', ref),
          drill: drillFor(key, direction, shot),
        });
      }
    }
    works.sort((a, b) => (a.source === 'guide' ? 1 : 0) - (b.source === 'guide' ? 1 : 0) || b.share - a.share);
    fixes.sort((a, b) => b.count - a.count || b.severity - a.severity);
    shots.push({ shot, n, works: works.slice(0, 2), fixes: fixes.slice(0, 2) });
  }
  // Overall: the most common fix (and strength) of the shots hit most, so
  // the report leads with what matters for this student.
  const byCount = [...shots].sort((a, b) => b.n - a.n);
  const pick = (k, max) => {
    const out = [];
    for (let round = 0; out.length < max && round < 2; round++) {
      for (const s of byCount) {
        const f = s[k][round];
        if (f && out.length < max) out.push({ shot: s.shot, ...f });
      }
    }
    return out;
  };
  return { shots, works: pick('works', 3), fixes: pick('fixes', 2) };
}

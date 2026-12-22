// Session review for live coaching: every stroke of a session is kept, and
// for each shot the best and weakest are picked out so a student can see the
// difference straight after a drill.
//
// Pure functions only (no DOM), so they can be tested in Node.

// Each live stroke keeps its pose for the whole session. Video frames are
// large, so only some strokes keep them:
// - the newest DECODED strokes keep ready-to-draw frames (about 20 MB each),
// - the newest VIDEO strokes, plus each shot's best and weakest, keep their
//   frames compressed (about 1-2 MB each),
// - older ones keep the skeleton only, which still compares fully.
export const SESSION_LIMITS = { decoded: 8, video: 60, strokes: 400 };

// strokes: [{ shot, score, onTarget, rated }], in the order they were hit.
// order: shot ids in display order.
// Returns { total, groups: [{ shot, count, metric, avg, best, worst }] } where
// best and worst are { i, value } (i = index into strokes) or null. A stroke is
// ranked by its match score with a reference, or, when any stroke of that shot
// has none, by the share of checkpoints on target (0-100) for all of them.
export function summarizeSession(strokes, order = []) {
  const byShot = new Map();
  strokes.forEach((s, i) => {
    if (!s || !s.shot) return;
    if (!byShot.has(s.shot)) byShot.set(s.shot, []);
    byShot.get(s.shot).push({ i, s });
  });
  const rank = (id) => { const k = order.indexOf(id); return k < 0 ? order.length : k; };
  const shots = [...byShot.keys()].sort((a, b) => rank(a) - rank(b));
  const groups = shots.map((shot) => {
    const items = byShot.get(shot);
    // Compare like with like: match scores when every stroke has one,
    // otherwise checkpoints for all of them.
    const allMatch = items.every(({ s }) => s.score != null);
    const vals = items.map(({ i, s }) => {
      const v = allMatch ? { metric: 'match', value: s.score } : (s.rated > 0 ? { metric: 'checkpoints', value: Math.round((100 * s.onTarget) / s.rated) } : null);
      return v ? { i, value: v.value } : null;
    }).filter(Boolean);
    const metric = allMatch ? 'match' : 'checkpoints';
    if (!vals.length) return { shot, count: items.length, metric, avg: null, best: null, worst: null, trend: null, streak: null };
    let best = vals[0], worst = vals[0];
    for (const v of vals) {
      if (v.value > best.value) best = v; // earliest wins a tie
      if (v.value < worst.value) worst = v;
    }
    const avg = Math.round(vals.reduce((t, v) => t + v.value, 0) / vals.length);
    return { shot, count: items.length, metric, avg, best, worst: vals.length > 1 && worst.i !== best.i ? worst : null, trend: trendOf(vals), streak: streakOf(vals) };
  });
  return { total: strokes.length, groups };
}

// How strokes are scored. 2: against the range of all the pros. Scores from
// different editions can't be drawn on one line.
export const SCORING = 2;

// A good stroke: a match score of 75 or more (green on the score ring), or 75%
// of the checkpoints on target.
export const GOOD = 75;

const mean = (xs) => Math.round(xs.reduce((t, x) => t + x.value, 0) / xs.length);

// How the shot changed through the session: the first strokes against the
// last ones (up to 10 of each, never sharing a stroke). Needs 4 strokes.
// Returns { n, first, last, change } or null.
export function trendOf(vals) {
  if (vals.length < 4) return null;
  const n = Math.min(10, Math.floor(vals.length / 2));
  const first = mean(vals.slice(0, n)), last = mean(vals.slice(-n));
  return { n, first, last, change: last - first };
}

// The longest run of good strokes of one shot in a row (the earliest wins a
// tie). from and to are indices into the session's strokes. Needs 2 strokes.
// Returns { length, from, to } or null.
export function streakOf(vals, good = GOOD) {
  let best = null, start = -1;
  vals.forEach((v, k) => {
    if (v.value >= good) {
      if (start < 0) start = k;
      const length = k - start + 1;
      if (length >= 2 && (!best || length > best.length)) best = { length, from: vals[start].i, to: v.i };
    } else start = -1;
  });
  return best;
}

// A whole session as one History record: the summary per shot and each
// stroke's result, without frames (a few KB). meta: { id, createdAt,
// student, source, view, hand, duration }.
export function sessionRecord(strokes, summary, meta) {
  return {
    ...meta,
    kind: 'session',
    total: summary.total,
    groups: summary.groups.map((g) => ({
      shot: g.shot, count: g.count, metric: g.metric, avg: g.avg,
      best: g.best?.value ?? null, worst: g.worst?.value ?? null, trend: g.trend, streak: g.streak?.length ?? null,
    })),
    strokes: strokes.map((s) => ({ shot: s.shot, score: s.score ?? null, onTarget: s.onTarget || 0, rated: s.rated || 0 })),
  };
}

// One student's progress per shot across saved sessions, oldest first.
// Each shot uses one measure throughout: match scores when any session has
// them, otherwise checkpoints on target, so the line never mixes the two.
// Returns [{ shot, metric, points: [{ t, value, count, id }] }] in `order`.
// scoring: only sessions scored that way (they can't share a line).
export function progressByShot(records, student, order = [], scoring = null) {
  const byShot = new Map();
  for (const r of records) {
    if (r.kind !== 'session' || (student && r.student !== student)) continue;
    if (scoring && (r.scoring || 1) !== scoring) continue;
    for (const g of r.groups || []) {
      if (g.avg == null) continue;
      if (!byShot.has(g.shot)) byShot.set(g.shot, []);
      byShot.get(g.shot).push({ t: r.createdAt, value: g.avg, count: g.count, metric: g.metric, id: r.id });
    }
  }
  const rank = (id) => { const k = order.indexOf(id); return k < 0 ? order.length : k; };
  return [...byShot.keys()].sort((a, b) => rank(a) - rank(b)).map((shot) => {
    const all = byShot.get(shot);
    const metric = all.some((p) => p.metric === 'match') ? 'match' : 'checkpoints';
    const points = all.filter((p) => p.metric === metric).sort((a, b) => a.t - b.t).map(({ t, value, count, id }) => ({ t, value, count, id }));
    return { shot, metric, points };
  });
}

// Which strokes keep video frames, given n strokes in the session.
// keep: indices that must keep ready-to-draw frames (the stroke on screen and
// the one it is compared with). protect: indices that must keep their video
// (best and weakest of each shot).
// Returns { decoded: Set, video: Set }; decoded is always within video.
export function planFrames(n, { keep = [], protect = [], limits = SESSION_LIMITS } = {}) {
  const decoded = new Set();
  const video = new Set();
  for (let i = Math.max(0, n - limits.decoded); i < n; i++) decoded.add(i);
  for (let i = Math.max(0, n - limits.video); i < n; i++) video.add(i);
  for (const i of protect) if (i >= 0 && i < n) video.add(i);
  for (const i of keep) if (i >= 0 && i < n) { decoded.add(i); video.add(i); }
  return { decoded, video };
}

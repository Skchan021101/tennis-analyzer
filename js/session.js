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
    if (!vals.length) return { shot, count: items.length, metric, avg: null, best: null, worst: null };
    let best = vals[0], worst = vals[0];
    for (const v of vals) {
      if (v.value > best.value) best = v; // earliest wins a tie
      if (v.value < worst.value) worst = v;
    }
    const avg = Math.round(vals.reduce((t, v) => t + v.value, 0) / vals.length);
    return { shot, count: items.length, metric, avg, best, worst: vals.length > 1 && worst.i !== best.i ? worst : null };
  });
  return { total: strokes.length, groups };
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

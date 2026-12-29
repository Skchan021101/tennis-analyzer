// Works out where the camera stands from the strokes themselves, so nobody
// has to say. One stroke is a hint; a few that agree are an answer.
import { VIEW_MODEL } from './viewmodel.js';
import { normalizePoses } from './strokenet.js';

export const VIEW_AFTER = 5;    // strokes needed before the angle is decided
export const VIEW_SURE = 0.95;  // how clear it must be; otherwise the coach is asked

const pct = (sorted, p) => { const x = (sorted.length - 1) * p, i = Math.floor(x); return sorted[i] + ((sorted[i + 1] ?? sorted[i]) - sorted[i]) * (x - i); };

function features(k) {
  const x = (f, j) => f[j][0];
  const series = [
    (f) => x(f, 5) - x(f, 6), (f) => x(f, 11) - x(f, 12), (f) => x(f, 15) - x(f, 16), (f) => x(f, 5) + x(f, 6), (f) => x(f, 9), (f) => x(f, 10),
    (f) => x(f, 13) - x(f, 15), (f) => x(f, 14) - x(f, 16), (f) => x(f, 7) - x(f, 5), (f) => x(f, 8) - x(f, 6),
  ];
  const out = [];
  for (const s of series) { const v = k.map(s).sort((a, b) => a - b); for (const p of [0.1, 0.3, 0.5, 0.7, 0.9]) out.push(pct(v, p)); }
  const step = (j, c) => k.slice(1).map((f, i) => f[j][c] - k[i][j][c]);
  const size = (c) => { const v = [...step(9, c), ...step(10, c)]; return v.reduce((s, y) => s + Math.abs(y), 0) / v.length; };
  const hand = step(10, 0).sort((a, b) => a - b);
  out.push(size(0), size(1), pct(hand, 0.98), pct(hand, 0.02));
  return out;
}

const soft = (z) => { const top = Math.max(...z), e = z.map((v) => Math.exp(v - top)), s = e.reduce((a, b) => a + b, 0); return e.map((v) => v / s); };

// { side, behind, front } adding up to 1, for one captured stroke.
export function viewChances(stroke, hand = 'R') {
  const x = features(normalizePoses(stroke.frames, hand)), sum = VIEW_MODEL.views.map(() => 0);
  for (const n of VIEW_MODEL.nets) {
    const h = n.W1.map((w, i) => Math.max(0, w.reduce((s, v, j) => s + (v * (x[j] - n.mu[j])) / n.sd[j], n.b1[i])));
    soft(n.W2.map((w, i) => w.reduce((s, v, j) => s + v * h[j], n.b2[i]))).forEach((p, i) => { sum[i] += p / VIEW_MODEL.nets.length; });
  }
  return Object.fromEntries(VIEW_MODEL.views.map((v, i) => [v, sum[i]]));
}

// All strokes of one session together: { view, p, sure }. Strokes of one
// player resemble each other, so ten count for less than ten times one.
export function decideView(chances) {
  const n = chances.length;
  if (!n) return { view: null, p: 0, sure: false };
  const views = VIEW_MODEL.views;
  const p = soft(views.map((v) => (chances.reduce((s, c) => s + Math.log(c[v] + 0.03), 0) / n) * Math.sqrt(n)));
  const best = p.indexOf(Math.max(...p));
  return { view: views[best], p: p[best], sure: n >= VIEW_AFTER && p[best] >= VIEW_SURE };
}

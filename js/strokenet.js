// The stroke finder: a small network that reads the player's whole movement,
// before and after, and says at every moment "no hit" or which shot was hit.
// Hand speed alone can't tell a take-back or a recovery from a hit; this can.
// Pure functions, so it runs in the page, in the live camera's worker and in
// the tests. The weights are in strokenetmodel.js.
import { MODEL } from './strokenetmodel.js';

export const NET_FPS = 30;
const FLIP = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15];

const bytes = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
function unpack(t) { // weights are stored as one byte each, with a scale per output
  if (t.f) return new Float32Array(bytes(t.f));
  const q = new Int8Array(bytes(t.q)), m = new Float32Array(bytes(t.m)), out = new Float32Array(q.length), per = q.length / m.length;
  for (let i = 0; i < q.length; i++) out[i] = q[i] * m[(i / per) | 0];
  return out;
}
let net = null;
const loadNet = () => (net ||= MODEL.nets.map((n) => {
  const g = (k) => [unpack(n.t[`${k}.weight`]), unpack(n.t[`${k}.bias`])];
  return { C: n.C, inp: g('inp'), out: g('out'), blocks: n.dil.map((d, i) => ({ d, a: g(`b.${i}.0`), p: g(`b.${i}.1`) })) };
}));

const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Poses centred on the hips and measured in torso lengths, y up. Left-handers
// are mirrored, so the network only ever sees right-handers.
export function normalizePoses(frames, hand = 'R') {
  const n = frames.length, half = (f, a, b, c) => (f[a][c] + f[b][c]) / 2;
  const hip = frames.map((f) => [half(f, 11, 12, 0), half(f, 11, 12, 1)]);
  const torso = Math.max(median(frames.map((f, i) => Math.hypot(half(f, 5, 6, 0) - hip[i][0], half(f, 5, 6, 1) - hip[i][1]))), 1e-3);
  const at = (i) => Math.max(0, Math.min(n - 1, i)), left = hand === 'L';
  return frames.map((f, i) => {
    let hx = 0, hy = 0;
    for (let k = -2; k <= 2; k++) { hx += hip[at(i + k)][0] / 5; hy += hip[at(i + k)][1] / 5; }
    return f.map((_, j) => { const p = f[left ? FLIP[j] : j]; return [((left ? -1 : 1) * (p[0] - hx)) / torso, -(p[1] - hy) / torso, p[2]]; });
  });
}

// One layer: every output is a weighted sum of the inputs at K moments, d frames apart.
function conv(x, Ci, T, [W, B], Co, K, d) {
  const y = new Float32Array(Co * T), h = (K - 1) / 2;
  for (let o = 0; o < Co; o++) {
    const yo = o * T;
    for (let t = 0; t < T; t++) y[yo + t] = B[o];
    for (let c = 0; c < Ci; c++) {
      const xc = c * T;
      for (let k = 0; k < K; k++) {
        const w = W[(o * Ci + c) * K + k], s = (k - h) * d, a = Math.max(0, -s), b = Math.min(T, T - s);
        for (let t = a; t < b; t++) y[yo + t] += w * x[xc + t + s];
      }
    }
  }
  return y;
}
const relu = (x) => { for (let i = 0; i < x.length; i++) if (x[i] < 0) x[i] = 0; return x; };

// For every frame: [no hit, ...one value per shot], adding up to 1.
export function hitChances(poses) {
  const T = poses.length, D = 85, K = MODEL.classes.length + 1, nets = loadNet();
  const x = new Float32Array(D * T), out = Array.from({ length: T }, () => new Float32Array(K));
  for (let t = 0; t < T; t++) for (let j = 0; j < 17; j++) {
    x[2 * j * T + t] = poses[t][j][0];
    x[(2 * j + 1) * T + t] = poses[t][j][1];
    x[(34 + j) * T + t] = poses[t][j][2];
    if (t > 0 && t < T - 1) for (let c = 0; c < 2; c++) x[(51 + 2 * j + c) * T + t] = 2 * (poses[t + 1][j][c] - poses[t - 1][j][c]);
  }
  for (const n of nets) {
    const h = relu(conv(x, D, T, n.inp, n.C, 1, 1));
    for (const b of n.blocks) {
      const r = conv(relu(conv(h, n.C, T, b.a, n.C, 5, b.d)), n.C, T, b.p, n.C, 1, 1);
      for (let i = 0; i < h.length; i++) h[i] += r[i];
    }
    const z = conv(h, n.C, T, n.out, K, 1, 1);
    for (let t = 0; t < T; t++) {
      let top = -Infinity, sum = 0;
      for (let c = 0; c < K; c++) top = Math.max(top, z[c * T + t]);
      const e = new Array(K);
      for (let c = 0; c < K; c++) sum += (e[c] = Math.exp(z[c * T + t] - top));
      for (let c = 0; c < K; c++) out[t][c] += e[c] / sum / nets.length;
    }
  }
  return out;
}

// The app has no forehand slice, so its share is left out of the names.
const NAMED = MODEL.classes.map((c, i) => [c, i]).filter(([c]) => c !== 'fslice');
function sharesAround(P, i) {
  const v = new Array(MODEL.classes.length).fill(0);
  for (let k = Math.max(0, i - 5); k < Math.min(P.length, i + 6); k++) for (let j = 0; j < v.length; j++) v[j] += P[k][j + 1];
  const sum = NAMED.reduce((s, [, j]) => s + v[j], 0) || 1;
  return Object.fromEntries(NAMED.map(([c, j]) => [c, v[j] / sum]));
}

export const LEAST = 0.45;      // how clear a hit must be (about 1 = certain)
export const HIT_GAP = 0.8;     // seconds between two hits of one player

// Every hit in the frames: [{ i, score, probs }], i being the (fractional) frame of contact.
export function hitsIn(P, { least = LEAST, gap = Math.round(HIT_GAP * NET_FPS) } = {}) {
  const any = P.map((p) => 1 - p[0]);
  const clear = any.map((_, i) => { let s = 0; for (let k = -3; k <= 3; k++) s += any[i + k] || 0; return s / 5; });
  const found = [];
  for (const i of clear.map((_, k) => k).sort((a, b) => clear[b] - clear[a])) {
    if (clear[i] < least) break;
    if (found.some((h) => Math.abs(h.at - i) <= gap)) continue;
    let c = 0, s = 0;
    for (let k = Math.max(0, i - 5); k < Math.min(P.length, i + 6); k++) { c += k * any[k]; s += any[k]; }
    found.push({ at: i, i: c / s, score: clear[i], probs: sharesAround(P, i) });
  }
  return found.sort((a, b) => a.i - b.i);
}

export const findHits = (frames, { hand = 'R', least } = {}) => (frames.length < 8 ? [] : hitsIn(hitChances(normalizePoses(frames, hand)), { least }));

// Contact frames of every stroke in a tracked clip (30 frames a second).
// Long clips are read in overlapping pieces.
const PIECE = 900, OVERLAP = 90;
export function findStrokes(seq, { hand = 'R', sensitivity = 1 } = {}) {
  const n = seq.frames.length, hits = [];
  for (let a = 0; a < n; a += PIECE) {
    const from = Math.max(0, a - OVERLAP), to = Math.min(n, a + PIECE + OVERLAP);
    for (const h of findHits(seq.frames.slice(from, to), { hand, least: LEAST / sensitivity })) {
      const i = from + h.i;
      if (i >= a && i < a + PIECE && !(hits.length && i - hits[hits.length - 1] < HIT_GAP * NET_FPS)) hits.push(i);
    }
    if (to === n) break;
  }
  return hits.map((i) => Math.max(1, Math.min(n - 2, Math.round(i))));
}

// How sure the name must be before the app stops asking.
export const NAME_SURE = 0.9;
export const VOLLEY_SURE = 0.97;
// From the front these pairs look alike without seeing the ball or the
// racquet face, so the coach is always asked.
const ALIKE_IN_FRONT = ['serve', 'overhead', 'slice', 'bhVolley'];

// Which shot a captured stroke is. Same answer shape as analysis.detectShot.
export function nameShot(stroke, { hand = 'R', view = 'side' } = {}) {
  const f = stroke.frames, pad = 30; // the player is held still before and after the capture
  const P = hitChances(normalizePoses([...Array(pad).fill(f[0]), ...f, ...Array(pad).fill(f[f.length - 1])], hand));
  const probs = sharesAround(P, pad + Math.round(stroke.contact));
  const best = Object.entries(probs).sort((a, b) => b[1] - a[1]);
  const [shot, confidence] = best[0];
  // From the side and behind, a compact groundstroke can pass for a volley.
  const bar = view !== 'front' && /Volley$/.test(shot) ? VOLLEY_SURE : NAME_SURE;
  const sure = confidence >= bar && !(view === 'front' && ALIKE_IN_FRONT.includes(shot));
  return { shot, confidence, sure, alternatives: best.slice(0, 2).map(([s, p]) => ({ shot: s, p })), method: 'net' };
}

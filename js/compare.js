// Comparing a stroke with the pros. At four key moments (take-back, forward
// swing, contact, finish) the direction of each arm, leg and the trunk is held
// against how a group of skilled players do it (js/proranges.js), or against
// one chosen stroke. A part only counts as different when it is further out
// than pros differ from each other, and the furthest-out parts weigh most, so
// one clear fault isn't averaged away.
//
// Pure functions only (no DOM), so they can be tested in Node.

import { C, CANON, dist, poseAt } from './analysis.js';
import { PRO_RANGES } from './proranges.js';

export const MOMENTS = [
  { id: 'prep', name: 'take-back', w: 0.3 },
  { id: 'swing', name: 'forward swing', w: 0.15 },
  { id: 'contact', name: 'contact', w: 0.35 },
  { id: 'finish', name: 'finish', w: 0.2 },
];
// Body parts, as lines between two joints of the canonical skeleton.
export const PARTS = [
  { id: 'upperArm', a: 'hitSho', b: 'hitElb', w: 2, name: 'hitting upper arm' },
  { id: 'forearm', a: 'hitElb', b: 'hitWri', w: 2, name: 'hitting forearm' },
  { id: 'offUpperArm', a: 'offSho', b: 'offElb', w: 0.7, name: 'other upper arm' },
  { id: 'offForearm', a: 'offElb', b: 'offWri', w: 0.7, name: 'other forearm' },
  { id: 'trunk', a: null, b: null, w: 1.5, name: 'upper body' },
  { id: 'thigh', a: 'hitHip', b: 'hitKnee', w: 1, name: 'thigh on the hitting side' },
  { id: 'shin', a: 'hitKnee', b: 'hitAnk', w: 1, name: 'lower leg on the hitting side' },
  { id: 'offThigh', a: 'offHip', b: 'offKnee', w: 1, name: 'other thigh' },
  { id: 'offShin', a: 'offKnee', b: 'offAnk', w: 1, name: 'other lower leg' },
];
const SEEN = 0.25;
const ERROR = 0.15; // tracking error, as a share of the limb's length (about 12°)
const FEW = 3; // players: with fewer, the group's own spread says little
const DEFAULT_SD = 0.3;
const OUT = 1.6; // times the pros' spread: listed as a difference
// Clear enough to tell a student about. At 1.6, 84% of pros the app had never
// seen would be told something (checkpoints included); at 3, 28%.
export const CLEAR = 3;

const midOf = (p, a, b) => [(p[C[a]][0] + p[C[b]][0]) / 2, (p[C[a]][1] + p[C[b]][1]) / 2];
const ends = (p, part) => (part.a ? [p[C[part.a]], p[C[part.b]]] : [midOf(p, 'hitHip', 'offHip'), midOf(p, 'hitSho', 'offSho')]);

export function momentIndex(an, id) {
  const e = an.events;
  return id === 'swing' ? e.prep + 0.6 * (e.contact - e.prep) : e[id];
}

// Each part's direction at each moment: { prep: { forearm: [x, y], … }, … }.
// Lengths are shares of that limb's own longest reach in the stroke, so tall
// and short players compare; null where the camera didn't see it.
export function strokeShape(an) {
  const len = limbLengths(an);
  return Object.fromEntries(MOMENTS.map((m) => [m.id, shapeAt(an, momentIndex(an, m.id), len)]));
}

export function limbLengths(an) {
  const len = {};
  for (const part of PARTS) {
    const all = an.canon.map((p) => dist(...ends(p, part))).sort((x, y) => x - y);
    len[part.id] = all[Math.floor(0.9 * (all.length - 1))] || 1;
  }
  return len;
}

export function shapeAt(an, at, len = limbLengths(an)) {
  const p = poseAt(an, at), conf = an.conf?.[Math.round(at)], out = {};
  for (const part of PARTS) {
    const seen = !conf || (part.a ? [part.a, part.b] : ['hitHip', 'offHip', 'hitSho', 'offSho']).every((j) => conf[C[j]] >= SEEN);
    const [a, b] = ends(p, part);
    out[part.id] = seen ? [(b[0] - a[0]) / len[part.id], (b[1] - a[1]) / len[part.id]] : null;
  }
  return out;
}

// The usual body position of the pros at one moment, as limb directions. The
// average of many directions is shorter than any of them, so the spread is
// added back to the length.
export function rangeShape(range, moment) {
  const g = range?.shape?.[moment];
  if (!g) return null;
  return Object.fromEntries(Object.entries(g).map(([k, [x, y, sd]]) => {
    const d = Math.hypot(x, y) || 1, f = Math.min(1, Math.hypot(d, sd)) / d;
    return [k, [x * f, y * f]];
  }));
}

// A body position redrawn with this player's own limbs, standing on their
// hips: what the pros' position would look like on this body. Parts missing
// from the shape stay as the player has them. Canonical coordinates.
export function poseOnBody(an, at, shape, len = limbLengths(an)) {
  const p = poseAt(an, at), out = p.map((q) => [q[0], q[1]]);
  const own = shapeAt({ ...an, conf: null }, at, len);
  const v = (id) => { const [x, y] = shape[id] || own[id]; return [x * len[id], y * len[id]]; };
  const put = (j, from, d) => { out[C[j]] = [from[0] + d[0], from[1] + d[1]]; return out[C[j]]; };
  const hips = midOf(p, 'hitHip', 'offHip'), sho = midOf(p, 'hitSho', 'offSho');
  const top = [hips[0] + v('trunk')[0], hips[1] + v('trunk')[1]];
  for (const j of ['head', 'hitSho', 'offSho']) put(j, top, [p[C[j]][0] - sho[0], p[C[j]][1] - sho[1]]);
  put('hitWri', put('hitElb', out[C.hitSho], v('upperArm')), v('forearm'));
  put('offWri', put('offElb', out[C.offSho], v('offUpperArm')), v('offForearm'));
  put('hitAnk', put('hitKnee', out[C.hitHip], v('thigh')), v('shin'));
  put('offAnk', put('offKnee', out[C.offHip], v('offThigh')), v('offShin'));
  return out.slice(0, CANON.length);
}

// A difference in a few words a coach would use. off: where the end of the
// limb is compared with the pros' ([x, y], x along the swing, y up).
const JOINT = { upperArm: 'Elbow', forearm: 'Hand', offUpperArm: 'Other elbow', offForearm: 'Other hand', thigh: 'Knee', offThigh: 'Other knee', shin: 'Foot', offShin: 'Other foot' };
export function describeDiff({ part, off }, view = 'side') {
  const [x, y] = off;
  if (part === 'trunk') return view !== 'side' ? 'Body leaning to one side' : x < 0 ? 'Leaning back' : 'Leaning too far in';
  const j = JOINT[part];
  if (Math.abs(y) >= Math.abs(x)) return `${j} ${y < 0 ? 'too low' : 'too high'}`;
  if (view !== 'side') return `${j} ${x < 0 ? 'not far enough across' : 'too far across'}`;
  return `${j} ${x < 0 ? 'too far back' : 'too far forward'}`;
}

export const proRange = (shot, view, ranges = PRO_RANGES) => ranges[shot]?.[view] || null;

const angle = (a, b) => {
  if (Math.hypot(...a) < 0.35 || Math.hypot(...b) < 0.35) return null; // pointing at the camera: no angle to read
  const d = Math.abs(Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0])) * 180 / Math.PI;
  return Math.round(Math.min(d, 360 - d));
};
const partScore = (z) => Math.max(0, Math.min(100, 100 - (100 * (z - 0.7)) / 1.6)); // full marks within the pros' spread

// Compare a stroke with the pros' range, with one reference, or (both given)
// with whichever is nearer for each part.
// Returns { score, phases: { prep, contact, finish }, diffs } or null when
// there is nothing to compare; diffs are the parts clearly outside, the
// furthest first: [{ moment, part, name, z, deg, off }].
export function compareShape(an, { range = null, ref = null, spread = range } = {}) {
  if (!range?.shape && !ref) return null;
  const s = strokeShape(an), r = ref ? strokeShape(ref) : null;
  const scores = {}, diffs = [];
  let total = 0, weight = 0;
  for (const m of MOMENTS) {
    const parts = [];
    for (const part of PARTS) {
      const v = s[m.id][part.id];
      if (!v) continue;
      const g = range?.shape?.[m.id]?.[part.id], sd0 = spread?.shape?.[m.id]?.[part.id]?.[2] ?? DEFAULT_SD;
      const sd = Math.hypot((spread?.players ?? 0) < FEW ? Math.max(sd0, DEFAULT_SD) : sd0, ERROR);
      const targets = [g && [g[0], g[1]], r?.[m.id][part.id]].filter(Boolean);
      if (!targets.length) continue;
      const near = targets.map((t) => ({ t, z: dist(v, t) / sd })).reduce((x, y) => (y.z < x.z ? y : x));
      parts.push({ w: part.w, v: partScore(near.z) });
      if (near.z >= OUT) diffs.push({ moment: m.id, part: part.id, name: part.name, z: near.z, w: part.w, deg: angle(v, near.t), off: [v[0] - near.t[0], v[1] - near.t[1]] });
    }
    if (parts.length < 4) { scores[m.id] = null; continue; } // too little seen to judge
    const avg = (xs) => xs.reduce((t, x) => t + x.w * x.v, 0) / xs.reduce((t, x) => t + x.w, 0);
    const worst = [...parts].sort((x, y) => x.v - y.v).slice(0, 3);
    scores[m.id] = 0.5 * avg(parts) + 0.5 * avg(worst);
    total += m.w * scores[m.id]; weight += m.w;
  }
  if (weight < 0.5) return null;
  diffs.sort((x, y) => y.z * Math.sqrt(y.w) - x.z * Math.sqrt(x.w));
  const r0 = (v) => (v == null ? null : Math.round(v));
  return { score: r0(total / weight), phases: { prep: r0(scores.prep), contact: r0(scores.contact), finish: r0(scores.finish) }, diffs };
}

const ROW = { good: 100, close: 60, work: 0 };
const FORM = 0.5; // share of the match score from the shape; the rest from the checkpoints
// The match score: the shape of the swing, plus the measured checkpoints
// (knee bend, contact point, timing) that a shape can't show.
export function matchScore(shape, rows) {
  if (!shape) return null;
  const rated = rows.filter((r) => r.source !== 'guide' && ROW[r.status] != null);
  if (rated.length < 2) return shape.score;
  const w = (r) => r.weight || 1;
  const cp = rated.reduce((t, r) => t + w(r) * ROW[r.status], 0) / rated.reduce((t, r) => t + w(r), 0);
  return Math.round(FORM * shape.score + (1 - FORM) * cp);
}

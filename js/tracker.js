// The live tracker: what the player is doing right now, from each camera
// frame as it arrives. Strokes are still found, confirmed and scored by
// LiveSession.detect (capture.js) about 1.6 s after the hit; this only reads
// the movement in the meantime, so the screen reacts while the player swings.
//
// Pure functions only (no DOM), so they can be tested in Node.

import { KP, dist, mid, torsoLength, bodyVisible, VIEW_SPEED } from './analysis.js';
import { shotConfig } from './shots.js';

export const PHASES_LIVE = [
  { id: 'ready', name: 'Ready' },
  { id: 'load', name: 'Getting set' },
  { id: 'swing', name: 'Swing' },
  { id: 'finish', name: 'Follow-through' },
];

const SEEN = 0.2;
const SPEED_SPAN = 0.06; // seconds the hand's movement is measured over
const MAX_GAP = 0.3; // seconds without the hand before the reading restarts
const PREP_SHARE = 0.35; // of the swing speed: the hand is on the move
const SETTLE = 0.45; // seconds the hand stays slow before "Ready" again
const MAX_SWING = 0.7, MAX_FINISH = 1.2; // seconds

// Box around the player, with a margin for the head, feet and racquet.
// Returns { x, y, w, h } in video pixels, kept inside the frame, or null.
export function playerBox(kps, w, h) {
  const pts = kps.filter((p) => p[2] >= SEEN);
  if (pts.length < 5) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = 0.12 * Math.max(x1 - x0, y1 - y0);
  const l = Math.max(0, x0 - pad), t = Math.max(0, y0 - pad);
  const r = Math.min(w, x1 + pad), b = Math.min(h, y1 + pad);
  return r > l && b > t ? { x: l, y: t, w: r - l, h: b - t } : null;
}

// What to change when the player can't be followed, in words a coach can act
// on from behind the phone. null when the picture is fine.
export function framing(kps, w, h, visible) {
  const seen = (...i) => i.every((k) => kps[k][2] >= SEEN);
  if (!kps.some((p) => p[2] >= SEEN)) return 'Stand where the camera can see you';
  if (!visible) return 'Get the whole body in the picture';
  if (!seen(KP.lAnk) && !seen(KP.rAnk)) return 'Feet are cut off. Move the phone back';
  const box = playerBox(kps, w, h);
  return box && box.h < 0.22 * h ? 'Move the phone closer' : null;
}

export class SwingTracker {
  constructor() { this.reset(); }

  reset() {
    this.hist = []; // { t, rel } hand position from the hips
    this.torsos = [];
    this.phase = 'search';
    this.since = 0; // when the phase began
    this.fast = 0; // frames in a row at swing speed
    this.moving = 0;
    this.slowSince = null;
    this.peak = 0; // fastest in the swing under way
    this.lastPeak = 0; // fastest in the last finished swing
    this.low = Infinity; // slowest since the swing ended
    this.box = null;
  }

  go(phase, t) { this.phase = phase; this.since = t; this.slowSince = null; }

  // One frame. t in seconds; config as in LiveSession ({ hand, shot, view,
  // sensitivity }). speed is in torso lengths per second, like the hand speed
  // in the checkpoints, or null when the hand can't be seen.
  update(t, kps, { hand = 'R', shot = 'auto', view = 'side', sensitivity = 1 } = {}, w = Infinity, h = Infinity) {
    const visible = bodyVisible(kps);
    const box = visible ? playerBox(kps, w, h) : null;
    // Smooth the box so it follows the player without shaking.
    if (!box) this.box = null;
    else if (!this.box) this.box = box;
    else for (const k of ['x', 'y', 'w', 'h']) this.box[k] += (box[k] - this.box[k]) * 0.35;

    const swingAt = (shotConfig(shot).minSpeed * (VIEW_SPEED[view] || 1)) / sensitivity;
    if (!visible) {
      this.hist = [];
      this.fast = this.moving = 0;
      if (this.phase !== 'search') this.go('search', t);
      return this.reading(null, swingAt);
    }
    if (this.phase === 'search') this.go('ready', t);

    this.torsos.push(torsoLength([kps]));
    if (this.torsos.length > 45) this.torsos.shift();
    const torso = [...this.torsos].sort((a, b) => a - b)[this.torsos.length >> 1];

    const speed = this.speed(t, kps, hand, torso);
    if (speed != null) this.step(t, speed, swingAt);
    return this.reading(speed, swingAt);
  }

  // Hand speed relative to the hips, so running doesn't look like a swing.
  speed(t, kps, hand, torso) {
    const p = kps[hand === 'L' ? KP.lWri : KP.rWri];
    if (p[2] < SEEN) return null;
    const hips = mid(kps[KP.lHip], kps[KP.rHip]);
    const rel = [p[0] - hips[0], p[1] - hips[1]];
    const last = this.hist[this.hist.length - 1];
    if (last && t - last.t > MAX_GAP) this.hist = [];
    this.hist.push({ t, rel });
    while (this.hist.length > 2 && t - this.hist[1].t >= SPEED_SPAN) this.hist.shift();
    const from = this.hist[0];
    return t > from.t ? dist(rel, from.rel) / (t - from.t) / torso : null;
  }

  step(t, v, swingAt) {
    const prepAt = PREP_SHARE * swingAt;
    this.fast = v >= swingAt ? this.fast + 1 : 0; // two in a row: not a tracking glitch
    this.moving = v >= prepAt ? this.moving + 1 : 0;
    if (v >= prepAt) this.slowSince = null;
    else if (this.slowSince == null) this.slowSince = t;
    const settled = this.slowSince != null && t - this.slowSince >= SETTLE;
    const age = t - this.since;

    if (this.phase === 'swing') {
      this.peak = Math.max(this.peak, v);
      if (v < 0.5 * this.peak || age > MAX_SWING) { this.lastPeak = this.peak; this.low = v; this.go('finish', t); }
    } else if (this.phase === 'finish') {
      // A brisk take-back can pass for a swing: when the hand speeds up again,
      // that is the hit itself.
      this.low = Math.min(this.low, v);
      if (this.fast >= 2 && v > 1.5 * this.low) { this.peak = v; this.go('swing', t); }
      else if (settled || age > MAX_FINISH) this.go('ready', t);
    } else if (this.fast >= 2) {
      this.peak = v;
      this.go('swing', t);
    } else if (this.phase === 'ready') {
      if (this.moving >= 2) this.go('load', t);
    } else if (settled) this.go('ready', t);
  }

  reading(speed, swingAt) {
    return { phase: this.phase, speed, swingAt, peak: this.phase === 'swing' ? this.peak : this.lastPeak, box: this.box };
  }
}

// Numbers for the live panel. strokes: [{ shot, score, onTarget, rated,
// speed }] in the order they were hit; seconds: how long the camera has run.
// value is the match score, or the share of checkpoints on target when any
// stroke has no reference to compare with (never a mix of the two).
export function liveStats(strokes, seconds) {
  const n = strokes.length;
  const match = n > 0 && strokes.every((s) => s.score != null);
  const vals = strokes.map((s) => (match ? s.score : s.rated > 0 ? (100 * s.onTarget) / s.rated : null)).filter((v) => v != null);
  const speeds = strokes.map((s) => s.speed).filter(Number.isFinite);
  return {
    count: n,
    metric: match ? 'match' : 'checkpoints',
    avg: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
    topSpeed: speeds.length ? Math.max(...speeds) : null,
    // Too early to say in the first half minute.
    perMinute: seconds >= 30 ? Math.round((n * 600) / seconds) / 10 : null,
  };
}

// What is drawn over the player, live and on a tracked clip: a ring on the
// court at their feet, a thin figure with the hitting arm picked out, and the
// swing itself as a ribbon that widens with hand speed. After the hit the
// ribbon stays in the air with a mark at contact, so the shape of the swing
// can be looked at while the player gets ready for the next ball.

import { EDGES, torsoLength } from './analysis.js';

export const BALL = '#dff03a', LINE = '#ffffff', SHADE = 'rgba(6, 24, 40, 0.55)';
const LIVE = 0.7; // seconds of hand path shown while the player moves
const BEFORE = 0.75, AFTER = 0.4; // seconds of the swing kept around contact
const HOLD = 5, FADE = 0.6; // seconds a finished swing stays, and fades for

// The court a drawn player stands on, in the evening under floodlights.
// ground: how far down the picture the court line is (its height for none).
export function courtBackdrop(ctx, W, H, ground = H) {
  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(1, ground));
  sky.addColorStop(0, '#121d5c'); sky.addColorStop(0.55, '#1450a6'); sky.addColorStop(1, '#1b8fd0');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  const lamp = ctx.createRadialGradient(W * 0.5, ground * 0.55, 0, W * 0.5, ground * 0.55, Math.max(W, ground) * 0.7);
  lamp.addColorStop(0, 'rgba(134,205,255,0.34)'); lamp.addColorStop(1, 'rgba(134,205,255,0)');
  ctx.fillStyle = lamp; ctx.fillRect(0, 0, W, Math.min(H, ground));
  if (ground >= H) return;
  const grass = ctx.createLinearGradient(0, ground, 0, Math.max(H, ground + 1));
  grass.addColorStop(0, '#2f8661'); grass.addColorStop(1, '#174a39');
  ctx.fillStyle = grass; ctx.fillRect(0, ground, W, H - ground);
  ctx.fillStyle = LINE; ctx.fillRect(0, ground, W, Math.max(1, Math.min(W, H) / 130));
}

// The hand's path, frame by frame. add() takes the tracker's reading.
export class SwingTrace {
  constructor() { this.reset(); }
  reset() { this.pts = []; this.swing = null; this.held = null; this.phase = null; this.lastT = null; }

  // p: [x, y] or null when the hand isn't seen; heard: times of hits heard.
  add(t, p, { phase, speed, swingAt = 4, box }, heard = []) {
    if (this.lastT != null && (t < this.lastT || t - this.lastT > 0.5)) this.reset();
    this.lastT = t;
    if (p) this.pts.push({ x: p[0], y: p[1], t, v: Math.min(1, (speed || 0) / (2.5 * swingAt)) });
    while (this.pts.length && t - this.pts[0].t > 1.6) this.pts.shift();
    if (phase === 'swing') {
      if (this.phase !== 'swing') { this.swing = { peak: 0, at: t, heard: null }; this.held = null; }
      if ((speed || 0) > this.swing.peak) { this.swing.peak = speed; this.swing.at = t; }
    }
    if (this.swing) {
      for (const h of heard) if (Math.abs(h - this.swing.at) < 0.35) this.swing.heard = h;
      const at = this.swing.heard ?? this.swing.at;
      if (phase !== 'swing' && t - at >= AFTER) {
        const pts = this.pts.filter((q) => q.t >= at - BEFORE && q.t <= at + AFTER);
        const span = (k) => Math.max(...pts.map((q) => q[k])) - Math.min(...pts.map((q) => q[k]));
        // A twitch isn't a swing: the hand has to cover some ground.
        const real = pts.length > 3 && Math.hypot(span('x'), span('y')) > 0.3 * (box?.h || 0);
        this.held = real ? { pts, at, heard: this.swing.heard != null } : null;
        this.swing = null;
      }
    }
    if (this.held && t - this.held.at > HOLD) this.held = null;
    if (phase === 'search') { this.swing = null; this.pts = []; }
    this.phase = phase;
  }

  // What to draw at time t: { pts, at, heard, alpha } (at: contact, or null).
  shown(t) {
    if (this.held && !this.swing) return { ...this.held, alpha: Math.min(1, Math.max(0, (HOLD - (t - this.held.at)) / FADE)) };
    const pts = this.pts.filter((q) => t - q.t <= (this.swing ? BEFORE + AFTER : LIVE));
    return { pts, at: this.swing ? this.swing.heard : null, heard: this.swing?.heard != null, alpha: 1 };
  }
}

// A smooth curve through the points (a fast hand moves far between frames).
export function smoothPath(pts, steps = 5) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[i + 1], d = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < steps; k++) {
      const f = k / steps, f2 = f * f, f3 = f2 * f;
      const cr = (q) => 0.5 * (2 * b[q] + (c[q] - a[q]) * f + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * f2 + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * f3);
      out.push({ x: cr('x'), y: cr('y'), t: b.t + (c.t - b.t) * f, v: b.v + (c.v - b.v) * f });
    }
  }
  if (pts.length) out.push(pts[pts.length - 1]);
  return out;
}

// u: the drawing unit, about 1/200 of the picture's long side.
const SPEED = [[34, 211, 238], [110, 231, 150], [223, 240, 58]];
export function speedColor(v) {
  const x = Math.max(0, Math.min(1, v)) * 2, i = Math.min(1, Math.floor(x)), f = x - i;
  return `rgb(${SPEED[i].map((a, k) => Math.round(a + (SPEED[i + 1][k] - a) * f)).join(',')})`;
}

export function drawRibbon(ctx, trace, u) {
  const path = smoothPath(trace.pts), n = path.length;
  if (n < 3 || trace.alpha <= 0) return;
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const half = u * (0.3 + 3.2 * path[i].v) * Math.min(1, i / (0.25 * n)); // the tail thins out
    const nx = (-(b.y - a.y) / len) * half, ny = ((b.x - a.x) / len) * half;
    left.push([path[i].x + nx, path[i].y + ny]); right.push([path[i].x - nx, path[i].y - ny]);
  }
  ctx.save();
  ctx.globalAlpha = trace.alpha;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  left.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
  right.reverse().forEach((p) => ctx.lineTo(...p));
  ctx.closePath();
  ctx.strokeStyle = SHADE; ctx.lineWidth = u * 1.2; ctx.stroke();
  // Aqua while the hand is slow, ball yellow at its fastest. Each piece
  // overlaps the next a little, so no gaps show between them.
  right.reverse();
  for (let i = 0; i < n - 1; i++) {
    const j = Math.min(n - 1, i + 2);
    ctx.beginPath();
    ctx.moveTo(...left[i]); ctx.lineTo(...left[i + 1]); ctx.lineTo(...left[j]);
    ctx.lineTo(...right[j]); ctx.lineTo(...right[i + 1]); ctx.lineTo(...right[i]);
    ctx.closePath();
    ctx.fillStyle = speedColor(path[i].v); ctx.fill();
  }
  if (trace.at != null) {
    const c = path.reduce((m, p) => (Math.abs(p.t - trace.at) < Math.abs(m.t - trace.at) ? p : m));
    ctx.beginPath(); ctx.arc(c.x, c.y, u * 4.4, 0, 2 * Math.PI);
    ctx.fillStyle = LINE; ctx.fill();
    ctx.lineWidth = u * 1.6; ctx.strokeStyle = '#0d2f4d'; ctx.stroke();
  }
  ctx.restore();
}

export function drawFigure(ctx, kps, hand, u) {
  const arm = hand === 'L' ? [5, 7, 9] : [6, 8, 10];
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  const seen = EDGES.filter(([a, b]) => kps[a][2] >= 0.25 && kps[b][2] >= 0.25);
  const line = (edges, style, width) => {
    ctx.strokeStyle = style; ctx.lineWidth = width;
    ctx.beginPath();
    for (const [a, b] of edges) { ctx.moveTo(kps[a][0], kps[a][1]); ctx.lineTo(kps[b][0], kps[b][1]); }
    ctx.stroke();
  };
  const own = ([a, b]) => arm.includes(a) && arm.includes(b);
  line(seen, SHADE, u * 2);
  line(seen.filter((e) => !own(e)), 'rgba(255,255,255,0.85)', u * 0.8);
  line(seen.filter(own), BALL, u * 1.5);
  ctx.restore();
}

// Ring on the court around the feet: thin while the player waits, open on the
// near side as they prepare, solid ball-yellow through the swing.
export function drawRing(ctx, kps, phase, u) {
  const feet = [kps[15], kps[16]].filter((p) => p[2] >= 0.2);
  if (!feet.length) return;
  const torso = torsoLength([kps]);
  const x = feet.reduce((s, p) => s + p[0], 0) / feet.length;
  const y = Math.max(...feet.map((p) => p[1])) + 0.08 * torso;
  const rx = Math.max(0.75 * torso, feet.length > 1 ? 0.75 * Math.abs(feet[0][0] - feet[1][0]) : 0), ry = rx * 0.26;
  const hot = phase === 'swing' || phase === 'finish';
  ctx.save();
  ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
  ctx.fillStyle = hot ? 'rgba(223,240,58,0.32)' : 'rgba(255,255,255,0.14)'; ctx.fill();
  ctx.strokeStyle = SHADE; ctx.lineWidth = u * (hot ? 2.8 : 2); ctx.stroke();
  ctx.strokeStyle = hot ? BALL : LINE; ctx.lineWidth = u * (hot ? 1.8 : phase === 'load' ? 1.4 : 0.8); ctx.stroke();
  ctx.restore();
}

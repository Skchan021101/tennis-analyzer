// The key moments of a stroke as pictures: the student's body, with the pros'
// position behind it as a pale shadow drawn on the same body (compare.js), and
// the parts that are clearly off picked out.

import { C, CANON_EDGES, poseAt } from './analysis.js';
import { momentIndex, poseOnBody, PARTS } from './compare.js';

export const PICTURE = { court: '#17548c', ground: '#2f6b52', line: '#ffffff', student: '#dff03a', off: '#ff8552', shade: 'rgba(6,30,52,0.55)' };

const OFF_EDGE = Object.fromEntries(PARTS.filter((p) => p.a).map((p) => [`${p.a}-${p.b}`, p.id]));
const partOf = ([a, b], names) => OFF_EDGE[`${names[a]}-${names[b]}`] || OFF_EDGE[`${names[b]}-${names[a]}`] || null;
const NAMES = Object.fromEntries(Object.entries(C).map(([n, i]) => [i, n]));

// Heights the picture must show, in torso lengths from the hips, over every
// moment, so the player is the same size in each.
export function reach(an, shapes) {
  let top = 1.7, bottom = -1.5, wide = 1.1;
  for (const [id, shape] of Object.entries(shapes)) {
    const at = momentIndex(an, id);
    for (const p of [poseAt(an, at), shape && poseOnBody(an, at, shape)]) if (p) for (const q of p) {
      top = Math.max(top, q[1]); bottom = Math.min(bottom, q[1]); wide = Math.max(wide, Math.abs(q[0]));
    }
  }
  return { top: Math.min(top, 3.2) + 0.25, bottom: Math.max(bottom, -2.4) - 0.3, wide: Math.min(wide, 2.4) + 0.15 };
}

// shape: the pros' limb directions at this moment (or null); off: the ids of
// the parts to pick out.
export function drawMoment(canvas, an, id, shape, off, box) {
  const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
  const k = Math.min(H / (box.top - box.bottom), W / (2 * box.wide));
  const at = momentIndex(an, id), dir = an.dir || 1;
  const pose = poseAt(an, at);
  const feet = Math.min(pose[C.hitAnk][1], pose[C.offAnk][1]) - 0.08;
  const y0 = H - (0 - box.bottom) * k; // hips
  const tf = (p) => [W / 2 + dir * p[0] * k, y0 - p[1] * k];
  const u = H / 200;
  ctx.fillStyle = PICTURE.court; ctx.fillRect(0, 0, W, H);
  const ground = tf([0, feet])[1];
  ctx.fillStyle = PICTURE.ground; ctx.fillRect(0, ground, W, H - ground);
  ctx.fillStyle = PICTURE.line; ctx.fillRect(0, ground, W, Math.max(1, u * 1.6));
  ctx.lineCap = ctx.lineJoin = 'round';
  const body = (p, color, width, only) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    for (const e of CANON_EDGES) {
      if (only && !only(e)) continue;
      ctx.moveTo(...tf(p[e[0]])); ctx.lineTo(...tf(p[e[1]]));
    }
    ctx.stroke();
  };
  const head = (p, color, width, fill) => {
    const [x, y] = tf(p[C.head]);
    ctx.beginPath(); ctx.arc(x, y, 0.19 * k, 0, 2 * Math.PI);
    if (fill) { ctx.fillStyle = color; ctx.fill(); } else { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); }
  };
  if (shape) {
    // On its own layer, so the overlapping limbs make one even shadow.
    const layer = Object.assign(document.createElement('canvas'), { width: W, height: H }), lx = layer.getContext('2d');
    lx.lineCap = lx.lineJoin = 'round'; lx.strokeStyle = lx.fillStyle = '#fff'; lx.lineWidth = 0.2 * k;
    const p = poseOnBody(an, at, shape);
    lx.beginPath(); for (const [a, b] of CANON_EDGES) { lx.moveTo(...tf(p[a])); lx.lineTo(...tf(p[b])); } lx.stroke();
    lx.beginPath(); lx.arc(...tf(p[C.head]), 0.2 * k, 0, 2 * Math.PI); lx.fill();
    ctx.globalAlpha = 0.4; ctx.drawImage(layer, 0, 0); ctx.globalAlpha = 1;
  }
  const bad = (e) => (off.has('trunk') && isTrunk(e)) || off.has(partOf(e, NAMES));
  body(pose, PICTURE.shade, 6.4 * u); head(pose, PICTURE.shade, 6 * u);
  body(pose, PICTURE.student, 3.2 * u, (e) => !bad(e)); head(pose, PICTURE.student, 3 * u);
  body(pose, PICTURE.shade, 9 * u, bad); body(pose, PICTURE.off, 5.6 * u, bad);
}
const TRUNK = new Set([C.hitSho, C.offSho, C.hitHip, C.offHip]);
const isTrunk = ([a, b]) => TRUNK.has(a) && TRUNK.has(b) && (a === C.hitSho || a === C.offSho) !== (b === C.hitSho || b === C.offSho);

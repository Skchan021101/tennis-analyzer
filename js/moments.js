// The key moments of a stroke as pictures: the student's body, with the pros'
// position behind it as a pale shadow drawn on the same body (compare.js), and
// the parts that are clearly off picked out.

import { C, CANON, CANON_EDGES, canonIndices, poseAt } from './analysis.js';
import { momentIndex, poseOnBody, PARTS } from './compare.js';
import { courtBackdrop } from './swingdraw.js';

export const PICTURE = { student: '#dff03a', off: '#ff8552', shade: 'rgba(6,30,52,0.55)' };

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
  courtBackdrop(ctx, W, H, tf([0, feet])[1]);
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

// The same moment as a real picture: the player's own video frame, cut out
// around them at the size of the drawings, so two players compare. The parts
// that are clearly off are picked out on the student. A player saved without
// video is drawn instead.
// side: { analysis, frames (pixels), width, images?, flip? }; box: from reach().
export function drawMomentPhoto(canvas, side, id, { off = new Set(), box, color = PICTURE.student } = {}) {
  const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height, an = side.analysis;
  const i = Math.max(0, Math.min(side.frames.length - 1, Math.round(momentIndex(an, id))));
  const f = side.frames[i], hip = [(f[11][0] + f[12][0]) / 2, (f[11][1] + f[12][1]) / 2];
  // A little more room than a drawing gets: the racquet belongs in the picture.
  const top = box.top + 0.35, bottom = box.bottom - 0.1;
  const img = side.images?.[i];
  let k = Math.min(H / (top - bottom), W / (2 * Math.max(2.2, box.wide + 0.3)));
  // Close enough that the video fills the picture, without cutting the player.
  if (img) {
    const above = (hip[1] / an.torso) - bottom; // from the top of the video to the bottom of the picture
    k = Math.min(Math.max(k, H / Math.max(0.1, above)), H / (top - bottom), W / (2 * box.wide));
  }
  const y0 = H + bottom * k;
  const px = k / an.torso, m = side.flip ? -1 : 1;
  const tf = (p) => [W / 2 + m * (p[0] - hip[0]) * px, y0 + (p[1] - hip[1]) * px];
  const feet = Math.max(...side.frames.map((q) => Math.max(q[15][1], q[16][1])));
  courtBackdrop(ctx, W, H, img ? H : tf([0, feet])[1]);
  let shown = false;
  if (img) {
    ctx.save();
    ctx.translate(W / 2, y0); ctx.scale(m * px, px); ctx.translate(-hip[0], -hip[1]);
    const h = (img.height * side.width) / img.width;
    try { ctx.drawImage(img, 0, 0, side.width, h); shown = true; } catch { /* frame no longer available: draw the player */ }
    ctx.restore();
  }
  const ix = canonIndices(an.hand), at = (j) => (j === C.head ? f[0] : f[ix[CANON[j]]]);
  const u = H / 200;
  ctx.lineCap = ctx.lineJoin = 'round';
  const lines = (edges, width, style) => {
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.beginPath();
    for (const [a, b] of edges) { ctx.moveTo(...tf(at(a))); ctx.lineTo(...tf(at(b))); }
    ctx.stroke();
  };
  if (!shown) {
    lines(CANON_EDGES, 6.4 * u, PICTURE.shade); lines(CANON_EDGES, 3.2 * u, color);
    const [x, y] = tf(f[0]);
    ctx.beginPath(); ctx.arc(x, y, 0.19 * k, 0, 2 * Math.PI); ctx.lineWidth = 3 * u; ctx.stroke();
  }
  const bad = CANON_EDGES.filter((e) => (off.has('trunk') && isTrunk(e)) || off.has(partOf(e, NAMES)));
  if (bad.length) { lines(bad, 7 * u, PICTURE.shade); lines(bad, 4 * u, PICTURE.off); }
}

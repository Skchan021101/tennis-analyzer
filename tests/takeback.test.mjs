import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as A from '../js/analysis.js';

// A right-handed forehand filmed from behind with a full unit turn: the
// shoulders turn past side-on, so the racquet goes back on the left of the
// picture, swings across to contact on the right, and finishes over the left
// shoulder. Synthetic, so no student's movement data is stored here.
const FPS = 30, CONTACT = 30, N = 44, TORSO = 100;
function fullTurnForehand() {
  const hip = [300, 500];
  const lerp = (a, b, f) => a + (b - a) * f;
  // Hitting-hand x relative to the hips, in torso lengths, by frame.
  const path = [[0, 0.3], [10, 0.1], [18, -1.4], [22, -1.45], [26, -0.3], [CONTACT, 0.9], [34, 0.5], [38, -0.6], [N - 1, -0.9]];
  const handX = (i) => {
    for (let k = 0; k < path.length - 1; k++) {
      const [a, xa] = path[k], [b, xb] = path[k + 1];
      if (i <= b) return lerp(xa, xb, (i - a) / (b - a));
    }
    return path[path.length - 1][1];
  };
  // Shoulders turn past side-on during the take-back (their order flips).
  const turn = (i) => (i < 12 ? 1 : i < 26 ? -0.5 : 1);
  return Array.from({ length: N }, (_, i) => {
    const f = new Array(17);
    const sx = 40 * turn(i);
    f[0] = [hip[0], hip[1] - 1.45 * TORSO, 0.9];
    for (let k = 1; k <= 4; k++) f[k] = [f[0][0], f[0][1], 0];
    f[5] = [hip[0] - sx, hip[1] - TORSO, 0.9]; // left shoulder
    f[6] = [hip[0] + sx, hip[1] - TORSO, 0.9]; // right shoulder
    f[11] = [hip[0] - 30, hip[1], 0.9];
    f[12] = [hip[0] + 30, hip[1], 0.9];
    f[13] = [hip[0] - 35, hip[1] + 0.9 * TORSO, 0.9];
    f[14] = [hip[0] + 35, hip[1] + 0.9 * TORSO, 0.9];
    f[15] = [hip[0] - 40, hip[1] + 1.8 * TORSO, 0.9];
    f[16] = [hip[0] + 40, hip[1] + 1.8 * TORSO, 0.9];
    const wx = hip[0] + handX(i) * TORSO, wy = hip[1] - 0.6 * TORSO;
    f[10] = [wx, wy, 0.9]; // right (hitting) wrist
    f[8] = [(f[6][0] + wx) / 2, (f[6][1] + wy) / 2 + 10, 0.9];
    f[9] = [hip[0] - 0.4 * TORSO * turn(i), hip[1] - 0.5 * TORSO, 0.9]; // left wrist
    f[7] = [(f[5][0] + f[9][0]) / 2, (f[5][1] + f[9][1]) / 2, 0.9];
    return f;
  });
}

test('from behind, a full unit turn still puts the end of the take-back at the hand furthest from contact', () => {
  const frames = fullTurnForehand();
  for (const d of [-1, 0, 1]) {
    const an = A.analyzeStroke({ frames, fps: FPS, contact: CONTACT + d }, { shot: 'forehand', hand: 'R', view: 'behind' });
    assert.ok(an.events.prep >= 17 && an.events.prep <= 23, `contact ${CONTACT + d}: take-back at ${an.events.prep}`);
    assert.ok(an.metrics.swingTime >= 0.2 && an.metrics.swingTime <= 0.5, `swing time ${an.metrics.swingTime}`);
  }
});

test('side-on, the take-back is still the hand furthest back along the swing', () => {
  const frames = fullTurnForehand();
  const behind = A.analyzeStroke({ frames, fps: FPS, contact: CONTACT }, { shot: 'forehand', hand: 'R', view: 'behind' });
  const side = A.analyzeStroke({ frames, fps: FPS, contact: CONTACT }, { shot: 'forehand', hand: 'R', view: 'side' });
  let best = Infinity, expect = 0;
  for (let i = 0; i < side.events.contact; i++) if (side.canon[i][A.C.hitWri][0] < best) { best = side.canon[i][A.C.hitWri][0]; expect = i; }
  assert.equal(side.events.prep, expect);
  assert.notEqual(behind.events.prep, CONTACT - 1);
});

test('starter strokes from behind and in front keep their take-back', () => {
  // The fallback only applies when the hand clearly travels across the
  // picture; none of the starter strokes needs it.
  const refs = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url))).refs
    .filter((r) => r.view !== 'side' && !['serve', 'overhead'].includes(r.shot));
  assert.ok(refs.length > 30);
  for (const r of refs) {
    const an = A.analyzeStroke({ frames: r.frames, fps: r.fps, contact: r.contact }, r);
    let best = Infinity, expect = 0;
    for (let i = 0; i < an.events.contact; i++) if (an.canon[i][A.C.hitWri][0] < best) { best = an.canon[i][A.C.hitWri][0]; expect = i; }
    // A take-back read right next to the hit is moved to the shortest forward
    // swing there is, so the picture never shows contact twice.
    assert.equal(an.events.prep, Math.min(expect, an.events.contact - Math.round(0.25 * r.fps)), r.id);
    assert.equal(!!an.prepUnclear, an.events.contact - expect <= Math.round(A.MIN_FORWARD_SWING * r.fps), r.id);
  }
});

test('from behind or in front, an unclear take-back leaves forward swing time out instead of reporting an impossible one', () => {
  const refs = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url))).refs
    .filter((r) => r.view !== 'side' && !['serve', 'overhead'].includes(r.shot));
  let hidden = 0;
  for (const r of refs) {
    const an = A.analyzeStroke({ frames: r.frames, fps: r.fps, contact: r.contact }, r);
    if (an.prepUnclear) { assert.equal(an.metrics.swingTime, null, r.id); hidden++; }
    else assert.ok(an.metrics.swingTime > A.MIN_FORWARD_SWING, r.id);
  }
  assert.ok(hidden > 0);
  // Side-on keeps reporting it.
  const side = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url))).refs.filter((r) => r.view === 'side' && r.shot === 'forehand');
  for (const r of side) assert.notEqual(A.analyzeStroke({ frames: r.frames, fps: r.fps, contact: r.contact }, r).metrics.swingTime, null, r.id);
  // The full unit turn has a clear take-back, so it keeps its swing time.
  assert.ok(A.analyzeStroke({ frames: fullTurnForehand(), fps: FPS, contact: CONTACT }, { shot: 'forehand', hand: 'R', view: 'behind' }).metrics.swingTime > 0.2);
});

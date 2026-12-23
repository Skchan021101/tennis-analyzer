import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as A from '../js/analysis.js';
import { compareShape } from '../js/compare.js';

// Swing direction (which way the canonical pose is mirrored) for strokes
// filmed from behind and in front, where the hand moves mostly towards or
// away from the camera at contact.
const starter = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url)));
const refsFrom = (view) => starter.refs.filter((r) => r.view === view);
const analyze = (r, { frames = r.frames, contact = r.contact, view = r.view } = {}) => (
  A.analyzeStroke({ frames, fps: r.fps, contact }, { shot: r.shot, hand: r.hand, view }));
const shifts = (r, k = 3) => [...Array(2 * k + 1).keys()].map((i) => r.contact + i - k)
  .filter((c) => c >= 1 && c <= r.frames.length - 2);

test('a behind or front stroke keeps its swing direction when contact moves by a few frames', () => {
  for (const view of ['behind', 'front']) {
    const refs = refsFrom(view);
    assert.ok(refs.length >= 20, `${view} references in the starter library`);
    for (const r of refs) {
      const dirs = new Set(shifts(r).map((c) => analyze(r, { contact: c }).dir));
      assert.equal(dirs.size, 1, `${r.id}: direction changes with contact`);
    }
  }
});

test('the direction stays put with tracking noise as well as timing shifts', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (const r of refsFrom('behind')) {
    const base = analyze(r).dir;
    const torso = A.torsoLength(r.frames);
    for (let k = 0; k < 5; k++) {
      // Up to 5% of a torso length of jitter on every point, and contact up to 3 frames off.
      const frames = r.frames.map((f) => f.map((p) => [p[0] + rnd() * 0.1 * torso, p[1] + rnd() * 0.1 * torso, p[2]]));
      const contact = Math.min(r.frames.length - 2, Math.max(1, r.contact + Math.round(rnd() * 6)));
      assert.equal(analyze(r, { frames, contact }).dir, base, r.id);
    }
  }
});

test('strokes of one shot from one source and angle all swing the same way', () => {
  const groups = new Map();
  for (const r of [...refsFrom('behind'), ...refsFrom('front')]) {
    const key = `${r.id.split('_')[1]} ${r.view} ${r.shot}`; // e.g. "mvst behind forehand"
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(analyze(r).dir);
  }
  for (const [key, dirs] of groups) assert.equal(dirs.size, 1, key);
});

test('behind-view comparisons against slightly shifted copies of the same stroke are not mirrored', () => {
  for (const view of ['behind', 'front']) {
    for (const r of refsFrom(view).filter((x) => x.contact >= 8 && x.frames.length - x.contact >= 8)) {
      const ref = analyze(r);
      for (const off of [0, 1, 2, 3]) {
        for (const d of [-2, -1, 0, 1, 2]) {
          // The same stroke cut a few frames later, with contact a frame or two off.
          const stu = analyze(r, { frames: r.frames.slice(off), contact: r.contact - off + d });
          const tag = `${r.id} cut +${off}, contact ${d >= 0 ? '+' : ''}${d}`;
          assert.equal(stu.dir, ref.dir, `${tag}: mirrored`);
          assert.ok(Math.abs(stu.events.prep + off - ref.events.prep) <= 3, `${tag}: preparation moved`);
          const { score } = compareShape(stu, { ref });
          // Far better than the same stroke the wrong way round.
          const wrong = compareShape({ ...stu, canon: stu.canon.map((f) => f.map((p) => [-p[0], p[1]])) }, { ref }).score;
          assert.ok(score >= 60 && score - wrong >= 20, `${tag}: score ${score}, mirrored ${wrong}`);
        }
      }
    }
  }
});

test('side-on strokes keep the direction of the hand just around contact', () => {
  for (const r of refsFrom('side')) {
    const wri = r.hand === 'L' ? 9 : 10;
    for (const c of shifts(r)) {
      const n = r.frames.length;
      const dx = r.frames[Math.min(n - 1, c + 2)][wri][0] - r.frames[Math.max(0, c - 2)][wri][0];
      const an = analyze(r, { contact: c });
      if (an.handSwapped) continue;
      assert.equal(an.dir, dx < 0 ? -1 : 1, `${r.id} contact ${c}`);
    }
  }
});

test('with little sideways travel, the hip line and the shot decide', () => {
  const r = refsFrom('behind').find((x) => x.id.startsWith('ref_mvst') && x.shot === 'forehand');
  const torso = A.torsoLength(r.frames);
  // Pin the hand next to the hips so its travel says nothing.
  const still = r.frames.map((f, i) => f.map((p, k) => (k === 10
    ? [(f[11][0] + f[12][0]) / 2 + 0.6 * torso + ((i % 3) - 1) * 0.02 * torso, p[1], p[2]] : p)));
  const fh = A.swingAcross(still, { hand: 'R', shot: 'forehand', contact: r.contact, fps: r.fps });
  assert.ok(Math.abs(fh.travel) < 0.1);
  assert.equal(fh.dir, analyze(r).dir, 'forehand: from the hitting side across');
  const bh = A.swingAcross(still, { hand: 'R', shot: 'backhand1', contact: r.contact, fps: r.fps });
  assert.equal(bh.dir, -fh.dir, 'backhands swing the other way');
  // Mirrored footage mirrors the hip line, so the direction follows.
  const W = r.width;
  const mirrored = still.map((f) => f.map((p) => [W - p[0], p[1], p[2]]));
  // (Left and right keep their labels: the player's right hip is still the right hip.)
  assert.equal(A.swingAcross(mirrored, { hand: 'R', shot: 'forehand', contact: r.contact, fps: r.fps }).dir, -fh.dir);
});

test('the shot recogniser sees the same features whatever the camera angle is called', () => {
  // strokeFeatures keeps the side-on direction so js/shotmodel.js needs no retraining.
  const r = refsFrom('behind')[0];
  const f = A.strokeFeatures({ frames: r.frames, fps: r.fps, contact: r.contact }, r.hand);
  const wri = 10, c = r.contact, n = r.frames.length;
  const dx = r.frames[Math.min(n - 1, c + 2)][wri][0] - r.frames[Math.max(0, c - 2)][wri][0];
  const torso = A.torsoLength(r.frames);
  const p = r.frames[c];
  const hipX = (p[11][0] + p[12][0]) / 2;
  // Sixth feature at contact (FEATURE_TIMES index 5): hand ahead of the hips, signed by the ±2-frame direction.
  assert.ok(Math.abs(f[5 * 6 + 5] - ((p[wri][0] - hipX) * (dx < 0 ? -1 : 1)) / torso) < 1e-9);
});

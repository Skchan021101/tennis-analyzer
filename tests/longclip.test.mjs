import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../js/analysis.js';
import { makeDemoSamples } from '../js/demo.js';

// A long practice session: the demo forehand played at given times, slowed
// down by `slow` (a softer swing), with the player standing ready in between.
function session(strokes, length) {
  const one = makeDemoSamples('pro');
  const ready = one[0].kps, finish = one[one.length - 1].kps;
  const out = [];
  // Hold the finish for 0.3 s, then move back to ready over a second.
  const after = (dt, from) => {
    const f = Math.min(1, Math.max(0, (dt - 0.3) / 1));
    return from.map((p, j) => [p[0] + (ready[j][0] - p[0]) * f, p[1] + (ready[j][1] - p[1]) * f, p[2]]);
  };
  let t = 0, pose = ready, ended = 0;
  for (const { at, slow } of strokes) {
    for (; t < at; t += 1 / 30) out.push({ t, kps: after(t - ended, pose) });
    for (const s of one) out.push({ t: at + s.t * slow, kps: s.kps });
    ended = at + one[one.length - 1].t * slow;
    t = ended + 1 / 30;
    pose = finish;
  }
  for (; t <= length; t += 1 / 30) out.push({ t, kps: after(t - ended, pose) });
  return out;
}

const contactsAt = (seq, found) => found.map((c) => +(c / seq.fps + seq.t0).toFixed(1));

test('sliding max matches a brute-force max', () => {
  const v = Array.from({ length: 300 }, (_, i) => Math.abs(Math.sin(i * 0.37) * 10 + Math.cos(i * 1.3) * 3));
  for (const half of [0, 1, 7, 50, 400]) {
    const fast = A.slidingMax(v, half);
    v.forEach((_, i) => assert.equal(fast[i], Math.max(...v.slice(Math.max(0, i - half), i + half + 1))));
  }
});

test('a soft swing far from a hard one is still found in a long clip', () => {
  const samples = session([{ at: 1, slow: 1 }, { at: 30, slow: 3 }], 40);
  const seq = A.buildSequence(samples, { fps: 30 });
  const found = A.detectStrokes(seq, { hand: 'R', shot: 'auto' });
  assert.equal(found.length, 2, `found at ${contactsAt(seq, found)}`);
});

test('long clips clean up quickly even with many unseen frames', () => {
  // 10 minutes at 30 fps, with the hand unseen in most frames.
  const base = makeDemoSamples('pro')[0].kps;
  const samples = Array.from({ length: 18000 }, (_, i) => ({
    t: i / 30, kps: base.map((p, j) => (j === 10 && i % 50 ? [p[0], p[1], 0.05] : p)),
  }));
  const t = performance.now();
  A.buildSequence(samples, { fps: 30 });
  assert.ok(performance.now() - t < 3000, `took ${Math.round(performance.now() - t)} ms`);
});

test('strokes found chunk by chunk match the whole clip and never change', () => {
  const plan = [];
  for (let i = 0; i < 40; i++) plan.push({ at: 2 + i * 7 + (i % 3), slow: [1, 1.5, 2.5, 1, 2][i % 5] });
  const samples = session(plan, 290);
  const opts = { hand: 'R', shot: 'auto' };
  const whole = A.detectStrokes(A.buildSequence(samples, { fps: 30 }), opts);
  assert.equal(whole.length, plan.length, "every swing is found");
  let known = [];
  for (let end = 60 * 30; end < samples.length; end += 60 * 30) {
    const next = A.progressiveStrokes(A.buildSequence(samples.slice(0, end), { fps: 30 }), opts, known);
    assert.deepEqual(next.slice(0, known.length), known, 'earlier strokes stay put');
    assert.ok(next.length > known.length, 'each minute adds strokes');
    known = next;
  }
  const final = A.progressiveStrokes(A.buildSequence(samples, { fps: 30 }), opts, known, { final: true });
  assert.deepEqual(final, whole);
});

test('progressive detection falls back to relaxed detection only at the end', () => {
  const samples = session([{ at: 1, slow: 1 }], 5);
  const seq = A.buildSequence(samples, { fps: 30 });
  assert.deepEqual(A.progressiveStrokes(seq, { hand: 'R', shot: 'auto' }), [], 'too close to the end to settle');
  assert.equal(A.progressiveStrokes(seq, { hand: 'R', shot: 'auto' }, [], { final: true }).length, 1);
});

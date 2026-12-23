import test from 'node:test';
import assert from 'node:assert/strict';
import { SwingTracker, playerBox, liveStats } from '../js/tracker.js';
import { makeDemoSamples } from '../js/demo.js';
import { buildSequence, speedSeries, torsoLength } from '../js/analysis.js';

// Stand ready, hit the example forehand, then hold the finish.
function rally(fps = 30, edit = (k) => k) {
  const s = makeDemoSamples('pro', fps);
  const out = [];
  let t = 0;
  const add = (kps) => { out.push({ t, kps: edit(kps.map((p) => [...p]), t) }); t += 1 / fps; };
  for (let i = 0; i < fps; i++) add(s[0].kps);
  for (const x of s) add(x.kps);
  for (let i = 0; i < fps * 1.5; i++) add(s[s.length - 1].kps);
  return out;
}
function run(samples, cfg = {}) {
  const tr = new SwingTracker();
  const reads = samples.map((s) => ({ t: s.t, ...tr.update(s.t, s.kps, cfg, 640, 480) }));
  const phases = reads.map((r) => r.phase).filter((p, i, a) => p !== a[i - 1]);
  return { reads, phases };
}

for (const fps of [15, 30, 60]) {
  test(`a forehand runs from ready through the swing and back to ready at ${fps} fps`, () => {
    const { phases } = run(rally(fps));
    assert.deepEqual(phases.slice(0, 2), ['ready', 'load']);
    assert.deepEqual(phases.slice(-3), ['swing', 'finish', 'ready']);
  });
}

test('the live peak agrees with the measured hand speed', () => {
  const samples = rally(30);
  const seq = buildSequence(samples.map((s) => ({ t: s.t, kps: s.kps.map((p) => [...p]) })), { fps: 30, width: 640, height: 480 });
  const real = Math.max(...speedSeries(seq.frames, 10, 30, torsoLength(seq.frames)));
  const live = run(samples).reads.at(-1).peak;
  // The live reading is raw; the measured one is smoothed first, so it reads lower.
  assert.ok(Math.abs(live - real) / real < 0.2, `${live} vs ${real}`);
});

test('running across the frame is not a swing', () => {
  const still = makeDemoSamples('pro', 30)[0].kps;
  const s = Array.from({ length: 60 }, (_, i) => ({ t: i / 30, kps: still.map((p) => [p[0] + i * 12, p[1], p[2]]) }));
  assert.deepEqual(run(s).phases, ['ready']);
});

test('a hand jumping for one frame is not a swing', () => {
  const still = makeDemoSamples('pro', 15)[0].kps;
  const s = Array.from({ length: 45 }, (_, i) => ({ t: i / 15, kps: still.map((p, j) => (j === 10 && i === 20 ? [p[0] + 5, p[1] - 20, p[2]] : p)) }));
  assert.ok(!run(s).phases.includes('swing'));
});

test('the left hand is followed for a left-hander', () => {
  const swap = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15];
  const s = rally(30, (k) => swap.map((j) => k[j]));
  assert.ok(run(s, { hand: 'L' }).phases.includes('swing'));
});

test('losing the player drops the lock and picks up again', () => {
  const s = rally(30, (k, t) => (t > 0.3 && t < 0.6 ? k.map((p) => [p[0], p[1], 0.05]) : k));
  const { reads, phases } = run(s);
  assert.deepEqual(phases.slice(0, 3), ['ready', 'search', 'ready']);
  const lost = reads.find((r) => r.phase === 'search');
  assert.equal(lost.box, null);
  assert.equal(lost.speed, null);
});

test('the player box surrounds the body and stays in the frame', () => {
  const kps = makeDemoSamples('pro', 30)[0].kps;
  const b = playerBox(kps, 640, 430);
  for (const p of kps) assert.ok(p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h);
  assert.ok(b.y + b.h <= 430);
  assert.equal(playerBox(kps.map((p) => [p[0], p[1], 0]), 640, 480), null);
});

test('live stats never mix match scores with checkpoints', () => {
  const a = { shot: 'forehand', score: 80, onTarget: 1, rated: 4, speed: 8 };
  const b = { shot: 'serve', score: null, onTarget: 3, rated: 4, speed: 12 };
  assert.deepEqual(liveStats([a, a], 60), { count: 2, metric: 'match', avg: 80, topSpeed: 8, perMinute: 2 });
  assert.deepEqual(liveStats([a, b], 10), { count: 2, metric: 'checkpoints', avg: 50, topSpeed: 12, perMinute: null });
  assert.deepEqual(liveStats([], 0), { count: 0, metric: 'checkpoints', avg: null, topSpeed: null, perMinute: null });
});

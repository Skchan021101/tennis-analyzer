import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSound, matchHits, HitListener, ENV_RATE } from '../js/sound.js';

// Made-up sound: steady background noise with cracks, voices and bumps added.
const SR = 16000;
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 31 - 1; }; }
function bed(seconds, level = 0.01) { const r = rng(7); return Float32Array.from({ length: seconds * SR }, () => r() * level); }
function crack(x, t, level = 0.5, tau = 0.012) {
  const r = rng(Math.round(t * 1000));
  for (let i = 0; i < 0.1 * SR; i++) x[Math.round(t * SR) + i] += level * r() * Math.exp(-i / (tau * SR));
}
const near = (hits, ts) => { assert.equal(hits.length, ts.length, JSON.stringify(hits)); ts.forEach((t, i) => assert.ok(Math.abs(hits[i].t - t) < 0.015, `${hits[i].t} vs ${t}`)); };

test('finds each crack and when it happened', () => {
  const x = bed(8), ts = [1.2, 2.35, 3.6, 5.1, 7.9];
  ts.forEach((t) => crack(x, t));
  near(analyzeSound(x, SR).hits, ts);
});
test('finds quiet hits over quiet background and ignores them in loud noise', () => {
  const x = bed(4, 0.002); crack(x, 2, 0.05);
  near(analyzeSound(x, SR).hits, [2]);
  const y = bed(4, 0.2); crack(y, 2, 0.05);
  near(analyzeSound(y, SR).hits, []);
});
test('background noise alone, a voice and a footstep are not hits', () => {
  assert.equal(analyzeSound(bed(10), SR).hits.length, 0);
  const x = bed(6);
  for (let i = 0; i < 0.6 * SR; i++) { // "yes!": harmonics that swell and go on
    const e = Math.min(1, i / (0.05 * SR)) * 0.3;
    for (const f of [180, 360, 720, 1440, 2160]) x[1.5 * SR + i] += (e / 5) * Math.sin((2 * Math.PI * f * i) / SR);
  }
  for (let i = 0; i < 0.1 * SR; i++) x[4 * SR + i] += 0.4 * Math.sin((2 * Math.PI * 90 * i) / SR) * Math.min(1, i / 160) * Math.exp(-i / (0.03 * SR));
  assert.deepEqual(analyzeSound(x, SR).hits, []);
});
test('small live chunks give the same hits as the whole track', () => {
  const x = bed(6); [1, 2.5, 4.2].forEach((t) => crack(x, t));
  const l = new HitListener(SR), live = [];
  for (let i = 0; i < x.length; i += 533) live.push(...l.push(x.subarray(i, i + 533)));
  assert.deepEqual(live, analyzeSound(x, SR).hits);
});
test('the waveform has a fixed number of points per second', () => {
  assert.ok(Math.abs(analyzeSound(bed(5), SR).env.length - 5 * ENV_RATE) <= 15);
});
test('a hit belongs to one stroke, the closest', () => {
  const a = { t: 1.05 }, b = { t: 3 }, c = { t: 9 };
  assert.deepEqual(matchHits([1, 1.2, 3.3, 9], [a, b, c]), [a, null, null, c]);
});

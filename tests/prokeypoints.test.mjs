import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as A from '../js/analysis.js';
import { compareShape } from '../js/compare.js';
import { parseKeypointCsv, playerFromPath, refFromKeypointCsv, averageClips, refsFromKeypointFiles } from '../js/prokeypoints.js';

// Build a CSV in the antoinekeller/tennis_shot_recognition layout from a
// starter reference, so no pro data is needed in the repository.
const JOINTS = ['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
  'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle'];
const IDX = [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const starter = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url)));
const fh = starter.refs.find((r) => r.shot === 'forehand' && r.hand === 'R');
// 30 frames around contact, like the dataset; `shift` moves the window and
// `jitter` adds the dataset's frame-to-frame noise.
const toCsv = (ref, label, { shift = 0, jitter = 0, seed = 1 } = {}) => {
  const s = Math.max(ref.width, ref.height);
  let r = seed;
  const rnd = () => { r = (r * 16807) % 2147483647; return (r / 2147483647 - 0.5) * jitter; };
  const a = Math.max(0, ref.contact - 15 + shift);
  const frames = ref.frames.slice(a, a + 30);
  const head = [...JOINTS.flatMap((j) => [`${j}_y`, `${j}_x`]), 'shot'].join(',');
  const rows = frames.map((f) => [...IDX.flatMap((k) => [f[k][1] / s + rnd(), f[k][0] / s + rnd()]), label].join(','));
  return [head, ...rows].join('\n');
};
const an = (r) => A.analyzeStroke({ frames: r.frames, fps: r.fps, contact: r.contact }, { shot: r.shot, hand: r.hand, view: r.view });

test('a pro forehand CSV becomes a named, private, skeleton-only clip', () => {
  const csv = toCsv(fh, 'forehand');
  const { clip } = refFromKeypointCsv(csv, 'tennis_shot_recognition/dataset/federer/shots/forehand_012.csv');
  assert.equal(clip.shot, 'forehand');
  assert.equal(clip.hand, 'R');
  assert.equal(clip.view, 'behind');
  assert.equal(clip.private, true);
  assert.deepEqual(clip.images, []);
  assert.match(clip.label, /^Federer · Forehand #12 · from behind$/);
  assert.equal(clip.id, 'ref_pro_federer_forehand_012');
  assert.equal(clip.frames.length, parseKeypointCsv(csv).frames.length);
  assert.equal(clip.frames[0].length, 17);
  assert.equal(clip.frames[0][1][2], 0, 'eyes are not in the file');
  assert.ok(clip.contact > 0 && clip.contact < clip.frames.length - 1);
  assert.equal(compareShape(an(clip), { ref: an(clip) }).score, 100);
});

test('backhands follow the player: one-handed for Federer, two-handed and left-handed for Nadal', () => {
  const csv = toCsv(fh, 'backhand');
  assert.equal(refFromKeypointCsv(csv, 'dataset/federer/shots/backhand_001.csv').clip.shot, 'backhand1');
  const nadal = refFromKeypointCsv(csv, 'dataset/nadal/shots/backhand_001.csv').clip;
  assert.equal(nadal.shot, 'backhand2');
  assert.equal(nadal.hand, 'L');
});

test('neutral clips, serves and backhands of unknown type are skipped', () => {
  assert.match(refFromKeypointCsv(toCsv(fh, 'neutral'), 'dataset/federer/shots/neutral_001.csv').skip, /neutral/);
  assert.match(refFromKeypointCsv(toCsv(fh, 'serve'), 'dataset/alcaraz/shots/serve_001.csv').skip, /Serve/);
  assert.match(refFromKeypointCsv(toCsv(fh, 'backhand'), 'dataset/roland/shots/backhand_001.csv').skip, /Backhand type/);
});

test('files picked without a player folder take the name, hand and backhand type from the form', () => {
  const fallback = { name: 'Nadal', hand: 'L', backhand: 'backhand2' };
  const f = refFromKeypointCsv(toCsv(fh, 'forehand'), 'forehand_001.csv', { fallback }).clip;
  assert.equal(f.hand, 'L');
  assert.match(f.label, /^Nadal · Forehand/);
  assert.equal(refFromKeypointCsv(toCsv(fh, 'backhand'), 'backhand_001.csv', { fallback }).clip.shot, 'backhand2');
  // A known player's folder wins over the form.
  assert.equal(refFromKeypointCsv(toCsv(fh, 'forehand'), 'dataset/federer/shots/forehand_001.csv', { fallback }).clip.hand, 'R');
  // No folder and no form: a right-handed "Pro", and backhands are skipped.
  assert.match(refFromKeypointCsv(toCsv(fh, 'forehand'), 'forehand_001.csv').clip.label, /^Pro · /);
  assert.ok(refFromKeypointCsv(toCsv(fh, 'backhand'), 'backhand_001.csv').skip);
});

test('a folder that is not in the player list is named after the folder', () => {
  const p = playerFromPath('C:\\pro-data\\my_filming\\forehand_3.csv');
  assert.equal(p.name, 'My Filming');
  assert.equal(p.known, false);
  assert.equal(p.file, 'forehand_3.csv');
});

test('files without the expected columns are rejected', () => {
  assert.throws(() => parseKeypointCsv('a,b\n1,2'), /Missing/);
});

test('clips of one player and shot are averaged into one reference', () => {
  const files = Array.from({ length: 12 }, (_, i) => ({
    text: toCsv(fh, 'forehand', { shift: (i % 5) - 2, jitter: 0.012, seed: i + 1 }),
    path: `dataset/federer/shots/forehand_${String(i + 1).padStart(3, '0')}.csv`,
  }));
  files.push({ text: toCsv(fh, 'neutral'), path: 'dataset/federer/shots/neutral_001.csv' });
  const { refs, skipped, failed } = refsFromKeypointFiles(files);
  assert.equal(failed.length, 0);
  assert.equal(refs.length, 1);
  const avg = refs[0];
  assert.equal(avg.id, 'ref_pro_federer_forehand_avg');
  assert.equal(avg.label, 'Federer · Forehand · average of 12 · from behind');
  assert.equal(avg.clipCount, 12);
  assert.equal(avg.private, true);
  assert.equal(skipped.get('Not a stroke (neutral)'), 1);
  // The app reads the same swing direction for the average as for its clips.
  const clips = refsFromKeypointFiles(files, { clips: true }).refs.filter((r) => !r.clipCount);
  assert.equal(clips.length, 12);
  assert.equal(an(avg).dir, an(clips[0]).dir);
});

test('an average matches fresh clips of the same stroke at least as well as a single clip does', () => {
  // Over every right-handed starter forehand: one stroke alone is down to luck.
  const mean = (a) => a.reduce((sum, x) => sum + x, 0) / a.length;
  const vsAvg = [], vsClip = [];
  for (const ref of starter.refs.filter((r) => r.shot === 'forehand' && r.hand === 'R')) {
    const files = Array.from({ length: 12 }, (_, i) => ({
      text: toCsv(ref, 'forehand', { shift: (i % 5) - 2, jitter: 0.012, seed: i + 1 }),
      path: `dataset/federer/shots/forehand_${String(i + 1).padStart(3, '0')}.csv`,
    }));
    const avg = refsFromKeypointFiles(files).refs[0];
    const clips = refsFromKeypointFiles(files, { clips: true }).refs.filter((r) => !r.clipCount);
    const fresh = Array.from({ length: 6 }, (_, i) => an(refFromKeypointCsv(toCsv(ref, 'forehand', { jitter: 0.012, seed: 100 + i }), `dataset/federer/shots/forehand_9${i}.csv`).clip));
    const score = (r) => mean(fresh.map((t) => compareShape(t, { ref: an(r) }).score));
    vsAvg.push(score(avg));
    vsClip.push(mean(clips.map(score)));
  }
  assert.ok(vsAvg.length >= 10);
  assert.ok(mean(vsAvg) >= mean(vsClip), `average ${mean(vsAvg)} vs single clips ${mean(vsClip)}`);
});

test('an average keeps the hand speed and swing time of its clips, not of its smoothed skeleton', () => {
  // (With real broadcast clips the averaged skeleton's own hand speed is about
  // half the clips'; these synthetic clips line up too well to show that.)
  const files = Array.from({ length: 9 }, (_, i) => ({
    text: toCsv(fh, 'forehand', { shift: (i % 5) - 2, jitter: 0.03, seed: i + 7 }),
    path: `dataset/nadal/shots/forehand_${String(i + 1).padStart(3, '0')}.csv`,
  }));
  const refs = refsFromKeypointFiles(files, { clips: true }).refs;
  const avg = refs.find((r) => r.clipCount);
  const clipSpeeds = refs.filter((r) => !r.clipCount).map((r) => an(r).metrics.wristSpeed).sort((a, b) => a - b);
  assert.ok(avg.timing.wristSpeed >= clipSpeeds[0] && avg.timing.wristSpeed <= clipSpeeds[clipSpeeds.length - 1]);
  assert.deepEqual(Object.keys(avg.timing), ['wristSpeed', 'swingTime']);
});

test('players with fewer than three clips of a shot are not averaged', () => {
  const files = [1, 2].map((i) => ({ text: toCsv(fh, 'forehand', { seed: i }), path: `dataset/alcaraz/shots/forehand_00${i}.csv` }));
  const { refs, skipped } = refsFromKeypointFiles(files);
  assert.equal(refs.length, 0);
  assert.equal([...skipped.values()][0], 2);
  assert.throws(() => averageClips([]), /No clips/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as A from '../js/analysis.js';
import { parseKeypointCsv, playerFromPath, refFromKeypointCsv } from '../js/prokeypoints.js';

// Build a CSV in the antoinekeller/tennis_shot_recognition layout from a
// starter reference, so no pro data is needed in the repository.
const JOINTS = ['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
  'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle'];
const IDX = [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const starter = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url)));
const fh = starter.refs.find((r) => r.shot === 'forehand' && r.hand === 'R');
const toCsv = (ref, label) => {
  const s = Math.max(ref.width, ref.height);
  const head = [...JOINTS.flatMap((j) => [`${j}_y`, `${j}_x`]), 'shot'].join(',');
  const rows = ref.frames.map((f) => [...IDX.flatMap((k) => [f[k][1] / s, f[k][0] / s]), label].join(','));
  return [head, ...rows].join('\n');
};

test('a pro forehand CSV becomes a named, private, skeleton-only reference', () => {
  const { ref } = refFromKeypointCsv(toCsv(fh, 'forehand'), 'tennis_shot_recognition/dataset/federer/shots/forehand_012.csv');
  assert.equal(ref.shot, 'forehand');
  assert.equal(ref.hand, 'R');
  assert.equal(ref.view, 'behind');
  assert.equal(ref.private, true);
  assert.deepEqual(ref.images, []);
  assert.match(ref.label, /^Federer · Forehand #12 · from behind$/);
  assert.equal(ref.id, 'ref_pro_federer_forehand_012');
  assert.equal(ref.frames.length, fh.frames.length);
  assert.equal(ref.frames[0].length, 17);
  assert.equal(ref.frames[0][1][2], 0, 'eyes are not in the file');
  assert.ok(ref.contact > 0 && ref.contact < ref.frames.length - 1);
  const an = A.analyzeStroke({ frames: ref.frames, fps: ref.fps, contact: ref.contact }, { shot: ref.shot, hand: ref.hand, view: ref.view });
  assert.equal(A.compareStrokes(an, an).score, 100);
});

test('backhands follow the player: one-handed for Federer, two-handed and left-handed for Nadal', () => {
  const csv = toCsv(fh, 'backhand');
  assert.equal(refFromKeypointCsv(csv, 'dataset/federer/shots/backhand_001.csv').ref.shot, 'backhand1');
  const nadal = refFromKeypointCsv(csv, 'dataset/nadal/shots/backhand_001.csv').ref;
  assert.equal(nadal.shot, 'backhand2');
  assert.equal(nadal.hand, 'L');
});

test('neutral clips and backhands of unknown type are skipped', () => {
  assert.match(refFromKeypointCsv(toCsv(fh, 'neutral'), 'dataset/federer/shots/neutral_001.csv').skip, /neutral/);
  assert.match(refFromKeypointCsv(toCsv(fh, 'backhand'), 'dataset/roland/shots/backhand_001.csv').skip, /Backhand type/);
});

test('a folder that is not in the player list is named after the folder', () => {
  const p = playerFromPath('C:\\pro-data\\my_filming\\forehand_3.csv');
  assert.equal(p.name, 'My Filming');
  assert.equal(p.file, 'forehand_3.csv');
});

test('files without the expected columns are rejected', () => {
  assert.throws(() => parseKeypointCsv('a,b\n1,2'), /Missing/);
});

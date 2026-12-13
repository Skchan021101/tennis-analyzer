import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSession, planFrames } from '../js/session.js';

const order = ['forehand', 'backhand2', 'serve'];

test('best and weakest are picked per shot by match score', () => {
  const s = summarizeSession([
    { shot: 'forehand', score: 60, onTarget: 3, rated: 8 },
    { shot: 'backhand2', score: 70, onTarget: 5, rated: 8 },
    { shot: 'forehand', score: 82, onTarget: 6, rated: 8 },
    { shot: 'forehand', score: 51, onTarget: 2, rated: 8 },
  ], order);
  assert.equal(s.total, 4);
  assert.deepEqual(s.groups.map((g) => g.shot), ['forehand', 'backhand2']);
  const fh = s.groups[0];
  assert.equal(fh.count, 3);
  assert.equal(fh.metric, 'match');
  assert.equal(fh.avg, 64);
  assert.deepEqual(fh.best, { i: 2, value: 82 });
  assert.deepEqual(fh.worst, { i: 3, value: 51 });
  // A single stroke has a best but no weakest.
  assert.deepEqual(s.groups[1].best, { i: 1, value: 70 });
  assert.equal(s.groups[1].worst, null);
});

test('shots without a reference are ranked by checkpoints on target', () => {
  const s = summarizeSession([
    { shot: 'serve', score: null, onTarget: 2, rated: 4 },
    { shot: 'serve', score: 90, onTarget: 4, rated: 4 },
    { shot: 'serve', score: null, onTarget: 0, rated: 0 },
  ], order);
  const g = s.groups[0];
  assert.equal(g.metric, 'checkpoints');
  assert.equal(g.count, 3);
  assert.deepEqual(g.best, { i: 1, value: 100 });
  assert.deepEqual(g.worst, { i: 0, value: 50 });
  assert.equal(g.avg, 75);
});

test('equal strokes give no separate weakest', () => {
  const g = summarizeSession([{ shot: 'forehand', score: 70 }, { shot: 'forehand', score: 70 }], order).groups[0];
  assert.deepEqual(g.best, { i: 0, value: 70 });
  assert.equal(g.worst, null);
});

test('frames: recent strokes stay decoded, older ones compressed, oldest skeleton only', () => {
  const limits = { decoded: 2, video: 4, strokes: 100 };
  const p = planFrames(8, { limits, keep: [0], protect: [1] });
  assert.deepEqual([...p.decoded].sort((a, b) => a - b), [0, 6, 7]);
  assert.deepEqual([...p.video].sort((a, b) => a - b), [0, 1, 4, 5, 6, 7]);
  for (const i of p.decoded) assert.ok(p.video.has(i));
  const none = planFrames(0, { limits, keep: [-1] });
  assert.equal(none.decoded.size, 0);
});

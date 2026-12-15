import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSession, planFrames, trendOf, streakOf, sessionRecord, progressByShot } from '../js/session.js';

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

test('trend compares the first strokes of a shot with the last ones', () => {
  const vals = (xs) => xs.map((value, i) => ({ i, value }));
  assert.equal(trendOf(vals([50, 60, 70])), null, 'needs 4 strokes');
  assert.deepEqual(trendOf(vals([50, 60, 70, 80])), { n: 2, first: 55, last: 75, change: 20 });
  const long = vals(Array.from({ length: 25 }, (_, k) => 40 + k));
  assert.deepEqual(trendOf(long), { n: 10, first: 45, last: 60, change: 15 }, 'up to 10 each side');
});

test('streak finds the longest run of good strokes in a row', () => {
  const vals = [80, 76, 60, 90, 91, 75, 40, 99].map((value, k) => ({ i: k * 2, value }));
  assert.deepEqual(streakOf(vals), { length: 3, from: 6, to: 10 });
  assert.equal(streakOf([{ i: 0, value: 90 }, { i: 1, value: 50 }]), null, 'one good stroke is not a run');
  assert.deepEqual(streakOf([90, 90, 10, 90, 90].map((value, i) => ({ i, value }))), { length: 2, from: 0, to: 1 }, 'the earliest wins a tie');
});

test('summarizeSession adds trend and streak per shot', () => {
  const strokes = [70, 72, 80, 85, 78, 90].map((score) => ({ shot: 'forehand', score }));
  strokes.splice(2, 0, { shot: 'serve', score: 60 });
  const fh = summarizeSession(strokes, ['forehand', 'serve']).groups[0];
  assert.deepEqual(fh.trend, { n: 3, first: 74, last: 84, change: 10 });
  assert.deepEqual(fh.streak, { length: 4, from: 3, to: 6 }, 'a serve in between does not break a forehand run');
});

test('a saved session keeps the summary and each result, and progress follows one measure per shot', () => {
  const day = 86400000;
  const mk = (t, student, strokes) => sessionRecord(strokes, summarizeSession(strokes, ['forehand', 'serve']), { id: `s${t}`, createdAt: t * day, student, source: 'clip' });
  const recs = [
    mk(3, 'Ann', [{ shot: 'forehand', score: 70 }, { shot: 'forehand', score: 80 }]),
    mk(1, 'Ann', [{ shot: 'forehand', score: 60 }, { shot: 'serve', score: null, onTarget: 3, rated: 6 }]),
    mk(2, 'Bob', [{ shot: 'forehand', score: 90 }]),
    mk(4, 'Ann', [{ shot: 'forehand', score: null, onTarget: 4, rated: 5 }]),
    { id: 'stroke', student: 'Ann', shot: 'forehand', score: 99, createdAt: 5 * day },
  ];
  assert.equal(recs[0].kind, 'session');
  assert.equal(recs[0].total, 2);
  assert.deepEqual(recs[0].groups[0], { shot: 'forehand', count: 2, metric: 'match', avg: 75, best: 80, worst: 70, trend: null, streak: null });
  assert.equal(JSON.stringify(recs[0]).includes('frames'), false, 'no frames');
  const prog = progressByShot(recs, 'Ann', ['forehand', 'serve']);
  assert.deepEqual(prog.map((p) => p.shot), ['forehand', 'serve']);
  assert.equal(prog[0].metric, 'match');
  assert.deepEqual(prog[0].points.map((p) => [p.t / day, p.value]), [[1, 60], [3, 75]], 'oldest first, checkpoint-only session left out, other students and single strokes ignored');
  assert.deepEqual(prog[1], { shot: 'serve', metric: 'checkpoints', points: [{ t: day, value: 50, count: 1, id: 's1' }] });
});

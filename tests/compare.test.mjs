import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as A from '../js/analysis.js';
import { compareShape, describeDiff, limbLengths, matchScore, poseOnBody, proRange, rangeShape, shapeAt, CLEAR, MOMENTS } from '../js/compare.js';
import { PRO_RANGES } from '../js/proranges.js';
import { SHOT_BY_ID, CALLS, cueFor } from '../js/shots.js';
import { progressByShot, SCORING } from '../js/session.js';

const { refs } = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url)));
const analyze = (r, frames = r.frames, shot = r.shot) => A.analyzeStroke({ frames, fps: r.fps, contact: r.contact }, { shot, hand: r.hand, view: r.view });
const score = (r, frames, shot = r.shot) => {
  const an = analyze(r, frames, shot), range = proRange(shot, r.view);
  return matchScore(compareShape(an, { range }), A.evaluate(an.metrics, null, shot, 'x', r.view, { range }).rows);
};
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const rated = refs.filter((r) => (proRange(r.shot, r.view)?.players ?? 0) >= 3);

test('the starter players score well against the pros, and badly as another shot', () => {
  assert.ok(rated.length > 60);
  assert.ok(median(rated.map((r) => score(r))) >= 80);
  const wrong = rated.flatMap((r) => ['forehand', 'backhand2', 'serve'].filter((s) => s !== r.shot && proRange(s, r.view)).map((s) => score(r, r.frames, s)));
  assert.ok(median(wrong) <= 60, `median as another shot ${median(wrong)}`);
});

test('a player who only stands in the contact position scores far lower', () => {
  const drops = rated.map((r) => score(r) - score(r, r.frames.map((f, i) => f.map((p, j) => (j > 10 ? p : r.frames[r.contact][j])))));
  assert.ok(median(drops) >= 15, `median drop ${median(drops)}`);
});

test('without a range or a reference there is nothing to score', () => {
  assert.equal(compareShape(analyze(refs[0]), {}), null);
  assert.equal(matchScore(null, []), null);
  assert.equal(proRange('slice', 'side'), null, 'no pro slices in the data');
});

test('a forearm pointing the wrong way at contact is the only difference reported', () => {
  const r = refs.find((x) => x.shot === 'forehand' && x.view === 'side' && x.hand === 'R');
  const an = analyze(r), c = an.events.contact;
  const moved = { ...an, canon: an.canon.map((f, i) => (Math.abs(i - c) > 1 ? f : f.map((p, j) => (j === A.C.hitWri ? [2 * f[A.C.hitElb][0] - p[0], 2 * f[A.C.hitElb][1] - p[1]] : p)))) };
  const { diffs } = compareShape(moved, { ref: an });
  assert.ok(diffs.length >= 1);
  assert.deepEqual([...new Set(diffs.map((d) => d.part))], ['forearm']);
  const at = diffs.find((d) => d.moment === 'contact');
  assert.ok(at.z >= CLEAR && at.deg > 150, JSON.stringify(at));
  assert.equal(describeDiff({ part: 'forearm', off: [0.1, -0.8] }), 'Hand too low');
  assert.equal(describeDiff({ part: 'forearm', off: [-0.8, 0.1] }), 'Hand too far back');
});

test("the pros' position is redrawn on the player's own body", () => {
  for (const r of rated.slice(0, 20)) {
    const an = analyze(r), len = limbLengths(an), at = an.events.contact;
    // A player's own shape gives back their own pose.
    const own = poseOnBody(an, at, shapeAt({ ...an, conf: null }, at, len), len);
    for (const j of ['hitWri', 'offWri', 'hitAnk', 'offAnk']) assert.ok(A.dist(own[A.C[j]], an.canon[at][A.C[j]]) < 1e-6, `${r.id} ${j}`);
    // The pros' shape keeps the hips and never stretches a limb.
    const pros = poseOnBody(an, at, rangeShape(proRange(r.shot, r.view), 'contact'), len);
    assert.deepEqual(pros[A.C.hitHip], [...an.canon[at][A.C.hitHip]].slice(0, 2));
    assert.ok(A.dist(pros[A.C.hitElb], pros[A.C.hitWri]) <= 1.3 * len.forearm, r.id);
  }
});

test('ranges cover every shot but the slice, with every moment', () => {
  for (const [shot, views] of Object.entries(PRO_RANGES)) {
    assert.ok(SHOT_BY_ID[shot], shot);
    for (const g of Object.values(views)) {
      assert.ok(g.players >= 1 && g.strokes >= g.players);
      for (const m of MOMENTS) assert.ok(Object.keys(g.shape[m.id]).length >= 5);
      for (const [lo, hi] of Object.values(g.metrics)) assert.ok(lo <= hi);
    }
  }
});

test('with a range, a checkpoint inside it is good; a pinned player overrules it', () => {
  const range = { metrics: { loadKnee: [120, 150] } };
  const row = (knee, ref, opts) => A.evaluate({ loadKnee: knee }, ref, 'forehand', 'x', 'side', { range, ...opts }).rows.find((r) => r.key === 'loadKnee');
  assert.equal(row(121, null).status, 'good');
  assert.equal(row(121, null).source, 'pros');
  assert.equal(row(178, null).status, 'work');
  assert.deepEqual(row(165, { loadKnee: 165 }), row(165, null), "the player on screen doesn't change what is good");
  assert.equal(row(160, { loadKnee: 120 }, { pinned: true }).source, 'ref');
});

test('advice at a glance has no measurements or blanks in it', () => {
  for (const r of refs) for (const shot of ['forehand', 'serve']) {
    const an = analyze(r, r.frames, shot);
    for (const t of A.evaluate(an.metrics, null, shot, 'x', r.view, { range: proRange(shot, r.view) }).tips) {
      assert.doesNotMatch(t.plain, /[{}]|\d/, t.plain);
      const cue = cueFor(t.key, shot, t.direction);
      assert.ok(cue && cue.length <= 30, `${t.key} ${t.direction}: ${cue}`);
    }
  }
  for (const name of Object.values(CALLS)) assert.ok(name.length <= 16, name);
});

test('the starter set is complete strokes from the corrected edition', () => {
  assert.equal(refs.length, 100);
  for (const r of refs) {
    assert.equal(r.starter, 2, r.id);
    const e = analyze(r).events;
    assert.ok(e.prep < e.contact && e.contact < e.finish, r.id);
  }
});

test('take-back and finish set by the coach are kept', () => {
  const r = refs.find((x) => x.shot === 'forehand' && x.view === 'behind');
  const an = analyze(r), e = an.events;
  const by = A.analyzeStroke({ frames: r.frames, fps: r.fps, contact: r.contact, marks: { prep: e.prep - 2, finish: e.finish + 1 } }, { shot: r.shot, hand: r.hand, view: r.view });
  assert.deepEqual([by.events.prep, by.events.finish], [e.prep - 2, e.finish + 1]);
});

test('progress never puts old and new scores on one line', () => {
  const s = (createdAt, scoring) => ({ kind: 'session', student: 'A', createdAt, scoring, groups: [{ shot: 'forehand', count: 3, metric: 'match', avg: 60 }] });
  const list = [s(1), s(2, SCORING), s(3, SCORING)];
  assert.deepEqual(progressByShot(list, 'A', [], SCORING)[0].points.map((p) => p.t), [2, 3]);
});

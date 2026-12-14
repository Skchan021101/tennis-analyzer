import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateFindings } from '../js/report.js';
import { DRILLS, drillFor } from '../js/drills.js';
import { METRICS, SHOT_BY_ID } from '../js/shots.js';
import { videoPlan, frameAt, pickMime, extFor } from '../js/coachvideo.js';

const row = (key, status, direction, student, extra = {}) => ({ key, status, direction, student, target: 100, targetText: '150°', source: 'ref', severity: status === 'work' ? 2.5 : status === 'close' ? 1.5 : 0.3, ...extra });

test('the report names the fix seen in most strokes, with its drill, and what is usually on target', () => {
  const items = [
    { shot: 'forehand', rows: [row('loadKnee', 'work', 'hi', 160), row('contactHeight', 'good', null, 0.9), row('stance', 'close', 'lo', 0.5)] },
    { shot: 'forehand', rows: [row('loadKnee', 'work', 'hi', 170), row('contactHeight', 'good', null, 1.0), row('stance', 'good', null, 0.8)] },
    { shot: 'forehand', rows: [row('loadKnee', 'close', 'hi', 158), row('contactHeight', 'good', null, 1.1), row('stance', 'good', null, 0.8)] },
    { shot: 'serve', rows: [row('tossArm', 'work', 'lo', 1.2)] },
  ];
  const r = aggregateFindings(items, ['forehand', 'serve']);
  const fh = r.shots.find((s) => s.shot === 'forehand');
  assert.equal(fh.n, 3);
  assert.equal(fh.fixes[0].key, 'loadKnee');
  assert.equal(fh.fixes[0].count, 3);
  assert.match(fh.fixes[0].text, /160°/); // the median of the three
  assert.equal(fh.fixes[0].drill.name, 'Sit and lift');
  // Stance was off in only one of three forehands: not a pattern.
  assert.ok(!fh.fixes.some((f) => f.key === 'stance'));
  assert.equal(fh.works[0].key, 'contactHeight');
  // Overall: the forehand (hit most) leads, then the serve.
  assert.deepEqual(r.fixes.map((f) => f.shot), ['forehand', 'serve']);
  assert.equal(r.fixes[1].drill.name, 'Hold the tossing arm');
});

test('a single stroke still gets its fixes and strengths', () => {
  const r = aggregateFindings([{ shot: 'backhand1', rows: [row('contactElbow', 'work', 'lo', 140), row('finishHeight', 'good', null, 2.0)] }], ['backhand1']);
  assert.equal(r.fixes[0].drill.name, 'Straight-arm backhand'); // shot-specific drill
  assert.equal(r.works[0].key, 'finishHeight');
});

test('every drill names a real checkpoint and shot, and has all its parts', () => {
  for (const [k, d] of Object.entries(DRILLS)) {
    const [key, dir] = k.split(':');
    assert.ok(METRICS[key], k);
    assert.ok(['lo', 'hi'].includes(dir), k);
    for (const x of [d, ...Object.values(d.byShot || {})]) for (const f of ['name', 'how', 'dose']) assert.ok(x[f], `${k} ${f}`);
    for (const shot of Object.keys(d.byShot || {})) assert.ok(SHOT_BY_ID[shot], `${k} ${shot}`);
  }
  assert.equal(drillFor('nothing', 'lo', 'forehand'), null);
});

test('the coach video plays the stroke at real speed, then slowly with a pause at contact', () => {
  const plan = videoPlan({ n: 61, contact: 30, fps: 30 });
  assert.deepEqual(plan.segs.map((s) => s.kind), ['title', 'play', 'play', 'hold', 'play', 'end']);
  assert.ok(Math.abs(plan.segs[1].dur - 2) < 1e-9); // 60 frames at 30 fps
  assert.ok(Math.abs(plan.segs[2].dur - 4) < 1e-9); // 30 frames at quarter speed
  const hold = plan.segs[3];
  assert.equal(frameAt(plan, hold.start + 1).pos, 30);
  assert.equal(frameAt(plan, plan.segs[2].start + plan.segs[2].dur / 2).pos, 15);
  assert.equal(frameAt(plan, plan.total + 5).seg.kind, 'end');
  assert.ok(plan.total > 15 && plan.total < 30);
});

test('MP4 is preferred when the browser can record it', () => {
  assert.equal(pickMime((t) => t.startsWith('video/webm')), 'video/webm;codecs=vp9');
  assert.equal(pickMime((t) => t === 'video/mp4'), 'video/mp4');
  assert.equal(pickMime(() => false), '');
  assert.equal(extFor('video/mp4'), 'mp4');
  assert.equal(extFor('video/webm'), 'webm');
});

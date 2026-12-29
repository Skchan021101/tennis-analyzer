import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as A from '../js/analysis.js';
import { planWindows, strokeSpan, confirmStrokes, secondsLeft, paceMeter, fmtLeft, framePicker, sourceStep, missingTimes, playPays, measureGuess, jobShare, missingAround, SCAN, MEASURE_FPS, MATCH_TOLERANCE } from '../js/longclip.js';
import { SHOTS } from '../js/shots.js';
import { findStrokes, nameShot } from '../js/strokenet.js';

const lib = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url)));

// A long practice set made of starter strokes: each one starts from where the
// last one ended (an easing walk back to the ready position), with idle time
// between, sampled at 30 fps like a phone video.
function practiceSet(view) {
  const refs = lib.refs.filter((r) => r.view === view && r.hand === 'R' && r.contact >= 15 && r.frames.length - r.contact >= 10);
  const samples = [];
  const truth = [];
  let t = 0;
  const dt = 1 / 30;
  for (const r of refs) {
    const f0 = r.frames[0];
    const prev = samples.length ? samples[samples.length - 1].kps : f0;
    const idle = 75; // 2.5 s
    for (let k = 0; k < idle; k++) {
      const a = Math.min(1, k / (idle * 0.6));
      const e = a * a * (3 - 2 * a);
      samples.push({ t, kps: f0.map((p, j) => [prev[j][0] * (1 - e) + p[0] * e, prev[j][1] * (1 - e) + p[1] * e, p[2]]) });
      t += dt;
    }
    r.frames.forEach((f, k) => {
      if (k === r.contact) truth.push(t);
      samples.push({ t, kps: f });
      t += dt;
    });
    for (let k = 0; k < 15; k++) { samples.push({ t, kps: r.frames[r.frames.length - 1] }); t += dt; }
  }
  // Each stroke's own window: what a perfect scan would have measured.
  const own = planWindows(refs.map((r, i) => { const s = SHOTS.find((x) => x.id === r.shot); return { t: truth[i], pre: s.pre, post: s.post }; }), { duration: t });
  const needed = own.reduce((sum, w) => sum + (w.end - w.start), 0) * 30;
  return { samples, truth, needed, duration: t, width: refs[0].width, height: refs[0].height };
}

// The two passes the app runs on a long clip, on recorded samples instead of
// video: scan at SCAN.fps, then measure each window at full rate.
function twoPass({ samples, duration, width, height }, view) {
  const opts = { hand: 'R', shot: 'auto', view };
  // The app seeks to every 1/SCAN.fps s: the nearest 30 fps frame.
  const scanned = [];
  for (let k = 0; Math.round((k * 30) / SCAN.fps) < samples.length; k++) scanned.push(samples[Math.round((k * 30) / SCAN.fps)]);
  const scanSeq = A.buildSequence(scanned, { fps: SCAN.fps, width, height });
  const spans = A.detectStrokes(scanSeq, { ...opts, ...SCAN.find }).map((i) => ({
    t: scanSeq.t0 + i / scanSeq.fps,
    ...strokeSpan(SHOTS, 'auto', A.detectShot(A.cutStroke(scanSeq, i, 'auto'), { hand: 'R', view })),
  }));
  const hits = spans.map((x) => x.t);
  const windows = planWindows(spans, { duration });
  const contacts = [];
  const shots = [];
  let measured = 0;
  for (const w of windows) {
    const part = samples.filter((s) => s.t >= w.start && s.t < w.end);
    measured += part.length;
    const seq = A.buildSequence(part, { fps: MEASURE_FPS, width, height });
    const timeOf = (i) => seq.t0 + i / seq.fps;
    for (const c of confirmStrokes(w.hits, ({ sensitivity }) => findStrokes(seq, { hand: 'R', sensitivity: sensitivity ? 1.5 : 1 }), timeOf, w)) {
      contacts.push(timeOf(c));
      shots.push(nameShot(A.cutStroke(seq, c, 'auto'), { hand: 'R', view }).shot);
    }
  }
  return { hits, windows, contacts, shots, measured };
}

test('planWindows pads each hit, merges overlaps and stays inside the clip', () => {
  const w = planWindows([10, 3, 4.5, 0.5, 60], { pre: 1, post: 0.5, pad: 0.4, duration: 60.2 });
  assert.deepEqual(w.map((x) => [+x.start.toFixed(2), +x.end.toFixed(2), x.hits]), [
    [0, 1.4, [0.5]],
    [1.6, 5.4, [3, 4.5]], // 3 s and 4.5 s overlap: one window
    [8.6, 10.9, [10]],
    [58.6, 60.2, [60]],
  ]);
  assert.deepEqual(planWindows([], { pre: 1, post: 1 }), []);
});

test('strokeSpan keeps the long lead-in only for a possible serve or overhead', () => {
  const sure = (shot) => ({ shot, sure: true, alternatives: [] });
  assert.deepEqual(strokeSpan(SHOTS, 'auto', sure('forehand')), { pre: 1.1, post: 0.7 });
  assert.deepEqual(strokeSpan(SHOTS, 'auto', sure('serve')), { pre: 1.8, post: 0.7 });
  assert.deepEqual(strokeSpan(SHOTS, 'auto', { shot: 'forehand', sure: false, alternatives: [{ shot: 'forehand' }, { shot: 'overhead' }] }), { pre: 1.8, post: 0.7 });
  assert.deepEqual(strokeSpan(SHOTS, 'fhVolley', null), { pre: 0.6, post: 0.4 }, 'a chosen shot uses its own window');
});

test('confirmStrokes keeps measured strokes near a scan hit and drops false alarms', () => {
  const timeOf = (i) => i / 30;
  // Normal settings find strokes at 1 s and 5 s; the scan said 1.1 s and 3 s.
  const detect = (o) => (o.sensitivity ? [30, 95, 150] : [30, 150]);
  assert.deepEqual(confirmStrokes([1.1, 3], detect, timeOf), [30, 95]);
  // A hit with nothing near it even when lenient is dropped.
  assert.deepEqual(confirmStrokes([8], () => [30], timeOf), []);
  // The lenient pass doesn't add a second stroke right next to a kept one.
  assert.deepEqual(confirmStrokes([1, 1.4], (o) => (o.sensitivity ? [30, 40] : [30]), timeOf), [30]);
  assert.equal(MATCH_TOLERANCE, 0.5);
});

for (const view of ['side', 'behind']) {
  test(`two passes find every stroke of a long practice set filmed ${view === 'side' ? 'side-on' : 'from behind'}`, () => {
    const set = practiceSet(view);
    assert.ok(set.truth.length >= 20 && set.duration > 90, `a long set: ${set.truth.length} strokes, ${set.duration.toFixed(0)} s`);
    const { contacts, measured } = twoPass(set, view);
    // The starter strokes are marked where the hand is fastest, which can be a
    // little after the ball: 0.2 s either way is the same hit.
    const missed = set.truth.filter((t) => !contacts.some((c) => Math.abs(c - t) < 0.2));
    const extra = contacts.filter((c) => !set.truth.some((t) => Math.abs(c - t) < 0.2));
    assert.deepEqual(missed, [], 'every stroke found');
    assert.deepEqual(extra, [], 'no false strokes');
    // The accurate model only runs on the stroke windows, with little waste
    // on false alarms and on strokes that might have been a serve.
    assert.ok(measured < 1.25 * set.needed, `measured ${measured} frames, ${Math.round(set.needed)} needed`);
    assert.ok(measured < 0.6 * set.samples.length, `measured ${measured} of ${set.samples.length} frames`);
  });

  test(`two passes give the contact and shot one full pass does (${view})`, () => {
    const set = practiceSet(view);
    const full = A.buildSequence(set.samples, { fps: 30, width: set.width, height: set.height });
    const one = findStrokes(full, { hand: 'R' });
    const { contacts, shots } = twoPass(set, view);
    let sameShot = 0;
    for (const i of one) {
      const c = full.t0 + i / 30;
      const k = contacts.findIndex((x) => Math.abs(x - c) < 0.15);
      assert.ok(k >= 0, `stroke at ${c.toFixed(2)} s found by both`);
      assert.ok(Math.abs(contacts[k] - c) <= 2 / 30 + 1e-9, `contact within 2 frames at ${c.toFixed(2)} s (${contacts[k].toFixed(3)})`);
      if (shots[k] === nameShot(A.cutStroke(full, i, 'auto'), { hand: 'R', view }).shot) sameShot++;
    }
    assert.ok(sameShot >= one.length - 1, `same shot type for ${sameShot} of ${one.length}`);
  });
}

test('time left is estimated from the work done so far', () => {
  assert.equal(secondsLeft(1, 10, 100), null, 'too early to tell');
  assert.equal(secondsLeft(10, 1, 100), null, 'too little done');
  assert.equal(secondsLeft(20, 50, 100), 20);
  assert.equal(fmtLeft(null), 'working out the time left…');
  assert.equal(fmtLeft(30), 'less than a minute left');
  assert.equal(fmtLeft(70), 'about a minute left');
  assert.equal(fmtLeft(250), 'about 4 min left');
});

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is ${b}`);
const play = (fps, from, to) => Array.from({ length: Math.round((to - from) * fps) }, (_, k) => from + k / fps);

test('a playing video gives about one frame per step, starting with the one on screen', () => {
  const due = framePicker(1.01, 1 / 30);
  const got = play(30, 0.8, 3).filter((t) => due(t, 1 / 30));
  near(got[0], 1); // 1.0333 comes after 1.01
  assert.equal(got.length, 60, 'every frame of a 30 fps video');
  const scan = framePicker(0, 1 / 12);
  assert.equal(play(30, 0, 10).filter((t) => scan(t)).length, 120, '12 a second out of 30');
  const fast = framePicker(2, 1 / 30);
  assert.equal(play(60, 1.8, 4).filter((t) => fast(t, 1 / 60)).length, 60, 'every other frame of a 60 fps video');
});

test('frames that playing missed are read afterwards', () => {
  const step = 1 / 30, all = play(30, 0, 2);
  const span = { from: 0, to: 2, step, own: step };
  assert.deepEqual(missingTimes(all, span), []);
  const gap = missingTimes(all.filter((_, k) => k !== 10 && k !== 11), span);
  assert.equal(gap.length, 1);
  assert.equal(gap[0].after, 9);
  near(gap[0].times[0], 10 / 30); near(gap[0].times[1], 11 / 30);
  assert.equal(missingTimes(all.slice(0, 20), span)[0].times.length, 40, 'playback stopped early');
  assert.equal(missingTimes([], span)[0].times.length, 60, 'nothing played: read it all');
  assert.deepEqual(missingTimes(play(25, 0, 2), { ...span, own: sourceStep([0.04, 0.04, 0.08]) }), [], 'a 25 fps video has no more frames to give');
});

test('a clip is only played when jumping holds things up', () => {
  assert.equal(playPays({ jumpMs: 90, modelMs: 15, step: 1 / 12, playRate: 4 }), true);
  assert.equal(playPays({ jumpMs: 15, modelMs: 10, step: 1 / 12, playRate: 4 }), false, 'jumps are quick');
  assert.equal(playPays({ jumpMs: 90, modelMs: 200, step: 1 / 30, playRate: 1 }), false, 'the model is the slow part');
});

test('the time left covers both steps and the bar never goes back', () => {
  const guess = measureGuess({ frames: 0, share: 0, len: 80, perFrame: 0.04 });
  assert.ok(guess > 20 && guess < 80, `a first guess: ${guess}`);
  near(measureGuess({ frames: 300, share: 0.5, len: 80, perFrame: 0.04 }), 24); // twice the strokes found half way
  assert.equal(measureGuess({ frames: 0, share: 0.9, len: 80, perFrame: 0.04 }), 0, 'no strokes, nothing to measure');
  near(jobShare(10, 30), 0.25);
  near(jobShare(10, 90, 0.3), 0.3);
  assert.equal(jobShare(10, null, 0.3), 0.3);
});

test('the time left follows the pace of the last few seconds, not a slow start', () => {
  const left = paceMeter(8);
  assert.equal(left(10, 1, 400), null, 'one frame says nothing about the pace');
  let last;
  for (let i = 2; i <= 200; i++) last = left(10 + i * 0.1, i, 400);
  assert.ok(Math.abs(last - 20) < 0.5, `200 frames at 0.1 s: ${last}`);
  for (let i = 201; i <= 240; i++) last = left(30 + (i - 200) * 0.5, i, 400);
  assert.ok(Math.abs(last - 80) < 2, `slower now, 160 frames at 0.5 s: ${last}`);
});

test('a stroke inside its window counts even when the scan was more than half a second out', () => {
  const timeOf = (i) => i / 30, at = (...t) => () => t.map((x) => Math.round(x * 30));
  const w = { start: 1.07, end: 3.37 };
  // The scan caught the follow-through at 2.42 s; the hit was at 1.73 s.
  assert.deepEqual(confirmStrokes([2.42], at(1.73), timeOf), [], 'without the window it was dropped');
  assert.deepEqual(confirmStrokes([2.42], at(1.73), timeOf, w), [52]);
  // Half a swing at the edge of the window is not a stroke.
  assert.deepEqual(confirmStrokes([2.42], at(1.2, 1.73), timeOf, w), [52]);
});

test('a window grows until each stroke has its take-back and follow-through', () => {
  const w = { start: 20.65, end: 22.95, pre: 1.1, post: 0.7 };
  const round = (xs) => xs.map((x) => x.map((v) => +v.toFixed(2)));
  assert.deepEqual(round(missingAround([22.7], w)), [[22.95, 23.4]], 'a late hit: the follow-through');
  assert.deepEqual(round(missingAround([21.2], w)), [[20.1, 20.65]], 'an early hit: the take-back');
  assert.deepEqual(missingAround([22], w), [], 'nothing missing');
  assert.deepEqual(round(missingAround([], w)), [[22.95, 23.85]], 'nothing found: the hit may still be to come');
  assert.deepEqual(missingAround([], w, 23), [], 'nothing left to look at');
  assert.deepEqual(missingAround([22.7], w, 23), [], 'the clip ends there');
});

test('pieces of a clip join into one without a gap or a doubled frame', async () => {
  const { joinClips } = await import('../js/capture.js');
  const body = (x) => Array.from({ length: 17 }, (_, j) => [x + j, j * 10, 0.9]);
  const piece = (a, n) => ({ fps: 30, timeScale: 1, width: 640, height: 360, samples: Array.from({ length: n }, (_, k) => ({ t: a + k / 30, kps: body((a + k / 30) * 100) })) });
  const r = joinClips([piece(2, 30), piece(1, 31), piece(3, 15)]); // measured middle, before, after
  assert.equal(r.seq.t0, 1);
  assert.equal(r.seq.frames.length, 75);
  assert.ok(r.seq.frames.every((f, i) => Math.abs(f[0][0] - (100 + (i * 100) / 30)) < 4));
  assert.ok(Math.abs(r.videoTime(30) - 2) < 1e-9);
});

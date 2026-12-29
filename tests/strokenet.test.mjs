import test from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../js/analysis.js';
import { findHits, findStrokes, nameShot, hitsIn, normalizePoses, NAME_SURE, VOLLEY_SURE } from '../js/strokenet.js';
import { viewChances, decideView, VIEW_AFTER, VIEW_SURE } from '../js/viewguess.js';
import { LiveSession } from '../js/capture.js';
import { SHOT_BY_ID } from '../js/shots.js';
import fs from 'node:fs';

// The starter library: skilled players' strokes with their contact known.
const refs = JSON.parse(fs.readFileSync(new URL('../library/starter.json', import.meta.url))).refs;
const seqOf = (r) => ({ frames: r.frames, fps: r.fps, t0: 0, width: r.width, height: r.height });
const FLIP = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15];
const mirror = (frames, w) => frames.map((f) => FLIP.map((j) => [w - f[j][0], f[j][1], f[j][2]]));
const hold = (f, n) => Array.from({ length: n }, () => f.map((p) => p.slice()));

// Run frames through the live camera's own detection.
function live(frames, { hand = 'R', still = 90 } = {}) {
  const s = new LiveSession({ videoWidth: 1280, videoHeight: 720 }, null);
  s.config = { hand, shot: 'auto', sensitivity: 1, view: 'side' };
  const got = [];
  s.addEventListener('stroke', (e) => got.push(e.detail));
  const all = [...hold(frames[0], still), ...frames, ...hold(frames[frames.length - 1], still)];
  all.forEach((kps, i) => { s.buffer.push({ t: i / 30, kps, bmp: i }); while (s.buffer[0].t < i / 30 - s.keepSeconds) s.buffer.shift(); s.detect(i / 30); });
  return got.map((g) => ({ ...g, at: (g.stroke.t0 + g.stroke.contact / g.stroke.fps) * 30 - still }));
}

test('every starter stroke is found once, at its contact, and mostly named right', () => {
  let found = 0, extra = 0, named = 0;
  for (const r of refs) {
    const hits = findStrokes(seqOf(r), { hand: r.hand });
    const ok = hits.some((h) => Math.abs(h - r.contact) <= 6);
    found += ok; extra += hits.length - ok;
    named += nameShot({ frames: r.frames, fps: r.fps, contact: r.contact }, { hand: r.hand, view: r.view }).shot === r.shot;
  }
  assert.ok(found >= 0.95 * refs.length, `${found} of ${refs.length} found`);
  assert.ok(extra <= 0.05 * refs.length, `${extra} false strokes`);
  assert.ok(named >= 0.85 * refs.length, `${named} of ${refs.length} named right`);
});

test('a take-back that stops, or goes back, is not a stroke', () => {
  let called = 0, n = 0;
  for (const r of refs.filter((x) => ['forehand', 'backhand2', 'backhand1'].includes(x.shot))) {
    const upTo = r.frames.slice(0, Math.max(5, Math.round(r.contact) - 8));
    n += 2;
    called += live([...upTo, ...hold(upTo[upTo.length - 1], 30)]).length + live([...upTo, ...upTo.slice().reverse()]).length;
  }
  assert.ok(called <= 0.05 * n, `${called} of ${n} called`);
});

test('the live camera calls each stroke once, at the hit, with its follow-through', () => {
  const picks = refs.filter((r) => r.view === 'side');
  let ok = 0, n = 0;
  for (const r of picks) {
    const got = live(r.frames);
    n += got.length;
    ok += got.some((g) => Math.abs(g.at - r.contact) <= 6);
    for (const g of got) { assert.equal(g.bitmaps.length, g.stroke.frames.length); assert.ok(g.stroke.frames.length - g.stroke.contact >= 20); }
  }
  assert.ok(ok >= 0.95 * picks.length, `${ok} of ${picks.length}`);
  assert.ok(n <= picks.length + 1, `${n} calls`);
});

test('two strokes a second and a half apart are both called', () => {
  const r = refs.find((x) => x.shot === 'fhVolley' && x.view === 'side');
  const a = Math.max(0, r.contact - 24), one = r.frames.slice(a, r.contact + 21);
  assert.equal(live([...one, ...one]).length, 2);
});

test('standing still is never a stroke', () => assert.deepEqual(live(hold(refs[0].frames[0], 200)), []));

test('a left-hander gets the same answer as the mirrored right-hander', () => {
  for (const r of refs.slice(0, 12)) {
    const m = mirror(r.frames, r.width || 1000);
    const a = findHits(r.frames, { hand: 'R' }), b = findHits(m, { hand: 'L' });
    assert.deepEqual(a.map((h) => h.i.toFixed(1)), b.map((h) => h.i.toFixed(1)));
    assert.equal(nameShot({ frames: r.frames, contact: r.contact }, { hand: 'R' }).shot, nameShot({ frames: m, contact: r.contact }, { hand: 'L' }).shot);
  }
});

test('nameShot answers with an app shot, its two best guesses, and asks from the front when shots look alike', () => {
  for (const r of refs) {
    const st = { frames: r.frames, contact: r.contact };
    const s = nameShot(st, { view: 'side' }), f = nameShot(st, { view: 'front' });
    assert.ok(SHOT_BY_ID[s.shot]);
    assert.equal(s.alternatives.length, 2);
    assert.equal(s.alternatives[0].shot, s.shot);
    assert.equal(s.sure, s.confidence >= (/Volley$/.test(s.shot) ? VOLLEY_SURE : NAME_SURE));
    if (['serve', 'overhead', 'slice', 'bhVolley'].includes(f.shot)) assert.equal(f.sure, false);
  }
});

test('hits closer together than a player can hit are one hit', () => {
  const P = Array.from({ length: 90 }, (_, i) => { const p = new Float32Array(10); const h = Math.abs(i - 40) < 3 ? 0.9 : Math.abs(i - 52) < 3 ? 0.6 : 0; p[0] = 1 - h; p[1] = h; return p; });
  const h = hitsIn(P);
  assert.equal(h.length, 1);
  assert.ok(Math.abs(h[0].i - 40) < 2);
});

test('a very short capture does not break anything', () => {
  assert.deepEqual(findHits(refs[0].frames.slice(0, 3)), []);
  assert.equal(normalizePoses(refs[0].frames.slice(0, 3)).length, 3);
});

test('the camera angle is decided from a few strokes, and never from one', () => {
  for (const view of ['side', 'behind', 'front']) {
    const p = refs.filter((r) => r.view === view).map((r) => viewChances({ frames: r.frames }, r.hand));
    assert.equal(decideView(p.slice(0, 1)).sure, false);
    assert.equal(decideView(p.slice(0, VIEW_AFTER - 1)).sure, false);
    const d = decideView(p.slice(0, 12));
    assert.equal(d.view, view);
    if (d.sure) assert.ok(d.p >= VIEW_SURE);
  }
  assert.deepEqual(decideView([]), { view: null, p: 0, sure: false });
});

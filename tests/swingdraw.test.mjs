import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SwingTrace, smoothPath } from '../js/swingdraw.js';
import { framing } from '../js/tracker.js';
import { confirmStrokes, MATCH_LATE } from '../js/longclip.js';

const box = { h: 100 };
// Ready for 1 s, a 0.4 s swing across 200 px that peaks at 1.2 s, then still.
function run(trace, until, { heard = [], reach = 200 } = {}) {
  for (let k = 0; k <= until * 30; k++) {
    const t = k / 30, f = Math.max(0, Math.min(1, (t - 1) / 0.4)), on = t >= 1 && t < 1.4;
    trace.add(t, [f * reach, 50], { phase: on ? 'swing' : t < 1 ? 'ready' : 'finish', speed: on ? 12 - 40 * Math.abs(t - 1.2) : 0, swingAt: 4, box }, heard.filter((h) => h <= t));
  }
}

test('a finished swing stays on screen with contact marked, then fades', () => {
  const tr = new SwingTrace();
  run(tr, 2.5);
  const s = tr.shown(2.5);
  assert.ok(Math.abs(s.at - 1.2) < 0.04);
  assert.equal(s.alpha, 1);
  assert.ok(s.pts[0].t < 1 && s.pts.at(-1).t >= 1.4);
  run(tr, 7);
  assert.ok(tr.shown(7).pts.length === 0 || tr.shown(7).at == null, 'gone after a few seconds');
});

test('contact is where the hit was heard when there is one', () => {
  const tr = new SwingTrace();
  run(tr, 2.5, { heard: [1.27] });
  assert.equal(tr.shown(2.5).at, 1.27);
});

test('a twitch is not left on screen, and a jump in time starts afresh', () => {
  const tr = new SwingTrace();
  run(tr, 2.5, { reach: 20 });
  assert.equal(tr.held, null);
  run(tr, 2.5);
  assert.ok(tr.held);
  tr.add(60, [0, 0], { phase: 'ready', speed: 0 });
  assert.equal(tr.held, null);
});

test('the smooth path keeps both ends', () => {
  const p = smoothPath([0, 1, 2, 3].map((i) => ({ x: i * 10, y: i * i, t: i, v: 0.5 })));
  assert.deepEqual([p[0].x, p.at(-1).x], [0, 30]);
  assert.ok(p.length > 12);
});

test('the framing advice says what is wrong with the picture', () => {
  const body = (h, conf = 0.9) => Array.from({ length: 17 }, (_, i) => [200 + (i % 2) * 20, 40 + (h * [0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 3, 3, 4, 4, 5, 5][i]) / 5, conf]);
  assert.equal(framing(body(300), 400, 400, true), null);
  assert.match(framing(body(40), 400, 400, true), /closer/);
  const cut = body(300); cut[15][2] = cut[16][2] = 0;
  assert.match(framing(cut, 400, 400, true), /Feet/);
  assert.ok(framing(body(300, 0), 400, 400, false));
});

test('a scan that caught the take-back still finds the stroke, but not a much later one', () => {
  const at = (s) => [Math.round(s * 30)], time = (i) => i / 30;
  assert.equal(confirmStrokes([10], () => at(10 + MATCH_LATE - 0.05), time).length, 1);
  assert.equal(confirmStrokes([10], () => at(10 + MATCH_LATE + 0.2), time).length, 0);
});

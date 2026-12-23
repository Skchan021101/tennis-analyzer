import test from 'node:test';
import assert from 'node:assert/strict';
import { poseTrack, timeline, callAt } from '../js/trackview.js';

const frame = (x) => Array.from({ length: 17 }, () => [x, 0, 1]);

test('poses come from the accurate window first, then the scan, in between frames too', () => {
  const at = poseTrack([
    { fps: 30, t0: 2, frames: [frame(100), frame(130)] },
    { fps: 10, t0: 0, frames: Array.from({ length: 31 }, (_, i) => frame(i)) },
  ]);
  assert.equal(at(1)[0][0], 10);
  assert.ok(Math.abs(at(1.05)[0][0] - 10.5) < 1e-6);
  assert.ok(Math.abs(at(2 + 1 / 60)[0][0] - 115) < 1e-6);
  assert.equal(at(5), null);
});

test('sounds that match a stroke are not listed twice', () => {
  const ev = timeline([{ t: 1, name: 'Forehand', heard: 1.02 }, { t: 5, name: 'Backhand', heard: null }], [{ t: 1.02 }, { t: 2.2 }, { t: 5.05 }]);
  assert.deepEqual(ev.map((e) => [e.kind, e.t]), [['stroke', 1], ['other', 2.2], ['stroke', 5]]);
  assert.deepEqual([callAt(ev, 0.5).count, callAt(ev, 0.5).last], [0, null]);
  const c = callAt(ev, 2.5);
  assert.equal(c.count, 1); assert.equal(c.last.kind, 'other'); assert.ok(Math.abs(c.gap - 1.2) < 1e-9);
  assert.equal(callAt(ev, 9).count, 2);
});

// How much skilled players differ from each other -> js/proranges.js.
// For each shot and camera angle: the usual range of every checkpoint (10th to
// 90th percentile) and the average direction of each body part at the key
// moments with its spread. Every player counts the same, however many strokes
// they hit. Sources as for library.mjs (high-performance and trained players).
import fs from 'node:fs';
import * as A from '../../js/analysis.js';
import { strokeShape, MOMENTS, PARTS } from '../../js/compare.js';
import { strokeOf, loadStrokeFile, backhandLabel } from './features.mjs';

// Contact is read as the hand's fastest moment. When another moment of the
// swing is about as fast, the recorded one may be the wrong one.
export function contactClear({ frames, fps, contact }, hand) {
  const v = A.speedSeries(frames, hand === 'L' ? 9 : 10, fps, A.torsoLength(frames));
  const near = Math.round(0.12 * fps);
  return v.every((x, i) => Math.abs(i - contact) <= near || x < 0.9 * v[contact]);
}

export function skilledStrokes(all = false) {
  const out = [];
  for (const c of ['mocap.jsonl', 'mvst.jsonl'].flatMap((f) => loadStrokeFile(f))) {
    if (!all && !c.hp) continue;
    const shot = backhandLabel(c);
    if (!shot) continue;
    const s = strokeOf(c, c.hand);
    if (!s || s.relaxed) continue;
    const { stroke } = A.recut(s.full, shot);
    const an = A.analyzeStroke(stroke, { shot, hand: c.hand, view: c.view });
    if (an.handSwapped || an.legsHidden || an.armHidden) continue;
    if (!contactClear(stroke, c.hand)) continue;
    out.push({ shot, view: c.view, hand: c.hand, hp: c.hp, player: `${c.source}/${c.player}`, stroke, an });
  }
  return out;
}

export function buildRanges(strokes) {
  const out = {};
  const groups = new Map();
  for (const s of strokes) { const k = `${s.shot}/${s.view}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
  const r3 = (x) => Math.round(x * 1000) / 1000;
  for (const [k, list] of groups) {
    const [shot, view] = k.split('/');
    const count = new Map();
    for (const s of list) count.set(s.player, (count.get(s.player) || 0) + 1);
    const w = (s) => 1 / count.get(s.player);
    const g = { players: count.size, strokes: list.length, metrics: {}, shape: {} };
    if (count.size < 2) continue;
    for (const key of Object.keys(list[0].an.metrics)) {
      const v = list.map((s) => [s.an.metrics[key], w(s), s.player]).filter((x) => x[0] != null).sort((a, b) => a[0] - b[0]);
      if (v.length < 4 || new Set(v.map((x) => x[2])).size < 2) continue;
      const total = v.reduce((t, x) => t + x[1], 0);
      const q = (p) => { let t = 0; for (const x of v) { t += x[1]; if (t >= p * total) return x[0]; } return v[v.length - 1][0]; };
      g.metrics[key] = [r3(q(0.1)), r3(q(0.9))];
    }
    const shapes = list.map((s) => [strokeShape(s.an), w(s)]);
    for (const m of MOMENTS) {
      g.shape[m.id] = {};
      for (const part of PARTS) {
        const v = shapes.map(([s, ww]) => [s[m.id][part.id], ww]).filter((x) => x[0]);
        if (v.length < 4) continue;
        const t = v.reduce((a, x) => a + x[1], 0);
        const mx = v.reduce((a, x) => a + x[1] * x[0][0], 0) / t, my = v.reduce((a, x) => a + x[1] * x[0][1], 0) / t;
        const sd = Math.sqrt(v.reduce((a, x) => a + x[1] * ((x[0][0] - mx) ** 2 + (x[0][1] - my) ** 2), 0) / t);
        g.shape[m.id][part.id] = [r3(mx), r3(my), r3(sd)];
      }
    }
    (out[shot] ||= {})[view] = g;
  }
  return out;
}

if (process.argv[1]?.endsWith('ranges.mjs')) {
  const ranges = buildRanges(skilledStrokes());
  fs.writeFileSync(process.argv[2] || '../../js/proranges.js', `// How skilled players hit each shot, per camera angle: made by
// tools/training/ranges.mjs. metrics: [10th, 90th percentile]; shape: for each
// key moment and body part [x, y, spread] (see js/compare.js).
// From Tennis-MoCap (Pulgarin-Giraldo et al. 2017, CC BY-SA 3.0) and MvST
// (Asror et al., MIT), so this file is licensed CC BY-SA 3.0.
export const PRO_RANGES = ${JSON.stringify(ranges)};
`);
  for (const [s, v] of Object.entries(ranges)) console.log(s.padEnd(10), Object.entries(v).map(([k, g]) => `${k}: ${g.players} players, ${g.strokes} strokes`).join(' | '));
}

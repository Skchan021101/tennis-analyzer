// Convert a folder of pro keypoint CSV files (for example the dataset/ folder
// of antoinekeller/tennis_shot_recognition) into a Stroke Match library file
// that you load with Pro library > Import. The output goes to pro-data/,
// which git ignores, because that dataset has no licence and must not be
// committed to this public repository.
// Usage: node tools/pro-keypoints.mjs <dataset folder> [output.json]
import fs from 'node:fs';
import path from 'node:path';
import { isKeypointCsv, refFromKeypointCsv } from '../js/prokeypoints.js';

const [src, outArg] = process.argv.slice(2);
if (!src) {
  console.error('Usage: node tools/pro-keypoints.mjs <dataset folder> [output.json]');
  process.exit(1);
}
const out = outArg || path.join('pro-data', 'pro-references.json');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(src).filter((f) => isKeypointCsv(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

const refs = [];
const counts = new Map();
let skipped = 0, failed = 0;
const t0 = Date.now();
for (const f of files) {
  try {
    const r = refFromKeypointCsv(fs.readFileSync(f, 'utf8'), path.relative(src, f), { createdAt: t0 + refs.length });
    if (r.skip) { skipped++; continue; }
    refs.push(r.ref);
    const k = r.ref.label.replace(/ #\d+.*$/, '');
    counts.set(k, (counts.get(k) || 0) + 1);
  } catch (e) {
    failed++;
    console.warn(`${f}: ${e.message}`);
  }
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ app: 'stroke-match', version: 1, exportedAt: new Date().toISOString(), refs, sessions: [] }));
for (const [k, n] of [...counts].sort()) console.log(`${String(n).padStart(4)}  ${k}`);
console.log(`${refs.length} references written to ${out} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB); ${skipped} skipped, ${failed} failed.`);

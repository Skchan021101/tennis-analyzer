// Convert a folder of pro keypoint CSV files (for example the dataset/ folder
// of antoinekeller/tennis_shot_recognition) into a Stroke Match library file
// that you load with Pro library > Import. The output goes to pro-data/,
// which git ignores, because that dataset has no licence and must not be
// committed to this public repository.
//
// By default each player's clips of one shot are averaged into one
// reference. --clips also keeps every single clip (about 670 more).
// Usage: node tools/pro-keypoints.mjs [--clips] <dataset folder> [output.json]
import fs from 'node:fs';
import path from 'node:path';
import { isKeypointCsv, refsFromKeypointFiles } from '../js/prokeypoints.js';

const args = process.argv.slice(2);
const clips = args.includes('--clips');
const [src, outArg] = args.filter((a) => a !== '--clips');
if (!src) {
  console.error('Usage: node tools/pro-keypoints.mjs [--clips] <dataset folder> [output.json]');
  process.exit(1);
}
const out = outArg || path.join('pro-data', 'pro-references.json');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(src).filter((f) => isKeypointCsv(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  .map((f) => ({ path: path.relative(src, f), text: fs.readFileSync(f, 'utf8') }));

const { refs, skipped, failed } = refsFromKeypointFiles(files, { clips });
for (const f of failed) console.warn(`${f.path}: ${f.message}`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ app: 'stroke-match', version: 1, exportedAt: new Date().toISOString(), refs, sessions: [] }));
for (const r of refs.filter((x) => x.clipCount)) console.log(`  ${r.label}`);
if (clips) console.log(`  + ${refs.filter((x) => !x.clipCount).length} single clips`);
for (const [why, n] of skipped) console.log(`${String(n).padStart(5)} skipped: ${why}`);
console.log(`${refs.length} references written to ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB) from ${files.length} files; ${failed.length} failed.`);

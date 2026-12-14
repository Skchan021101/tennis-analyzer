// Pro references from pose-keypoint CSV files, such as the pro clips in
// antoinekeller/tennis_shot_recognition (dataset/<player>/shots/*.csv).
//
// That dataset has no licence, so it is never stored in this repository and
// never served by the public site. It stays on your own device: import the
// folder in the Pro library, or convert it with tools/pro-keypoints.mjs into
// a library file kept in the git-ignored pro-data/ folder.
//
// CSV format: one row per frame, columns <joint>_y,<joint>_x for 13 MoveNet
// joints (no eyes or ears) as 0..1 fractions of a square box that follows
// the player and is re-fitted every frame, plus a "shot" column. Each file is
// 30 frames around a hit marked by hand.
//
// Single clips are noisy (the box re-fits every frame, and from behind the
// model often swaps left and right), so by default each player's clips of
// one shot are averaged into one reference, lined up at preparation, contact
// and finish.
// Pure functions only (no DOM), so they run in the browser and in Node.

import * as A from './analysis.js';
import { SHOT_BY_ID } from './shots.js';

// Players in that dataset, by folder name. Folders with two players hold
// strokes from both, so they get a shared name; each pair has the same
// hitting hand and the same kind of backhand. Nadal is left-handed.
export const PRO_PLAYERS = {
  federer: { name: 'Federer', hand: 'R', backhand: 'backhand1' },
  nadal: { name: 'Nadal', hand: 'L', backhand: 'backhand2' },
  alcaraz: { name: 'Alcaraz', hand: 'R', backhand: 'backhand2' },
  djoko_sock: { name: 'Djokovic / Sock', hand: 'R', backhand: 'backhand2' },
  dimitrov_thiem: { name: 'Dimitrov / Thiem', hand: 'R', backhand: 'backhand1' },
  roland: { name: 'Roland-Garros match', hand: 'R', backhand: null },
};

// MoveNet index of each CSV joint; eyes and ears (1-4) aren't in the files.
const JOINTS = {
  nose: 0, left_shoulder: 5, right_shoulder: 6, left_elbow: 7, right_elbow: 8,
  left_wrist: 9, right_wrist: 10, left_hip: 11, right_hip: 12,
  left_knee: 13, right_knee: 14, left_ankle: 15, right_ankle: 16,
};

const SIZE = 480; // the box is square, so x and y share one scale
const SCORE = 0.9; // the files keep no scores; clips with weak tracking were dropped at export
const FPS = 30; // the dataset treats its 30-frame clips as about one second
const SOURCE = 'Pro keypoints from antoinekeller/tennis_shot_recognition (broadcast footage, no licence). Kept on this device only; not part of the public app.';

export const isKeypointCsv = (name) => /\.csv$/i.test(name);

// Parse one CSV into Stroke Match frames: 17 [x, y, score] points in pixels.
export function parseKeypointCsv(text) {
  const lines = String(text).trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error('No frames in this file.');
  const head = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [joint, k] of Object.entries(JOINTS)) {
    const y = head.indexOf(`${joint}_y`), x = head.indexOf(`${joint}_x`);
    if (x < 0 || y < 0) throw new Error(`Missing the ${joint.replace('_', ' ')} columns.`);
    col[k] = [x, y];
  }
  const shotCol = head.indexOf('shot');
  const frames = [];
  let label = null;
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const f = new Array(17);
    for (const [k, [x, y]] of Object.entries(col)) {
      const px = +cells[x] * SIZE, py = +cells[y] * SIZE;
      if (!Number.isFinite(px) || !Number.isFinite(py)) throw new Error('A frame has a missing value.');
      f[k] = [px, py, SCORE];
    }
    for (let k = 1; k <= 4; k++) f[k] = [f[0][0], f[0][1], 0]; // eyes and ears: unknown
    frames.push(f);
    if (shotCol >= 0 && !label) label = cells[shotCol]?.trim().toLowerCase() || null;
  }
  return { frames, label };
}

// Player folder and file name from a path like
// ".../dataset/federer/shots/forehand_001.csv". `known` is false when the
// folder isn't one of the dataset's players (or there is no folder, as when
// files are picked one by one), so the caller's settings should apply.
export function playerFromPath(path) {
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  const file = parts.pop() || '';
  const dirs = parts.filter((p) => !/^(shots|dataset)$/i.test(p));
  const known = [...dirs].reverse().find((d) => PRO_PLAYERS[d.toLowerCase()]);
  const folder = (known || dirs[dirs.length - 1] || '').toLowerCase();
  const info = PRO_PLAYERS[folder] || {
    name: folder ? folder.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '',
    hand: 'R', backhand: null,
  };
  return { folder, file, known: !!known, ...info };
}

// Map the dataset's label to a Stroke Match shot, or explain the skip.
export function shotForLabel(label, player) {
  if (label === 'forehand') return { shot: 'forehand' };
  if (label === 'backhand') {
    return player.backhand ? { shot: player.backhand } : { skip: 'Backhand type unknown for this player' };
  }
  // In this dataset the serve clips are often not centred on the hit, and
  // from behind the two arms swap places from frame to frame, so contact
  // can't be found reliably.
  if (label === 'serve') return { skip: 'Serve clips in this dataset have no reliable contact' };
  if (label === 'neutral') return { skip: 'Not a stroke (neutral)' };
  return { skip: 'Unknown shot' };
}

// Remove left/right swaps and smooth the box's frame-to-frame jitter.
function clean(frames) {
  const samples = frames.map((kps, i) => ({ t: i / FPS, kps: kps.map((p) => p.slice()) }));
  A.fixSwaps(samples);
  return A.smooth(samples.map((s) => s.kps));
}

const round1 = (frames) => frames.map((f) => f.map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, p[2]]));
const slug = (s) => String(s).replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '').toLowerCase();

// Build one clip from a CSV, or explain why it was skipped.
// `fallback` ({ name, hand, backhand }) is used when the folder isn't a
// known player: the Pro library form's label, hand and backhand shot.
// Returns { clip } or { skip: 'reason' }; a clip is a library reference.
export function refFromKeypointCsv(text, path, { createdAt = Date.now(), fallback = null } = {}) {
  let player = playerFromPath(path);
  if (!player.known && fallback) {
    player = { ...player, name: fallback.name || player.name, hand: fallback.hand || 'R', backhand: fallback.backhand || null };
  }
  if (!player.name) player = { ...player, name: 'Pro' };
  const parsed = parseKeypointCsv(text);
  const fileLabel = (player.file.match(/^([a-z]+)/i)?.[1] || '').toLowerCase();
  const kind = parsed.label || fileLabel;
  const mapped = shotForLabel(kind, player);
  if (mapped.skip) return { skip: mapped.skip };
  const { shot } = mapped;
  const frames = clean(parsed.frames);
  const n = frames.length;
  if (n < 12) return { skip: 'Too few frames' };
  // The hit was marked by hand near the middle of the file; take the hitting
  // hand's fastest frame close to it as contact.
  const torso = A.torsoLength(frames);
  const v = A.speedSeries(frames, player.hand === 'L' ? 9 : 10, FPS, torso);
  const mid = Math.floor(n / 2);
  let contact = mid;
  for (let i = Math.max(2, mid - 6); i <= Math.min(n - 3, mid + 6); i++) if (v[i] > v[contact]) contact = i;
  const view = 'behind';
  const an = A.analyzeStroke({ frames, fps: FPS, contact }, { shot, hand: player.hand, view });
  if (an.legsHidden || an.armHidden) return { skip: 'Body not tracked well enough' };
  const num = player.file.replace(/\.[^.]+$/, '').replace(/^[a-z]+_?0*/i, '#');
  return {
    clip: {
      id: `ref_pro_${slug(player.folder || player.name)}_${slug(player.file)}`,
      createdAt, shot, view, hand: player.hand,
      player: player.name, playerKey: slug(player.folder || player.name),
      label: `${player.name} · ${SHOT_BY_ID[shot].name} ${num} · from behind`.slice(0, 80),
      fps: FPS, width: SIZE, height: SIZE, contact: an.events.contact,
      frames: round1(frames),
      images: [],
      private: true,
      source: SOURCE,
    },
  };
}

const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const hipOf = (f) => A.mid(f[11], f[12]);
const torsoOf = (f) => A.dist(A.mid(f[5], f[6]), A.mid(f[11], f[12]));

// Average one player's clips of one shot into a single reference. Each
// frame is hip-centred and scaled by its own torso length (the source box
// is re-fitted every frame, so its scale drifts), each clip is time-warped
// so preparation, contact and finish line up, and every joint takes the
// median over the clips, which ignores the odd badly tracked one.
export function averageClips(clips, { createdAt = Date.now() } = {}) {
  if (!clips.length) throw new Error('No clips to average.');
  const { shot, hand, player, playerKey } = clips[0];
  const wri = hand === 'L' ? 9 : 10;
  const prepared = clips.map((c) => {
    const an = A.analyzeStroke({ frames: c.frames, fps: c.fps, contact: c.contact }, { shot, hand, view: 'behind' });
    const tors = c.frames.map(torsoOf);
    const norm = c.frames.map((f, i) => {
      // Torso length over a few neighbouring frames, so one bad frame doesn't rescale the pose.
      const t = median(tors.slice(Math.max(0, i - 2), i + 3)) || 1;
      const hip = hipOf(f);
      return f.map((p) => [(p[0] - hip[0]) / t, (p[1] - hip[1]) / t]);
    });
    const { contact, finish } = an.events;
    return { an, norm, contact, finish, tors, frames: c.frames };
  });
  // The whole group swings the same way. The app reads a stable direction
  // from behind (analysis.js, swingAcross), but a badly tracked clip can
  // still disagree, so take the majority and find each clip's end of
  // preparation (hand furthest back) with it.
  const dir = prepared.reduce((s, p) => s + p.an.dir, 0) >= 0 ? 1 : -1;
  const items = prepared.map((p) => {
    let prep = 0, best = Infinity;
    for (let i = 0; i < p.contact; i++) {
      const x = p.norm[i][wri][0] * dir;
      if (x < best) { best = x; prep = i; }
    }
    const an = A.anchors({ start: 0, prep: Math.min(prep, p.contact - 1), contact: p.contact, finish: p.finish, end: p.norm.length - 1 });
    return { an, norm: p.norm, torso: median(p.tors), hip: median(p.frames.map((f) => hipOf(f)[1])), hipX: median(p.frames.map((f) => hipOf(f)[0])) };
  });
  // Common timeline: the median position of each anchor.
  const target = items[0].an.map((_, k) => median(items.map((it) => it.an[k])));
  for (let k = 1; k < target.length; k++) if (target[k] <= target[k - 1]) target[k] = target[k - 1] + 1;
  const start = Math.ceil(target[0]), end = Math.floor(target[target.length - 1]);
  const scale = median(items.map((it) => it.torso));
  const cx = median(items.map((it) => it.hipX)), cy = median(items.map((it) => it.hip));
  const at = (norm, idx) => {
    const i0 = Math.max(0, Math.min(norm.length - 1, Math.floor(idx))), i1 = Math.min(norm.length - 1, i0 + 1);
    const f = Math.max(0, Math.min(1, idx - i0));
    return norm[i0].map((p, j) => [p[0] + (norm[i1][j][0] - p[0]) * f, p[1] + (norm[i1][j][1] - p[1]) * f]);
  };
  const frames = [];
  for (let t = start; t <= end; t++) {
    const u = A.uFromIndex(target, t);
    const poses = items.map((it) => at(it.norm, A.indexFromU(it.an, u)));
    frames.push(Array.from({ length: 17 }, (_, j) => {
      if (j >= 1 && j <= 4) return null; // eyes and ears: filled from the nose below
      return [cx + median(poses.map((p) => p[j][0])) * scale, cy + median(poses.map((p) => p[j][1])) * scale, SCORE];
    }));
  }
  for (const f of frames) for (let k = 1; k <= 4; k++) f[k] = [f[0][0], f[0][1], 0];
  // Contact as close to the aligned one as possible where the app reads the
  // same swing direction as most clips, so comparisons aren't mirrored
  // (normally the aligned contact itself).
  const c0 = Math.round(target[2]) - start;
  const dirAt = (c) => A.analyzeStroke({ frames, fps: FPS, contact: c }, { shot, hand, view: 'behind' }).dir;
  const contact = [0, 1, -1, 2, -2, 3, -3].map((d) => c0 + d)
    .find((c) => c >= 1 && c <= frames.length - 2 && dirAt(c) === dir) ?? c0;
  return {
    id: `ref_pro_${playerKey}_${shot}_avg`,
    createdAt, shot, view: 'behind', hand,
    player, playerKey, clipCount: clips.length,
    label: `${player} · ${SHOT_BY_ID[shot].name} · average of ${clips.length} · from behind`.slice(0, 80),
    fps: FPS, width: SIZE, height: SIZE, contact,
    frames: round1(frames),
    // Speed and timing as the median over the real clips: the averaged
    // skeleton smooths the swing (the clips never line up exactly), so its
    // own hand speed is far below any of the strokes it was made from.
    timing: clipTiming(prepared.map((p) => p.an.metrics)),
    images: [],
    private: true,
    source: SOURCE,
  };
}

// Metrics that the averaged skeleton can't give honestly.
export const TIMING_KEYS = ['wristSpeed', 'swingTime'];
export function clipTiming(metricsList) {
  const out = {};
  for (const k of TIMING_KEYS) {
    const v = median(metricsList.map((m) => m?.[k]).filter((x) => x != null));
    out[k] = Number.isFinite(v) ? v : null;
  }
  return out;
}

// Turn a set of CSV files into library references: one average per player
// and shot (at least `minClips` clips), plus the single clips with
// { clips: true }. files: [{ text, path }].
export function refsFromKeypointFiles(files, { clips: keepClips = false, minClips = 3, fallback = null, createdAt = Date.now() } = {}) {
  const groups = new Map();
  const skipped = new Map();
  const failed = [];
  let i = 0;
  for (const f of files) {
    try {
      const r = refFromKeypointCsv(f.text, f.path, { createdAt: createdAt + i++, fallback });
      if (r.skip) { skipped.set(r.skip, (skipped.get(r.skip) || 0) + 1); continue; }
      const key = `${r.clip.playerKey}|${r.clip.shot}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r.clip);
    } catch (e) {
      failed.push({ path: f.path, message: e.message || String(e) });
    }
  }
  const refs = [];
  let few = 0;
  for (const list of groups.values()) {
    if (list.length >= minClips) refs.push(averageClips(list, { createdAt: createdAt + i++ }));
    else few += list.length;
    if (keepClips) refs.push(...list);
  }
  if (few && !keepClips) skipped.set(`Fewer than ${minClips} clips of that player and shot to average`, few);
  return { refs, skipped, failed };
}

// Pro references from pose-keypoint CSV files, such as the pro clips in
// antoinekeller/tennis_shot_recognition (dataset/<player>/shots/*.csv).
//
// That dataset has no licence, so it is never stored in this repository and
// never served by the public site. It stays on your own device: import the
// folder in the Pro library, or convert it with tools/pro-keypoints.mjs into
// a library file kept in the git-ignored pro-data/ folder.
//
// CSV format: one row per frame, columns <joint>_y,<joint>_x for 13 MoveNet
// joints (no eyes or ears) as 0..1 fractions of the player's crop, plus a
// "shot" column. Each file is about one second (30 frames) around the hit.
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

const SIZE = 480; // the crop is square, so x and y share one scale
const SCORE = 0.9; // the files keep no scores; weak frames were dropped at export
const FPS = 30; // broadcast footage, about one second per file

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
// ".../dataset/federer/shots/forehand_001.csv".
export function playerFromPath(path) {
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  const file = parts.pop() || '';
  const dirs = parts.filter((p) => !/^(shots|dataset)$/i.test(p));
  const known = [...dirs].reverse().find((d) => PRO_PLAYERS[d.toLowerCase()]);
  const folder = (known || dirs[dirs.length - 1] || '').toLowerCase();
  const info = PRO_PLAYERS[folder] || {
    name: folder ? folder.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Pro',
    hand: 'R', backhand: null,
  };
  return { folder, file, ...info };
}

// Map the dataset's label to a Stroke Match shot; null means skip it.
export function shotForLabel(label, player) {
  if (label === 'forehand') return 'forehand';
  if (label === 'serve') return 'serve';
  if (label === 'backhand') return player.backhand; // unknown backhand type: skip
  return null; // "neutral" is not a stroke
}

// Build one library reference from a CSV, or explain why it was skipped.
// Returns { ref } or { skip: 'reason' }.
export function refFromKeypointCsv(text, path, { createdAt = Date.now() } = {}) {
  const player = playerFromPath(path);
  const { frames, label } = parseKeypointCsv(text);
  const fileLabel = (player.file.match(/^([a-z]+)/i)?.[1] || '').toLowerCase();
  const kind = label || fileLabel;
  const shot = shotForLabel(kind, player);
  if (!shot) {
    return { skip: kind === 'neutral' ? 'Not a stroke (neutral)' : kind === 'backhand' ? 'Backhand type unknown for this player' : 'Unknown shot' };
  }
  const n = frames.length;
  if (n < 12) return { skip: 'Too few frames' };
  // The hit was marked by hand near the middle of the file; take the hitting
  // hand's fastest frame close to it as contact.
  const torso = A.torsoLength(frames);
  const v = A.speedSeries(frames, player.hand === 'L' ? 9 : 10, FPS, torso);
  const mid = Math.floor(n / 2);
  let contact = mid;
  for (let i = Math.max(2, mid - 6); i <= Math.min(n - 3, mid + 6); i++) if (v[i] > v[contact]) contact = i;
  const stroke = { frames, fps: FPS, contact };
  const view = 'behind';
  const an = A.analyzeStroke(stroke, { shot, hand: player.hand, view });
  if (an.legsHidden || an.armHidden) return { skip: 'Body not tracked well enough' };
  const name = player.file.replace(/\.[^.]+$/, '').replace(/^[a-z]+_?0*/i, '#');
  return {
    ref: {
      id: `ref_pro_${player.folder || 'pro'}_${player.file.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '_')}`,
      createdAt, shot, view, hand: player.hand,
      label: `${player.name} · ${SHOT_BY_ID[shot].name} ${name} · from behind`.slice(0, 80),
      fps: FPS, width: SIZE, height: SIZE, contact: an.events.contact,
      frames: frames.map((f) => f.map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, p[2]])),
      images: [],
      private: true,
      source: 'Pro keypoints from antoinekeller/tennis_shot_recognition (broadcast footage, no licence). Kept on this device only; not part of the public app.',
    },
  };
}

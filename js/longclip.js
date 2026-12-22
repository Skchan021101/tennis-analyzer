// Long clips (a whole drill or practice set) are tracked in two passes, so a
// 10-minute video doesn't take 20 minutes:
// 1. Scan: the fast pose model at SCAN.fps over the whole clip, only to find
//    where the swings are. Detection is lenient here; pass 2 checks each one.
// 2. Measure: the accurate model at full frame rate, only on a short window
//    around each swing (windows that overlap are merged).
//
// Pure functions only (no DOM), so they can be tested in Node.

export const LONG_CLIP = 30; // seconds of video: longer clips use two passes
export const MAX_CLIP = 20 * 60; // seconds of video

// 12 fps with these settings found all 42 swings of two synthetic practice
// sets made of starter strokes (side-on and from behind), with the measuring
// pass removing any false alarm; 10 fps missed 2 of 21 from behind. See
// tests/longclip.test.mjs.
export const SCAN = { fps: 12, sensitivity: 2.5, relative: 0.12 };
export const MEASURE_FPS = 30;
export const WINDOW_PAD = 0.25; // seconds added either side of a stroke window
export const MATCH_TOLERANCE = 0.5; // seconds between a scan hit and its measured contact
// At the scan's low frame rate a short, sharp hit can look slower than its
// take-back, so the scan reports the take-back. The real contact is then later.
export const MATCH_LATE = 0.85;

// How much of a stroke to measure, from the scan's guess of the shot. A serve
// or overhead needs a long lead-in (toss and trophy position); other strokes
// need much less, so their windows are shorter and the measuring pass faster.
// The scan told serves and overheads from other strokes in all 54 starter
// strokes tried (side-on, from behind and in front). When the guess is unsure
// and could be one, the long window is kept.
// shots: the shot list (shots.js); chosen: the shot picked by the coach, or
// 'auto'; guess: detectShot's answer for the scan.
export function strokeSpan(shots, chosen, guess) {
  const byId = (id) => shots.find((s) => s.id === id);
  if (chosen !== 'auto' && byId(chosen)) return { pre: byId(chosen).pre, post: byId(chosen).post };
  const overhead = (id) => !!byId(id) && byId(id).prep === 'trophy';
  const maybe = [guess?.shot, ...(guess && !guess.sure ? (guess.alternatives || []).map((a) => a.shot) : [])];
  const pool = maybe.some(overhead) ? shots : shots.filter((s) => !overhead(s.id));
  return { pre: Math.max(...pool.map((s) => s.pre)), post: Math.max(...pool.map((s) => s.post)) };
}

// Windows to measure, in clip seconds (slow motion already taken out).
// hits: contact times from the scan, or { t, pre, post } with each stroke's
// own span. pre/post: the span for plain times (see shots.js). Returns
// [{ start, end, hits: [times] }], sorted, merged where they overlap and kept
// within [0, duration].
export function planWindows(hits, { pre, post, pad = WINDOW_PAD, duration = Infinity } = {}) {
  const out = [];
  const list = hits.map((h) => (typeof h === 'number' ? { t: h, pre, post } : h)).sort((a, b) => a.t - b.t);
  for (const { t, pre: a, post: b } of list) {
    const start = Math.max(0, t - a - pad);
    const end = Math.min(duration, t + b + pad);
    const last = out[out.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.hits.push(t);
    } else out.push({ start, end, hits: [t] });
  }
  return out;
}

// Contacts measured in one window that belong to the scan's hits.
// detect(options) returns contact frame indices for this window's sequence;
// timeOf(i) gives a frame's clip time. A hit with no stroke found is looked
// for again with lenient settings; one that still has none was a false alarm.
export function confirmStrokes(hits, detect, timeOf, { tolerance = MATCH_TOLERANCE, late = MATCH_LATE, gap = 1.6 } = {}) {
  const match = (i, h) => timeOf(i) - h >= -tolerance && timeOf(i) - h <= late;
  const near = (i) => hits.some((h) => match(i, h));
  const kept = detect({}).filter(near);
  const covered = (h) => kept.some((i) => match(i, h));
  if (hits.some((h) => !covered(h))) {
    for (const i of detect({ sensitivity: 2.5, relative: 0.3 }).filter(near)) {
      if (kept.every((k) => Math.abs(timeOf(k) - timeOf(i)) >= gap)) kept.push(i);
    }
  }
  return kept.sort((a, b) => a - b);
}

// Seconds left, from how long the work so far took. null until there's
// enough to go on (a couple of seconds and a few percent done).
export function secondsLeft(elapsed, done, total) {
  if (!(total > 0) || done <= 0 || elapsed < 2 || done / total < 0.03) return null;
  return Math.max(0, (elapsed / done) * (total - done));
}

export function fmtLeft(s) {
  if (s == null) return 'working out the time left…';
  if (s < 45) return 'less than a minute left';
  const m = Math.round(s / 60);
  return m <= 1 ? 'about a minute left' : `about ${m} min left`;
}

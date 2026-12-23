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
// The scan is lenient: a stroke it misses is lost, a false alarm only costs a look.
// At 12 pictures a second a real hit can be fast in just two of them.
export const SCAN = { fps: 12, find: { sensitivity: 2.5, relative: 0.12, minFast: 2, seen: 0.2, body: 0.2 } };
export const SCAN_RATE = 4; // the scan plays the clip up to this many times faster
export const MEASURE_FPS = 30;
export const WINDOW_PAD = 0.25; // seconds added either side of a stroke window
export const MATCH_TOLERANCE = 0.5; // seconds between a scan hit and its measured contact
// At the scan's low frame rate a short, sharp hit can look slower than its
// take-back, so the scan reports the take-back. The real contact is then later.
export const MATCH_LATE = 0.85;
export const LOOK_ON = 0.9; // seconds measured after a window with no stroke in it
export const EDGE = 0.3; // seconds from a window's edge where a swing may be cut in half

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
// [{ start, end, pre, post, hits: [times] }], sorted, merged where they overlap
// and kept within [0, duration]; pre and post are the longest span in it.
export function planWindows(hits, { pre, post, pad = WINDOW_PAD, duration = Infinity } = {}) {
  const out = [];
  const list = hits.map((h) => (typeof h === 'number' ? { t: h, pre, post } : h)).sort((a, b) => a.t - b.t);
  for (const { t, pre: a, post: b } of list) {
    const start = Math.max(0, t - a - pad);
    const end = Math.min(duration, t + b + pad);
    const last = out[out.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.pre = Math.max(last.pre, a); last.post = Math.max(last.post, b);
      last.hits.push(t);
    } else out.push({ start, end, pre: a, post: b, hits: [t] });
  }
  return out;
}

// The strokes measured in one window. detect(options) returns contact frame
// indices for this window's sequence; timeOf(i) gives a frame's clip time.
// Every stroke well inside the window (start to end) counts: the scan can be
// more than half a second out, for instance on the follow-through. At its edges
// only one near a scan hit does, because the rest may be half a swing. A hit
// with no stroke found is looked for again with lenient settings; one that
// still has none was a false alarm.
export function confirmStrokes(hits, detect, timeOf, { start = Infinity, end = -Infinity, tolerance = MATCH_TOLERANCE, late = MATCH_LATE, gap = 1.6 } = {}) {
  const match = (i, h) => timeOf(i) - h >= -tolerance && timeOf(i) - h <= late;
  const near = (i) => hits.some((h) => match(i, h));
  const inside = (i) => timeOf(i) >= start + EDGE && timeOf(i) <= end - EDGE;
  const kept = detect({}).filter((i) => near(i) || inside(i));
  const covered = (h) => kept.some((i) => match(i, h));
  if (hits.some((h) => !covered(h))) {
    for (const i of detect({ sensitivity: 2.5, relative: 0.3 }).filter(near)) {
      if (kept.every((k) => Math.abs(timeOf(k) - timeOf(i)) >= gap)) kept.push(i);
    }
  }
  return kept.sort((a, b) => a - b);
}

// What is still to be measured around a window so that every stroke in it has
// its whole take-back and follow-through: [[from, to]], in clip seconds. With
// no stroke in it, the scan may have seen the take-back and the hit is still
// to come: a little further on.
export function missingAround(times, { start, end, pre, post }, duration = Infinity) {
  if (!times.length) return [[end, Math.min(duration, end + LOOK_ON)]].filter(([a, b]) => b - a > 0.1);
  const from = Math.max(0, Math.min(...times) - pre), to = Math.min(duration, Math.max(...times) + post);
  return [[from, start], [end, to]].filter(([a, b]) => b - a > 0.1);
}

// ---------- reading frames from a playing video ----------
// Which of the frames a playing video shows to measure, for one about every
// step seconds. Frames never fall exactly on a step, so one a little early
// counts too. The first is the one on screen at `from`, and sets the beat.
// own: the video's time between frames, when known.
export function framePicker(from, step) {
  const early = 0.25 * step;
  let next = null;
  return (t, own = null) => {
    if (next == null) {
      if (t <= from + 0.004 - (own || 0.005)) return false;
      next = t;
    }
    if (t < next - early) return false;
    while (next <= t + early) next += step;
    return true;
  };
}

// The video's own time between frames, from the steps seen while it played.
export function sourceStep(deltas) {
  if (!deltas.length) return null;
  return [...deltas].sort((a, b) => a - b)[deltas.length >> 1];
}

// Is playing the video quicker than jumping from frame to frame? Not when the
// jumps already keep up with the pose model, or with the fastest playback.
export function playPays({ jumpMs, modelMs, step, playRate }) {
  return jumpMs > 1.2 * Math.max(modelMs, (1000 * step) / playRate);
}

// Times still to be read after playing: gaps longer than the video's own frame
// rate explains, and whatever is left when playing stopped early.
// times: video times measured, in order. Returns [{ after: index of the frame
// just before (or null), times }].
export function missingTimes(times, { from, to, step, own = null }) {
  const unit = Math.max(step, own || 0), out = [];
  const between = (a, b, after, first) => {
    const list = [];
    for (let k = first; a + k * unit < b - 0.6 * unit; k++) list.push(a + k * unit);
    if (list.length) out.push({ after, times: list });
  };
  if (!times.length) between(from, Math.max(to + 0.6 * unit, from + unit), null, 0);
  else {
    if (times[0] - from > 1.6 * unit) between(from, times[0], null, 0);
    for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > 1.6 * unit) between(times[i - 1], times[i], i - 1, 1);
    if (to - times[times.length - 1] > 1.6 * unit) between(times[times.length - 1], to, times.length - 1, 1);
  }
  return out;
}

// ---------- time left ----------
export const GUESS_GAP = 5; // seconds between strokes, until the scan has found some

// Seconds step 2 should take, while step 1 is still running: from the strokes
// found so far, as if the rest of the clip has as many.
// frames: to measure for the strokes found; share: of the clip scanned;
// perFrame: seconds the accurate model and the video need for one frame.
export function measureGuess({ frames, share, len, perFrame, window = 2.3 }) {
  const usual = Math.min(len, (len / GUESS_GAP) * window) * MEASURE_FPS;
  if (!(share > 0.1)) return usual * perFrame;
  return (frames / Math.min(1, share)) * perFrame;
}

// One bar for the whole job. left: seconds still to go; it never goes back.
export function jobShare(elapsed, left, before = 0) {
  if (left == null) return before;
  return Math.max(before, Math.min(1, elapsed / Math.max(0.001, elapsed + left)));
}

// Seconds left, from how long the work so far took. null until there's
// enough to go on (a couple of seconds and a few percent done).
export function secondsLeft(elapsed, done, total) {
  if (!(total > 0) || done <= 0 || elapsed < 2 || done / total < 0.03) return null;
  return Math.max(0, (elapsed / done) * (total - done));
}

// The same from the pace of the last few seconds, for work whose pace changes:
// the first frames are slow while the model warms up, and a clip can switch
// from being jumped through to being played.
export function paceMeter(span = 8) {
  const marks = [];
  return (elapsed, done, total) => {
    marks.push([elapsed, done]);
    while (marks.length > 2 && elapsed - marks[1][0] >= span) marks.shift();
    const [t, d] = marks[0];
    if (!(total > 0) || elapsed - t < 2 || done <= d || done / total < 0.03) return null;
    return Math.max(0, ((elapsed - t) / (done - d)) * (total - done));
  };
}

export function fmtLeft(s) {
  if (s == null) return 'working out the time left…';
  if (s < 45) return 'less than a minute left';
  const m = Math.round(s / 60);
  return m <= 1 ? 'about a minute left' : `about ${m} min left`;
}

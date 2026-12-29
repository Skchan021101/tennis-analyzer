// Getting poses out of video: uploaded/recorded clips and the live camera.

import { buildSequence, speedSeries, torsoLength, bodyVisible, cutStroke } from './analysis.js';
import { findHits, LEAST, HIT_GAP, NET_FPS } from './strokenet.js';
import { shotConfig } from './shots.js';
import { MicListener, HEARD_WITHIN } from './sound.js';
import { framePicker, missingTimes, playPays, sourceStep } from './longclip.js';

const FRAME_MAX_DIM = 480;

// Longest reference clip accepted, in video seconds. Memory isn't the limit
// (only keypoints are kept per frame); processing time is, roughly 2-4
// minutes of tracking per minute of real-time video on a phone, as every frame
// of a reference clip is tracked. Clips analyzed on the Analyze page are
// tracked in two passes and may be longer (MAX_CLIP in longclip.js).
export const MAX_CLIP_SECONDS = 600;
export const MAX_CLIP_TEXT = '10 minutes';

// Processing and frame extraction share one <video>; run their seeks one
// at a time so a stroke can be opened while the rest of the clip is tracked.
const locks = new WeakMap();
function withVideo(video, fn) {
  const prev = locks.get(video) || Promise.resolve();
  const run = prev.then(fn, fn);
  locks.set(video, run.catch(() => {}));
  return run;
}

function waitFor(el, event, ms = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { cleanup(); reject(new Error(`Timed out waiting for ${event}`)); }, ms);
    const ok = () => { cleanup(); resolve(); };
    const bad = () => { cleanup(); reject(new Error('This video could not be read. Try an MP4 (H.264) or MOV file.')); };
    const cleanup = () => { clearTimeout(t); el.removeEventListener(event, ok); el.removeEventListener('error', bad); };
    el.addEventListener(event, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}

export async function openVideo(file) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = URL.createObjectURL(file);
  await waitFor(video, 'loadedmetadata', 15000);
  if (video.readyState < 2) await waitFor(video, 'loadeddata', 15000).catch(() => {});
  // iOS Safari only decodes frames after a play() call.
  try { await video.play(); video.pause(); } catch { /* autoplay refused; seeking still works elsewhere */ }
  return video;
}

// A time that is exactly a frame's own can land on the frame before it, so
// every seek aims a hair later.
const SEEK_NUDGE = 0.004;
async function seek(video, time) {
  const t = Math.min(time + SEEK_NUDGE, Math.max(0, video.duration - 0.001) || time);
  if (Math.abs(video.currentTime - t) < 1e-4 && video.readyState >= 2) return;
  const p = waitFor(video, 'seeked', 5000);
  video.currentTime = t;
  await p;
}

// Can a frame be lifted out of this video to be measured while the video moves
// on? It has to look exactly like the video itself: some browsers forget that
// a phone video was filmed on its side.
function canLift(video) {
  let frame = null;
  try {
    frame = new VideoFrame(video);
    if (frame.displayWidth !== video.videoWidth || frame.displayHeight !== video.videoHeight) return false;
    const [a, b] = [video, frame].map((src) => {
      const c = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }), ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(src, 0, 0, 32, 32);
      return ctx.getImageData(0, 0, 32, 32).data;
    });
    return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length < 3;
  } catch { return false; } finally { frame?.close(); }
}

// Play [from, to] and hand over the frames that are due, about one per step.
// Reading a video this way is several times faster than jumping to every
// frame, because the browser doesn't have to start over for each one.
// onFrame(time, frame) gets a VideoFrame to close. waiting(): frames not
// measured yet; playback slows down, and stops for a moment, when the pose
// model can't keep up. Resolves with the video's own time between frames.
// It may stop early (playback refused or stuck) or miss a frame: the caller
// reads what is missing by jumping to it.
const PLAY_QUEUE = 3, PLAY_QUEUE_MAX = 5, PLAY_STUCK = 2500;
async function playThrough(video, { from, to, step, maxRate, signal, onFrame, waiting }) {
  if (!video.requestVideoFrameCallback) return null;
  const due = framePicker(from, step);
  await seek(video, Math.max(0, from - 0.2));
  const deltas = [];
  let taken = -1;
  const take = () => { // the picture on screen now, with its own exact time
    if (waiting() >= PLAY_QUEUE_MAX) return;
    const frame = new VideoFrame(video), t = frame.timestamp / 1e6;
    if (t > taken && due(t, sourceStep(deltas))) { taken = t; onFrame(t, frame); } else frame.close();
  };
  if (from < 0.05) take(); // the first one is already there, so playing won't announce it
  let top = maxRate, rate = Math.min(maxRate, 2.5), held = false, last = null, heard = performance.now(), calm = heard, over = false;
  return new Promise((resolve) => {
    let handle = 0, timer = 0;
    const finish = () => {
      if (over) return;
      over = true;
      clearInterval(timer);
      video.cancelVideoFrameCallback(handle);
      video.removeEventListener('ended', finish);
      video.pause();
      video.playbackRate = 1;
      resolve(sourceStep(deltas));
    };
    const go = () => {
      held = false;
      heard = performance.now();
      video.playbackRate = rate;
      video.play().catch(() => { if (!held) finish(); });
    };
    const tick = (now, meta) => {
      if (over) return;
      const m = meta.mediaTime;
      heard = performance.now();
      if (last != null && m > last && deltas.length < 200) deltas.push(m - last);
      // Frames skipped by the browser: it can't show them this fast.
      if (last != null && m - last > 1.4 * Math.max(step, sourceStep(deltas) || 0) && rate > 1) top = rate = Math.max(1, rate * 0.8);
      last = m;
      if (m >= to || signal?.aborted) { finish(); return; }
      take();
      if (!held && waiting() >= PLAY_QUEUE) {
        held = true;
        rate = Math.max(0.5, rate * 0.8);
        calm = heard;
        video.pause();
      } else if (!held && heard - calm > 600 && waiting() <= 1 && rate < top) {
        rate = Math.min(top, rate * 1.25);
        calm = heard;
        video.playbackRate = rate;
      }
      handle = video.requestVideoFrameCallback(tick);
    };
    handle = video.requestVideoFrameCallback(tick);
    video.addEventListener('ended', finish);
    timer = setInterval(() => {
      if (signal?.aborted) finish();
      else if (document.hidden) { // no pictures are shown in the background: wait
        if (!held) { held = true; video.pause(); }
        heard = performance.now();
      } else if (held) { if (waiting() <= 1) go(); } else if (performance.now() - heard > PLAY_STUCK) finish();
    }, 15);
    go();
  });
}

const jumpCost = new WeakMap(); // video -> ms to jump to a frame, lately

// Run pose estimation over a whole clip, or over [start, end] of it (video
// seconds).
// timeScale: 1 for real-time video, 4 for 4x slow motion, etc.
// playRate: read the video by playing it, up to this many times faster, where
// that saves time. Above 1 a frame may be skipped, which is fine for finding
// strokes; use 1 to measure them.
// onProgress(done, total, partial): partial() is the result so far.
export async function processClip(video, estimator, { fps = 30, timeScale = 1, onProgress, signal, start = 0, end = Infinity, playRate = 1 } = {}) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) throw new Error('This video has no picture the browser can decode.');
  const duration = video.duration;
  const from = Math.max(0, Math.min(start, duration));
  const to = Math.min(duration, end);
  const step = timeScale / fps; // video seconds between samples
  const total = Math.max(1, Math.floor((to - from) / step));
  const speed = Math.min(4, playRate * timeScale);
  estimator.reset();
  let samples = [];
  const result = () => ({
    seq: buildSequence(samples, { fps, width: w, height: h }),
    width: w,
    height: h,
    samples, fps, timeScale,
    videoTime: (frameIndexInSeq) => (samples[0]?.t ?? 0) * timeScale + frameIndexInSeq * step,
    done: samples.length / total,
  });

  // Frames are measured in turn, so the next one can be read while the model
  // works on this one.
  let waiting = 0, turn = Promise.resolve(), failed = null;
  const measure = (vt, picture, before = null) => {
    waiting++;
    turn = turn.then(async () => {
      if (failed || signal?.aborted) return;
      before?.();
      samples.push({ t: vt / timeScale, kps: await estimator.estimate(picture, w, h) });
      onProgress?.(Math.min(total, samples.length), total, result);
    }).catch((e) => { failed ||= e; }).finally(() => { waiting--; if (picture !== video) picture.close(); });
  };
  const check = async () => {
    if (failed) throw failed;
    if (!signal?.aborted) return;
    await turn;
    const err = new DOMException('Cancelled', 'AbortError');
    samples.sort((a, b) => a.t - b.t);
    if (samples.length) err.partial = result(); // what was tracked before the stop
    throw err;
  };

  // Read frames by jumping to each one.
  let lift = false;
  const jump = async (times, before) => {
    let ms = 0;
    for (const [i, vt] of times.entries()) {
      await withVideo(video, async () => {
        const t0 = performance.now();
        await seek(video, vt);
        if (i > 1) ms += performance.now() - t0; // the first ones also start the decoder
        measure(vt, lift ? new VideoFrame(video) : video, i ? null : before);
        if (!lift) await turn; // the video has to stay on this frame meanwhile
      });
      if (waiting > 1) await turn;
      await check();
    }
    if (times.length >= 12) jumpCost.set(video, ms / (times.length - 2));
  };

  await check();
  let own = null;
  lift = await withVideo(video, async () => { await seek(video, from); return canLift(video); });
  if (lift) {
    // Playing only pays off when jumping is what holds things up. That depends
    // on the device and changes within a video, so the jumps are timed, a
    // second of video at a time.
    const second = Math.max(12, Math.ceil(1 / step));
    for (let k = 0; k < total;) {
      if (total - k > 15 && playPays({ jumpMs: jumpCost.get(video) || 0, modelMs: estimator.lastMs || 0, step, playRate: speed })) {
        own = await withVideo(video, () => playThrough(video, {
          from: from + k * step, to, step, signal, maxRate: speed, onFrame: measure, waiting: () => waiting,
        }).catch(() => null));
        break;
      }
      const n = Math.min(second, total - k), first = k;
      await jump(Array.from({ length: n }, (_, i) => from + (first + i) * step));
      k += n;
    }
    await turn;
    await check();
  }
  // Everything else is read by jumping to it.
  for (const { after, times } of missingTimes(samples.map((s) => s.t * timeScale), { from, to, step, own })) {
    // The player is looked for where they were just before.
    const near = after == null ? null : samples[after].kps;
    await jump(times, () => { estimator.crop = near && estimator.nextCrop(near, w, h); });
  }
  await turn;
  await check();
  samples = samples.sort((a, b) => a.t - b.t);
  return result();
}

// Neighbouring pieces of one clip, measured one after the other, as one result.
export function joinClips(parts) {
  const { fps, width, height, timeScale } = parts[0];
  const samples = [];
  for (const s of parts.flatMap((p) => p.samples).sort((a, b) => a.t - b.t)) {
    if (!samples.length || s.t - samples.at(-1).t > 0.5 / fps) samples.push(s); // not the same moment twice
  }
  return {
    seq: buildSequence(samples, { fps, width, height }), width, height, samples, fps, timeScale, done: 1,
    videoTime: (i) => (samples[0].t + i / fps) * timeScale,
  };
}

function frameCanvas(w, h, maxDim = FRAME_MAX_DIM) {
  const k = Math.min(1, maxDim / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  return c;
}

// Grab display frames for one stroke window: times are evenly spaced.
export async function extractFrames(video, times) {
  const c = frameCanvas(video.videoWidth, video.videoHeight);
  const ctx = c.getContext('2d');
  const grab = (src) => { ctx.drawImage(src, 0, 0, c.width, c.height); return createImageBitmap(c); };
  return withVideo(video, async () => {
    const out = new Array(times.length).fill(null), step = times[1] - times[0];
    // Played, when this video is slow to jump around in (see processClip).
    if (times.length > 15 && playPays({ jumpMs: jumpCost.get(video) || 0, modelMs: 0, step, playRate: 1 }) && canLift(video)) {
      const seen = []; // [time, picture]
      const own = await playThrough(video, {
        from: times[0], to: times[times.length - 1] + step, step, maxRate: 1, waiting: () => 0,
        onFrame: (t, frame) => { seen.push([t, grab(frame)]); frame.close(); },
      }).catch(() => null);
      const used = new Set();
      times.forEach((t, k) => {
        const hit = seen.filter(([at]) => at <= t + SEEK_NUDGE).pop();
        if (hit && t - hit[0] < 1.2 * Math.max(step, own || 0)) { out[k] = hit[1]; used.add(hit); }
      });
      for (const s of seen) if (!used.has(s)) s[1].then((b) => b.close(), () => {});
    }
    for (const [k, t] of times.entries()) {
      if (!out[k]) {
        await seek(video, Math.max(0, Math.min(video.duration - 0.001, t)));
        out[k] = await grab(video);
      }
    }
    return Promise.all(out);
  });
}

export async function bitmapsToBlobs(bitmaps, quality = 0.72) {
  if (!bitmaps?.length) return [];
  const c = document.createElement('canvas');
  c.width = bitmaps[0].width; c.height = bitmaps[0].height;
  const ctx = c.getContext('2d');
  const out = [];
  for (const b of bitmaps) {
    ctx.drawImage(b, 0, 0);
    out.push(await new Promise((r) => c.toBlob(r, 'image/jpeg', quality)));
  }
  return out;
}

export async function blobsToBitmaps(blobs) {
  return Promise.all((blobs || []).map((b) => createImageBitmap(b)));
}

// ---------- live camera ----------

const LOOK_EVERY = 0.2; // seconds between two looks for a stroke
const LOOK_SPAN = 4.2;  // seconds of movement the stroke finder reads
const LOOK_BACK = 0.7;  // seconds of follow-through it needs to see
const LOOK_FOR = 1.2;   // how much older than that a hit may be and still be called
const STILL = 1.5;      // hand speed (torso lengths/s) below which nobody hits a ball

// The stroke finder in its own worker, shared by every camera run. Where
// workers can't load modules (or in the tests) it runs in the page instead.
let finderWorker;
function finder() {
  if (finderWorker !== undefined) return finderWorker;
  finderWorker = null;
  try {
    if (typeof Worker === 'undefined') return null;
    const w = new Worker(new URL('./strokeworker.js', import.meta.url), { type: 'module' });
    const open = new Map();
    let n = 0;
    const fail = (e) => { finderWorker = null; w.terminate(); open.forEach((p) => p.reject(e)); open.clear(); };
    w.onmessage = ({ data }) => {
      const p = open.get(data.id);
      open.delete(data.id);
      if (data.error) p?.reject(new Error(data.error)); else p?.resolve(data.hits);
    };
    w.onerror = (e) => fail(new Error(e.message || 'The stroke finder stopped.'));
    finderWorker = { ask: (frames, opts) => new Promise((resolve, reject) => { open.set(++n, { resolve, reject }); w.postMessage({ id: n, frames, opts }); }) };
  } catch { finderWorker = null; }
  return finderWorker;
}

export class LiveSession extends EventTarget {
  constructor(video, overlay) {
    super();
    this.video = video;
    this.overlay = overlay;
    this.buffer = []; // {t, kps, bmp}
    this.keepSeconds = 5.5; // lead-in + confirmation window + margin
    this.running = false;
    this.detecting = true;
    this.lastContactT = -Infinity;
    this.facing = 'environment';
    this.fpsEstimate = 0;
    this.config = { hand: 'R', shot: 'forehand', sensitivity: 1, view: 'side' };
    this.retained = new Map(); // bitmap -> number of captured strokes using it
    this.mic = null;
    this.heard = []; // { t, strength } of the last few seconds
    this.lastLook = -Infinity; // when the stroke finder last ran
    this.looking = null; // the camera run whose answer is still awaited
    this.run = 0;
  }

  static supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  async start(estimator, facing = this.facing) {
    this.estimator = estimator;
    this.facing = facing;
    await this.openStream();
    this.running = true;
    this.estimator.reset();
    this.loop();
  }

  async openStream() {
    this.stopStream();
    const video = { facingMode: { ideal: this.facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
    // The microphone hears the ball. Phones' voice clean-up would remove
    // exactly that sound, so it's turned off. Without the microphone (refused,
    // or none) everything else still works.
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    try {
      if (this.noMic) throw new Error('no microphone');
      this.stream = await navigator.mediaDevices.getUserMedia({ audio, video });
    } catch {
      this.noMic = true; // don't ask again when the camera is switched
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
    }
    try { this.mic = this.stream.getAudioTracks().length ? new MicListener(this.stream) : null; } catch { this.mic = null; }
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    if (!this.video.videoWidth) await waitFor(this.video, 'loadeddata', 8000).catch(() => {});
  }

  async flip() {
    this.facing = this.facing === 'environment' ? 'user' : 'environment';
    this.clearBuffer();
    await this.openStream();
    this.estimator.reset();
  }

  stopStream() {
    this.mic?.close();
    this.mic = null;
    this.heard = [];
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  stop() {
    this.running = false;
    this.stopStream();
    this.clearBuffer();
  }

  clearBuffer() {
    this.run++; // an answer still on its way belongs to frames that are gone
    for (const s of this.buffer) if (!this.retained.has(s.bmp)) s.bmp?.close?.();
    this.buffer = [];
  }

  release(bitmaps) {
    for (const b of new Set(bitmaps || [])) {
      const n = (this.retained.get(b) || 0) - 1;
      if (n > 0) { this.retained.set(b, n); continue; }
      this.retained.delete(b);
      if (!this.buffer.some((s) => s.bmp === b)) b.close?.();
    }
  }

  loop() {
    const v = this.video;
    const next = () => {
      if (!this.running) return;
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => this.tick().finally(next));
      else requestAnimationFrame(() => this.tick().finally(next));
    };
    next();
  }

  async tick() {
    const v = this.video;
    const w = v.videoWidth, h = v.videoHeight;
    if (!w || !h || v.readyState < 2) return;
    if (!this.fc || this.fc.srcW !== w || this.fc.srcH !== h) {
      this.fc = frameCanvas(w, h, 360); // ~5 s of live frames stays near 50 MB
      this.fc.srcW = w; this.fc.srcH = h;
      this.fctx = this.fc.getContext('2d');
    }
    const t = performance.now() / 1000;
    const heard = this.mic?.poll() || [];
    this.heard = [...this.heard.filter((x) => x.t > t - 8), ...heard];
    let kps;
    try {
      kps = await this.estimator.estimate(v, w, h);
    } catch (e) {
      this.dispatchEvent(new CustomEvent('error', { detail: e }));
      return;
    }
    this.fctx.drawImage(v, 0, 0, this.fc.width, this.fc.height);
    const bmp = await createImageBitmap(this.fc);
    this.buffer.push({ t, kps, bmp });
    while (this.buffer.length && this.buffer[0].t < t - this.keepSeconds) {
      const old = this.buffer.shift();
      if (!this.retained.has(old.bmp)) old.bmp.close?.();
    }
    if (this.buffer.length > 5) {
      const span = this.buffer[this.buffer.length - 1].t - this.buffer[this.buffer.length - 6].t;
      if (span > 0) this.fpsEstimate = 5 / span;
    }
    this.dispatchEvent(new CustomEvent('frame', { detail: { t, kps, w, h, visible: bodyVisible(kps), heard } }));
    if (this.detecting) this.detect(t);
  }

  heardAt(t) { return this.heard.find((h) => Math.abs(h.t - t) <= HEARD_WITHIN) || null; }

  // Look for a finished stroke. The stroke finder needs to see the
  // follow-through, so a hit is called LOOK_BACK seconds after it.
  detect(now) {
    if (this.looking === this.run || now - this.lastLook < LOOK_EVERY) return;
    const cfg = shotConfig(this.config.shot);
    const wait = Math.max(cfg.post, LOOK_BACK);
    const win = this.buffer.filter((s) => s.t >= now - LOOK_SPAN);
    if (win.length < 8 || win[win.length - 1].t - win[0].t < wait + 0.5) return;
    this.lastLook = now;
    const seq = buildSequence(win, { fps: NET_FPS, width: this.video.videoWidth, height: this.video.videoHeight });
    const settled = (t) => t <= now - wait && t > now - wait - LOOK_FOR && t >= this.lastContactT + HIT_GAP;
    // Nothing moved fast enough to be a hit: don't trouble the finder.
    const torso = torsoLength(seq.frames);
    const v = speedSeries(seq.frames, this.config.hand === 'L' ? 9 : 10, NET_FPS, torso);
    if (!v.some((x, i) => x >= STILL && settled(seq.t0 + i / NET_FPS))) return;
    const run = this.run;
    const opts = { hand: this.config.hand, least: LEAST / this.config.sensitivity };
    const answer = (hits) => {
      if (run !== this.run) return; // the camera was stopped or turned round meanwhile
      for (const h of hits) {
        const tc = seq.t0 + h.i / NET_FPS;
        if (settled(tc) && bodyVisible(seq.frames[Math.round(h.i)]) && this.capture(tc, cfg)) break;
      }
    };
    const worker = finder();
    if (!worker) { answer(findHits(seq.frames, opts)); return; }
    this.looking = run;
    worker.ask(seq.frames, opts).then(answer, () => {}).finally(() => { if (this.looking === run) this.looking = null; });
  }

  // Cut the stroke with its contact at time tc out of the last few seconds.
  capture(tc, cfg) {
    const fps = 30;
    if (!this.buffer.length || tc - cfg.pre < this.buffer[0].t - 0.05) return false; // not enough lead-in recorded yet
    this.lastContactT = tc;

    // Build the stroke from the samples around contact.
    const raw = this.buffer.filter((s) => s.t >= tc - cfg.pre - 0.1 && s.t <= tc + cfg.post + 0.1);
    const full = buildSequence(raw, { fps, width: this.video.videoWidth, height: this.video.videoHeight });
    const contact = Math.round((tc - full.t0) * fps);
    const stroke = cutStroke(full, contact, this.config.shot);
    const bitmaps = stroke.frames.map((_, i) => {
      const t = stroke.t0 + i / fps;
      let bestS = raw[0];
      for (const s of raw) if (Math.abs(s.t - t) < Math.abs(bestS.t - t)) bestS = s;
      return bestS.bmp;
    });
    for (const b of new Set(bitmaps)) this.retained.set(b, (this.retained.get(b) || 0) + 1);
    this.dispatchEvent(new CustomEvent('stroke', { detail: { stroke, bitmaps, width: full.width, height: full.height, heard: !!this.heardAt(tc) } }));
    return true;
  }
}

export { cutStroke };

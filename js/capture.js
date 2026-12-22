// Getting poses out of video: uploaded/recorded clips and the live camera.

import { buildSequence, speedSeries, torsoLength, bodyVisible, cutStroke, strokeQuality, pickStrokes, MIN_STROKE_GAP, VIEW_SPEED } from './analysis.js';
import { shotConfig } from './shots.js';
import { MicListener, HEARD_WITHIN } from './sound.js';

const FRAME_MAX_DIM = 480;

// Longest reference clip accepted, in video seconds. Memory isn't the limit
// (only keypoints are kept per frame); processing time is, roughly 2-4
// minutes of tracking per minute of real-time video on a phone, as reference
// clips are tracked frame by frame. Clips analyzed on the Analyze page are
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

async function seek(video, t) {
  if (Math.abs(video.currentTime - t) < 1e-4 && video.readyState >= 2) return;
  const p = waitFor(video, 'seeked', 5000);
  video.currentTime = t;
  await p;
}

// Run pose estimation over a whole clip, or over [start, end] of it (video
// seconds).
// timeScale: 1 for real-time video, 4 for 4x slow motion, etc.
// onChunk(partial) is awaited after every chunkSeconds of real time with the
// result so far, so long clips can show strokes before they finish.
export async function processClip(video, estimator, { fps = 30, timeScale = 1, onProgress, onChunk, chunkSeconds = 60, signal, start = 0, end = Infinity } = {}) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) throw new Error('This video has no picture the browser can decode.');
  const duration = video.duration;
  const from = Math.max(0, Math.min(start, duration));
  const to = Math.min(duration, end);
  const step = timeScale / fps; // video seconds between samples
  const total = Math.max(1, Math.floor((to - from) / step));
  const chunk = Math.max(1, Math.round(chunkSeconds * fps));
  estimator.reset();
  const samples = [];
  const result = () => ({
    seq: buildSequence(samples, { fps, width: w, height: h }),
    width: w,
    height: h,
    videoTime: (frameIndexInSeq) => (samples[0]?.t ?? 0) * timeScale + frameIndexInSeq * step,
    done: samples.length / total,
  });
  for (let k = 0; k < total; k++) {
    if (signal?.aborted) {
      const err = new DOMException('Cancelled', 'AbortError');
      if (samples.length) err.partial = result(); // what was tracked before the stop
      throw err;
    }
    const vt = Math.min(duration - 0.001, from + k * step);
    const kps = await withVideo(video, async () => {
      await seek(video, vt);
      return estimator.estimate(video, w, h);
    });
    samples.push({ t: vt / timeScale, kps });
    onProgress?.(k + 1, total);
    if (onChunk && (k + 1) % chunk === 0 && k + 1 < total) await onChunk(result());
  }
  return result();
}

function frameCanvas(w, h, maxDim = FRAME_MAX_DIM) {
  const k = Math.min(1, maxDim / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  return c;
}

// Grab display frames for one stroke window.
export async function extractFrames(video, times) {
  const c = frameCanvas(video.videoWidth, video.videoHeight);
  const ctx = c.getContext('2d');
  return withVideo(video, async () => {
    const out = [];
    for (const t of times) {
      await seek(video, Math.max(0, Math.min(video.duration - 0.001, t)));
      ctx.drawImage(video, 0, 0, c.width, c.height);
      out.push(await createImageBitmap(c));
    }
    return out;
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
    this.recentPeaks = []; // hand-speed peaks of the last few strokes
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

  detect(now) {
    const cfg = shotConfig(this.config.shot);
    const fps = 30;
    // A swing is confirmed only once nothing later can replace it: a hit that
    // follows the preparation within MIN_STROKE_GAP takes its place.
    const look = Math.max(cfg.post, MIN_STROKE_GAP);
    const win = this.buffer.filter((s) => s.t >= now - (cfg.pre + look + 1.0));
    if (win.length < 8 || win[win.length - 1].t - win[0].t < cfg.post + 0.5) return;
    const seq = buildSequence(win, { fps, width: this.video.videoWidth, height: this.video.videoHeight });
    const torso = torsoLength(seq.frames);
    const wri = this.config.hand === 'L' ? 9 : 10;
    const v = speedSeries(seq.frames, wri, fps, torso);
    const tOf = (i) => seq.t0 + i / fps;
    const half = Math.round(0.35 * fps);
    // After a few swings, a stroke must also be at least 40% as fast as this
    // player's typical swing, which filters out slower in-between movements.
    let minSpeed = (cfg.minSpeed * (VIEW_SPEED[this.config.view] || 1)) / this.config.sensitivity;
    if (this.recentPeaks.length >= 3) {
      const sorted = [...this.recentPeaks].sort((x, y) => x - y);
      minSpeed = Math.max(minSpeed, (0.4 / this.config.sensitivity) * sorted[sorted.length >> 1]);
    }
    const cands = [];
    for (let i = 0; i < v.length; i++) {
      if (v[i] < minSpeed || !bodyVisible(seq.frames[i])) continue;
      let isMax = true;
      for (let k = Math.max(0, i - half); k <= Math.min(v.length - 1, i + half); k++) if (v[k] > v[i]) { isMax = false; break; }
      if (isMax && strokeQuality(seq, i, { hand: this.config.hand, torso, v }).ok) cands.push(i);
    }
    const picked = pickStrokes(cands, v, Math.round(MIN_STROKE_GAP * fps), fps);
    const isNew = (i) => tOf(i) > this.lastContactT + MIN_STROKE_GAP - 0.05;
    let best = picked.find((i) => tOf(i) <= now - look && isNew(i));
    // Hearing the ball at the hand's fastest moment settles it, so the stroke
    // is called as soon as its follow-through is in: about a second sooner.
    // Only for a swing about as fast as this player's others, so a bounce
    // heard during the take-back isn't taken for the hit.
    if (best == null && this.recentPeaks.length >= 3) {
      const typical = [...this.recentPeaks].sort((x, y) => x - y)[this.recentPeaks.length >> 1];
      best = picked.find((i) => tOf(i) <= now - cfg.post && isNew(i) && v[i] >= 0.75 * typical && this.heardAt(tOf(i)));
    }
    if (best == null) return;
    const tc = tOf(best);
    if (tc - cfg.pre < this.buffer[0].t - 0.05) return; // not enough lead-in recorded yet
    this.lastContactT = tc;
    this.recentPeaks.push(v[best]);
    if (this.recentPeaks.length > 7) this.recentPeaks.shift();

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
  }
}

export { cutStroke };

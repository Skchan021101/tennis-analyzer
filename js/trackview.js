// Tracked playback of an uploaded clip: the video with the player and the
// swing drawn on it, the call for each stroke, and the whole clip as a line of
// strokes. It looks like the live tracker (swingdraw.js). Everything is drawn on one canvas, so what the coach
// watches is exactly what can be saved as a video.

import { SwingTracker } from './tracker.js';
import { SwingTrace, drawFigure, drawRibbon, drawRing, BALL } from './swingdraw.js';
import { videoSupported, pickMime } from './coachvideo.js';

const W = 1080, CALL = 300, STRIP = 236, PAD = 48;
const DEEP = '#0a1440';
const CALLS = { none: ['#1672c4', '#1b2f86'], good: ['#1c7f4a', '#11593a'], work: ['#c4481f', '#93300f'] };
const shade = (ctx, y, h, [a, b]) => { const g = ctx.createLinearGradient(0, y, W * 0.35, y + h); g.addColorStop(0, a); g.addColorStop(1, b); return g; };
const BAR = { good: '#5fc992', work: '#ff9d78', none: '#7fa6c6' };
const FONT = '"Barlow", system-ui, sans-serif', COND = '"Barlow Condensed", "Arial Narrow", sans-serif';

// The poses of a clip as one track. seqs: [{ fps, t0, frames }], most accurate
// first (the measured windows, then the scan). Returns the pose at clip time t
// (seconds, slow motion taken out), or null where nothing was tracked.
export function poseTrack(seqs) {
  return (t) => {
    for (const { fps, t0, frames } of seqs) {
      const x = (t - t0) * fps;
      if (x < 0 || x > frames.length - 1) continue;
      const i = Math.floor(x), f = x - i, a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)];
      return a.map((p, j) => [p[0] + (b[j][0] - p[0]) * f, p[1] + (b[j][1] - p[1]) * f, Math.min(p[2], b[j][2])]);
    }
    return null;
  };
}

// Everything heard or seen, in time order: the player's strokes, and sounds
// that belong to none of them (the other player's hit, a feed or a bounce).
// strokes: [{ t, name, heard }]; hits: [{ t }].
export function timeline(strokes, hits = []) {
  const own = new Set(strokes.map((s) => s.heard).filter((t) => t != null));
  const out = strokes.map((s, i) => ({ ...s, verdict: s.kind, kind: 'stroke', n: i + 1 }));
  for (const h of hits) if (!own.has(h.t) && !strokes.some((s) => Math.abs(s.t - h.t) < 0.1)) out.push({ t: h.t, kind: 'other' });
  return out.sort((a, b) => a.t - b.t);
}

// What to show at time t: strokes so far, the latest event and the time since
// the event before it.
export function callAt(events, t) {
  let last = null, prev = null, count = 0;
  for (const e of events) {
    if (e.t > t) break;
    prev = last; last = e;
    if (e.kind === 'stroke') count = e.n;
  }
  return { count, last, gap: last && prev ? last.t - prev.t : null };
}

export class TrackView {
  // data: { video, timeScale, pose, sound, hand, view, title, strokes() }
  // strokes() is read on every frame, so corrections show straight away:
  // [{ t, name, kind: 'good' | 'work' | 'none', cue, speed, heard }].
  constructor(canvas, data) {
    this.canvas = canvas;
    this.data = data;
    this.ctx = canvas.getContext('2d');
    const v = data.video;
    this.videoH = Math.round(Math.min(W * 1.15, (W * v.videoHeight) / v.videoWidth));
    canvas.width = W;
    canvas.height = this.videoH + CALL + STRIP;
    this.duration = v.duration / data.timeScale;
    this.tracker = new SwingTracker();
    this.trace = new SwingTrace();
    this.lastT = null;
  }

  get time() { return this.data.video.currentTime / this.data.timeScale; }

  draw() {
    const t = this.time;
    const events = timeline(this.data.strokes(), this.data.sound?.hits);
    this.picture(t, events);
    this.call(callAt(events.filter((e) => e.kind === 'stroke'), t), t);
    this.strip(t, events);
  }

  picture(t, events) {
    const { ctx, data } = this, v = data.video;
    const k = Math.min(W / v.videoWidth, this.videoH / v.videoHeight);
    const w = v.videoWidth * k, h = v.videoHeight * k, x0 = (W - w) / 2, y0 = (this.videoH - h) / 2;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, this.videoH); ctx.clip();
    ctx.fillStyle = DEEP; ctx.fillRect(0, 0, W, this.videoH);
    if (v.readyState >= 2) ctx.drawImage(v, x0, y0, w, h);
    const raw = data.pose(t);
    // A jump in time (seek, loop) starts the tracking afresh, with the second
    // before it, so the swing is on screen wherever the clip is stopped.
    const place = (kps) => kps.map((p) => [x0 + p[0] * k, y0 + p[1] * k, p[2]]);
    const step = (at, kps) => {
      this.reading = this.tracker.update(at, kps, data, W, this.videoH);
      const p = kps[data.hand === 'L' ? 9 : 10];
      this.trace.add(at, p[2] >= 0.2 ? [p[0], p[1]] : null, this.reading, events.filter((e) => e.kind === 'stroke' && e.t <= at).map((e) => e.t));
    };
    if (this.lastT == null || t < this.lastT || t - this.lastT > 0.5) {
      this.tracker.reset(); this.trace.reset();
      for (let at = Math.max(0, t - 1.5); at < t - 0.01; at += 1 / 30) { const q = data.pose(at); if (q) step(at, place(q)); }
    }
    if (raw) {
      const kps = place(raw), u = Math.max(w, h) / 200;
      if (t !== this.lastT) step(t, kps);
      drawRing(ctx, kps, this.reading?.phase, u);
      drawFigure(ctx, kps, data.hand, u);
      drawRibbon(ctx, this.trace.shown(t), u);
    }
    this.lastT = t;
    ctx.restore();
  }

  // The last stroke, called in the same colours as live.
  call({ last }, t) {
    const { ctx } = this, y = this.videoH;
    const fresh = last && t - last.t < 6;
    ctx.fillStyle = shade(ctx, y, CALL, CALLS[last?.verdict] || CALLS.none);
    ctx.fillRect(0, y, W, CALL);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, y, W, 10);
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = fresh || !last ? 1 : 0.7;
    const name = last ? last.name : this.data.title;
    let size = 170;
    ctx.font = `700 ${size}px ${COND}`;
    size = Math.min(size, (size * (W - 2 * PAD)) / ctx.measureText(name).width);
    ctx.font = `700 ${size}px ${COND}`;
    ctx.fillText(name, PAD, y + 40 + size * 0.78);
    ctx.font = `600 66px ${COND}`;
    ctx.fillText(fit(ctx, last ? last.cue : 'Each stroke is called here as it is hit', W - 2 * PAD), PAD, y + CALL - 34);
    ctx.globalAlpha = 1;
  }

  // The whole clip as one line: a bar per stroke at its time (height: hand
  // speed), ticks for other hits that were heard, and where the video is.
  strip(t, events) {
    const { ctx } = this, y = this.videoH + CALL, base = y + 150;
    ctx.fillStyle = shade(ctx, y, STRIP, ['#14296f', DEEP]); ctx.fillRect(0, y, W, STRIP);
    const px = (s) => PAD + (s / Math.max(0.1, this.duration)) * (W - 2 * PAD);
    const strokes = events.filter((e) => e.kind === 'stroke');
    const top = Math.max(1, ...strokes.map((e) => e.speed || 0));
    const wide = Math.max(8, Math.min(30, ((W - 2 * PAD) / Math.max(1, strokes.length)) * 0.55));
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    for (const e of events) if (e.kind === 'other') ctx.fillRect(px(e.t) - 2, base - 18, 4, 18);
    for (const e of strokes) {
      const h = 24 + (86 * (e.speed || 0)) / top;
      ctx.globalAlpha = e.t <= t ? 1 : 0.4;
      ctx.fillStyle = BAR[e.verdict] || BAR.none;
      ctx.fillRect(px(e.t) - wide / 2, base - h, wide, h);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff'; ctx.fillRect(PAD, base, W - 2 * PAD, 5);
    ctx.fillStyle = BALL;
    ctx.beginPath(); ctx.arc(px(Math.min(t, this.duration)), base + 2.5, 15, 0, 2 * Math.PI); ctx.fill();
    ctx.font = `500 34px ${FONT}`; ctx.fillStyle = '#fff';
    const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const done = strokes.filter((e) => e.t <= t).length;
    ctx.fillText(fit(ctx, `${this.data.title}, ${done} of ${strokes.length} ${strokes.length === 1 ? 'stroke' : 'strokes'}`, W - 2 * PAD - 220), PAD, base + 62);
    ctx.textAlign = 'right';
    ctx.fillText(`${clock(t)} / ${clock(this.duration)}`, W - PAD, base + 62);
    ctx.textAlign = 'left';
  }
}

function fit(ctx, text, max) {
  let s = String(text);
  if (ctx.measureText(s).width <= max) return s;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

// Record the canvas (and the clip's sound) while the video plays from where it
// is, for up to maxSeconds. audio: a MediaStream with the clip's sound, or null.
export async function recordTrack(view, { audio = null, maxSeconds = 60, onProgress, signal } = {}) {
  if (!videoSupported()) throw new Error('This browser cannot record video. Try Safari on iPhone or Chrome.');
  const v = view.data.video, start = v.currentTime;
  const len = Math.min(maxSeconds, (v.duration - start) / (v.playbackRate || 1));
  const stream = view.canvas.captureStream(30);
  audio?.getAudioTracks().forEach((t) => stream.addTrack(t));
  // Formats named without an audio codec let the browser choose one.
  const mime = pickMime((t) => (!audio || !t.includes('codecs')) && MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 6_000_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const stopped = new Promise((r) => { rec.onstop = r; });
  try {
    await v.play();
    rec.start(500);
    const t0 = performance.now();
    await new Promise((resolve, reject) => {
      const tick = () => {
        if (signal?.aborted) { reject(new DOMException('Cancelled', 'AbortError')); return; }
        const t = (performance.now() - t0) / 1000;
        onProgress?.(Math.min(1, t / len), len);
        if (t >= len || v.ended) resolve(); else setTimeout(tick, 100);
      };
      tick();
    });
  } finally {
    v.pause();
    if (rec.state !== 'inactive') rec.stop();
    stream.getVideoTracks().forEach((t) => t.stop());
  }
  await stopped;
  return new Blob(chunks, { type: (rec.mimeType || mime || 'video/webm').split(';')[0] });
}

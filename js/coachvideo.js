// Coach video: one analysed stroke rendered as a short video to send to a
// student. Title card, the stroke at real speed, again at quarter speed
// with a pause at contact (what's working and the fix), then a summary card.
// Drawn onto a canvas and recorded with MediaRecorder, so it works in the
// browser with no server: MP4 where the browser can (Safari, newer Chrome),
// otherwise WebM.

import { anchors, indexFromU, uFromIndex } from './analysis.js';
import { drawSide, SIDE_COLORS } from './viewer.js';

export const VIDEO_W = 1280, VIDEO_H = 720;
const FONT = '"Barlow", system-ui, sans-serif';
const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';
const INK = '#ffffff', MUTED = 'rgba(255,255,255,0.72)', BG = '#0a2350', BAR = '#124a8c';
const GOOD = '#7edba6', FIX = '#ff9d78';

export function videoSupported() {
  return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined'
    && typeof HTMLCanvasElement.prototype.captureStream === 'function';
}

// The best recording format this browser offers: MP4 plays everywhere a
// student might open it, so it comes first.
export function pickMime(isSupported = (t) => MediaRecorder.isTypeSupported(t)) {
  const list = ['video/mp4;codecs=avc1.42E01F', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return list.find((t) => { try { return isSupported(t); } catch { return false; } }) || '';
}
export const extFor = (mime) => (mime.startsWith('video/mp4') ? 'mp4' : 'webm');

// The video's timeline, in seconds. Positions are frame indices of the
// master side (the reference when there is one, as in the viewer).
export function videoPlan({ n, contact, fps }, { title = 1.8, slow = 0.25, hold = 3.5, end = 5.5 } = {}) {
  const last = Math.max(1, n - 1);
  const c = Math.max(0, Math.min(last, contact));
  const segs = [
    { kind: 'title', dur: title },
    { kind: 'play', from: 0, to: last, rate: 1, label: 'Real speed' },
    { kind: 'play', from: 0, to: c, rate: slow, label: `${slow === 0.25 ? '¼' : slow} speed` },
    { kind: 'hold', at: c, dur: hold, label: 'At contact' },
    { kind: 'play', from: c, to: last, rate: slow, label: `${slow === 0.25 ? '¼' : slow} speed` },
    { kind: 'end', dur: end },
  ];
  let t = 0;
  for (const s of segs) {
    if (s.kind === 'play') s.dur = (s.to - s.from) / fps / s.rate;
    s.start = t;
    t += s.dur;
  }
  return { segs: segs.filter((s) => s.dur > 0), total: t };
}

// Which segment and master frame position a moment of the video shows.
export function frameAt(plan, t) {
  const seg = plan.segs.find((s) => t < s.start + s.dur) || plan.segs[plan.segs.length - 1];
  const k = Math.max(0, Math.min(1, (t - seg.start) / (seg.dur || 1)));
  const pos = seg.kind === 'play' ? seg.from + (seg.to - seg.from) * k
    : seg.kind === 'hold' ? seg.at
      : seg.kind === 'title' ? 0 : null;
  return { seg, pos };
}

function wrap(ctx, text, maxW) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const tryLine = line ? `${line} ${w}` : w;
    if (ctx.measureText(tryLine).width > maxW && line) { lines.push(line); line = w; } else line = tryLine;
  }
  if (line) lines.push(line);
  return lines;
}

// Behind the words of the title and the summary: dark enough to read on.
function card(ctx) {
  const g = ctx.createLinearGradient(0, 0, VIDEO_W, VIDEO_H * 0.8);
  g.addColorStop(0, '#1350a6'); g.addColorStop(0.5, '#1d2f88'); g.addColorStop(1, '#101a50');
  ctx.fillStyle = g; ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// A list of items, each with a coloured mark, wrapped to maxW. Returns the y
// below the last line.
function bullets(ctx, items, x, y, maxW, { mark, color, size = 26, gap = 10, maxLines = 99 }) {
  ctx.font = `500 ${size}px ${FONT}`;
  let used = 0;
  for (const text of items) {
    const lines = wrap(ctx, text, maxW - size * 1.3);
    if (used + lines.length > maxLines) break;
    ctx.fillStyle = color;
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.fillText(mark, x, y + size);
    ctx.font = `500 ${size}px ${FONT}`;
    ctx.fillStyle = INK;
    lines.forEach((l, i) => ctx.fillText(l, x + size * 1.3, y + size + i * size * 1.25));
    y += lines.length * size * 1.25 + gap;
    used += lines.length;
  }
  return y;
}

// data: { student, ref, phases, title, subtitle, scoreText, works: [text],
// tips: [text], brand }. Sides are the viewer's ({ analysis, frames, width,
// height, images?, label }).
export function makeRenderer(data) {
  const { student, ref, phases } = data;
  const master = ref || student;
  const aM = anchors(master.analysis.events), aS = anchors(student.analysis.events), aR = ref ? anchors(ref.analysis.events) : null;
  const fps = master.analysis.fps / (master.analysis.timeScale || 1);
  const plan = videoPlan({ n: master.frames.length, contact: master.analysis.events.contact, fps });
  const HEAD = 78, FOOT = 118, GAP = 12;
  const panelH = VIDEO_H - HEAD - FOOT - GAP;
  const panelW = ref ? (VIDEO_W - 3 * GAP) / 2 : VIDEO_W - 2 * GAP;
  const mk = () => { const c = document.createElement('canvas'); c.width = Math.round(panelW); c.height = Math.round(panelH); return c; };
  const panels = { student: mk(), ref: ref ? mk() : null };

  const header = (ctx) => {
    ctx.fillStyle = BAR; ctx.fillRect(0, 0, VIDEO_W, HEAD);
    ctx.fillStyle = INK; ctx.font = `700 34px ${COND}`;
    ctx.fillText(data.title, 24, 50);
    if (data.scoreText) {
      ctx.font = `700 28px ${COND}`;
      const w = ctx.measureText(data.scoreText).width + 32;
      ctx.fillStyle = data.scoreColor || '#17548c';
      roundRect(ctx, VIDEO_W - w - 20, 17, w, 44, 22); ctx.fill();
      ctx.fillStyle = INK; ctx.fillText(data.scoreText, VIDEO_W - w - 4, 49);
    }
  };
  const brand = (ctx, y) => {
    ctx.font = `500 18px ${FONT}`; ctx.fillStyle = MUTED;
    const t = data.brand || 'Stroke Match';
    ctx.fillText(t, VIDEO_W - ctx.measureText(t).width - 24, y);
  };
  const caption = (ctx, x, y, label, color) => {
    ctx.font = `600 20px ${FONT}`;
    const maxW = panelW - 54;
    if (ctx.measureText(label).width > maxW) {
      while (label.length > 1 && ctx.measureText(`${label}…`).width > maxW) label = label.slice(0, -1);
      label = `${label.trimEnd()}…`;
    }
    const w = ctx.measureText(label).width + 34;
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; roundRect(ctx, x, y, w, 32, 16); ctx.fill();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x + 16, y + 16, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = INK; ctx.fillText(label, x + 28, y + 23);
  };

  function drawStroke(ctx, pos, seg) {
    const u = uFromIndex(aM, pos);
    const s = ref ? indexFromU(aS, u) : pos;
    drawSide(panels.student, student, s, SIDE_COLORS.student, { phases });
    ctx.drawImage(panels.student, GAP, HEAD + GAP);
    caption(ctx, GAP + 10, HEAD + GAP + panelH - 44, student.label || 'Student', SIDE_COLORS.student);
    if (ref) {
      drawSide(panels.ref, ref, pos, SIDE_COLORS.ref, { phases });
      ctx.drawImage(panels.ref, 2 * GAP + panelW, HEAD + GAP);
      caption(ctx, 2 * GAP + panelW + 10, HEAD + GAP + panelH - 44, ref.label || 'Reference', SIDE_COLORS.ref);
    }
    // Footer: speed, or what to look at during the pause at contact.
    const fy = VIDEO_H - FOOT;
    ctx.fillStyle = BAR; ctx.fillRect(0, fy, VIDEO_W, FOOT);
    if (seg.kind === 'hold') {
      const colW = (VIDEO_W - 72) / 2;
      let x = 24;
      if (data.works[0]) { bullets(ctx, [data.works[0]], x, fy + 12, colW, { mark: '✓', color: GOOD, size: 22, maxLines: 3 }); x += colW + 24; }
      if (data.tips[0]) bullets(ctx, [data.tips[0]], x, fy + 12, data.works[0] ? colW : VIDEO_W - 48, { mark: '→', color: FIX, size: 22, maxLines: 3 });
    } else {
      ctx.font = `700 30px ${COND}`; ctx.fillStyle = INK;
      ctx.fillText(seg.label || '', 24, fy + 48);
      ctx.font = `500 20px ${FONT}`; ctx.fillStyle = MUTED;
      ctx.fillText(data.subtitle || '', 24, fy + 82);
      brand(ctx, fy + 82);
    }
  }

  function drawTitle(ctx) {
    card(ctx);
    ctx.fillStyle = INK; ctx.font = `700 72px ${COND}`;
    ctx.fillText(data.title, 80, 300);
    ctx.font = `500 30px ${FONT}`; ctx.fillStyle = MUTED;
    wrap(ctx, data.subtitle || '', VIDEO_W - 160).slice(0, 2).forEach((l, i) => ctx.fillText(l, 80, 360 + i * 40));
    if (data.scoreText) {
      ctx.font = `700 44px ${COND}`;
      const w = ctx.measureText(data.scoreText).width + 52;
      ctx.fillStyle = data.scoreColor || '#17548c'; roundRect(ctx, 80, 424, w, 66, 33); ctx.fill();
      ctx.fillStyle = INK; ctx.fillText(data.scoreText, 106, 472);
    }
    brand(ctx, VIDEO_H - 40);
  }

  function drawEnd(ctx) {
    card(ctx);
    let y = 70;
    const colW = VIDEO_W - 160;
    if (data.works.length) {
      ctx.font = `700 34px ${COND}`; ctx.fillStyle = GOOD; ctx.fillText("WHAT'S WORKING", 80, y + 34);
      y = bullets(ctx, data.works.slice(0, 2), 80, y + 50, colW, { mark: '✓', color: GOOD, size: 26, maxLines: 4 }) + 18;
    }
    ctx.font = `700 34px ${COND}`; ctx.fillStyle = FIX; ctx.fillText('WORK ON', 80, y + 34);
    const tips = data.tips.length ? data.tips.slice(0, 3) : ['Keep it up: every checkpoint was on target.'];
    bullets(ctx, tips, 80, y + 50, colW, { mark: '→', color: FIX, size: 26, maxLines: 7 });
    brand(ctx, VIDEO_H - 36);
  }

  function draw(ctx, t) {
    const { seg, pos } = frameAt(plan, t);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
    if (seg.kind === 'title') drawTitle(ctx);
    else if (seg.kind === 'end') drawEnd(ctx);
    else { header(ctx); drawStroke(ctx, pos, seg); }
  }
  return { plan, draw };
}

// Record the video on `canvas` (shown to the coach as a live preview while it
// records, which also keeps browsers drawing it). Resolves to a Blob.
export async function recordCoachVideo(canvas, data, { onProgress, signal } = {}) {
  if (!videoSupported()) throw new Error('This browser cannot record video. Try Safari on iPhone or Chrome.');
  canvas.width = VIDEO_W; canvas.height = VIDEO_H;
  const ctx = canvas.getContext('2d');
  const { plan, draw } = makeRenderer(data);
  const mime = pickMime();
  const stream = canvas.captureStream(30);
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 5_000_000 } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });
  draw(ctx, 0);
  rec.start(500);
  const t0 = performance.now();
  await new Promise((resolve, reject) => {
    const tick = () => {
      if (signal?.aborted) { reject(new DOMException('Cancelled', 'AbortError')); return; }
      const t = (performance.now() - t0) / 1000;
      draw(ctx, Math.min(t, plan.total));
      onProgress?.(Math.min(1, t / plan.total), plan.total);
      if (t >= plan.total + 0.2) resolve();
      // Timers keep running if the screen dims; animation frames may not.
      else setTimeout(tick, 1000 / 30);
    };
    tick();
  }).finally(() => { if (rec.state !== 'inactive') rec.stop(); stream.getTracks().forEach((tr) => tr.stop()); });
  await stopped;
  const type = (rec.mimeType || mime || 'video/webm').split(';')[0];
  return new Blob(chunks, { type });
}

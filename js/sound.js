// Hearing the ball: a racquet hit is a short, sharp crack that stands out from
// the background, rises within a few milliseconds and dies away quickly.
// Works on a whole clip's sound track and on the live microphone. The sound
// is only measured, never kept or sent anywhere.
//
// HitListener and the functions below it are pure (no DOM), so they can be
// tested in Node; decodeSound and MicListener need a browser.

const HOP = 0.005; // seconds per energy reading
const BACKGROUND = 0.8; // seconds of sound the hit has to stand out from
const RISE = 3; // hops: louder than this long before
const DECAY = 24; // hops: must have died away by then
export const HIT = { over: 14, rise: 9, decay: 6, gap: 0.18, floor: -75 }; // dB, dB, dB, s, dB
export const ENV_RATE = 100; // waveform points per second
export const HEARD_WITHIN = 0.12; // live: seconds between a swing's peak and its sound
// In a clip the hand's fastest moment can be further from the hit; a bounce
// comes at least about 0.2 s before it.
export const MATCH_WITHIN = 0.2;

// Streaming detector: push samples as they arrive; hits come out about
// DECAY × HOP = 0.12 s later.
export class HitListener {
  constructor(sampleRate, t0 = 0) {
    this.sr = sampleRate;
    this.hop = Math.max(1, Math.round(sampleRate * HOP));
    this.t0 = t0;
    this.count = 0; // hops finished
    this.db = []; // recent hop loudness, dB; db[0] is hop `first`
    this.first = 0;
    this.acc = 0; this.n = 0;
    this.lastHit = -Infinity;
    this.env = []; // peak level per 1 / ENV_RATE s
    this.envMax = 0; this.envN = 0; this.envHop = sampleRate / ENV_RATE;
    // Second-order high-pass at 1 kHz: drops wind, footsteps and most of a voice.
    const w = (2 * Math.PI * Math.min(1000, sampleRate / 4)) / sampleRate, c = Math.cos(w), a = Math.sin(w) / Math.SQRT2;
    this.b0 = (1 + c) / 2 / (1 + a); this.b1 = -(1 + c) / (1 + a);
    this.a1 = (-2 * c) / (1 + a); this.a2 = (1 - a) / (1 + a);
    this.z1 = 0; this.z2 = 0;
  }

  push(samples) {
    const hits = [];
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const m = x < 0 ? -x : x;
      if (m > this.envMax) this.envMax = m;
      if (++this.envN >= this.envHop) { this.env.push(this.envMax); this.envMax = 0; this.envN -= this.envHop; }
      const y = this.b0 * x + this.z1;
      this.z1 = this.b1 * x - this.a1 * y + this.z2;
      this.z2 = this.b0 * x - this.a2 * y;
      this.acc += y * y;
      if (++this.n === this.hop) {
        this.db.push(10 * Math.log10(this.acc / this.hop + 1e-12));
        this.acc = 0; this.n = 0; this.count++;
        const h = this.check();
        if (h) hits.push(h);
      }
    }
    return hits;
  }

  check() {
    const keep = Math.round(BACKGROUND / HOP) + DECAY + 1;
    if (this.db.length > keep) { this.db.shift(); this.first++; }
    const i = this.db.length - 1 - DECAY; // the hop being judged
    if (i < 20) return null;
    const v = this.db[i];
    if (v < HIT.floor || v - this.db[i - RISE] < HIT.rise) return null;
    for (let k = i - RISE; k <= i + RISE; k++) if (this.db[k] > v || (this.db[k] === v && k < i)) return null;
    const before = this.db.slice(0, i - RISE).sort((a, b) => a - b);
    const over = v - before[before.length >> 1];
    if (over < HIT.over) return null;
    const after = this.db.slice(i + DECAY - 6, i + DECAY + 1);
    if (v - after.reduce((a, b) => a + b, 0) / after.length < HIT.decay) return null; // a voice or a whistle goes on
    const t = this.t0 + (this.first + i + 0.5) * this.hop / this.sr;
    if (t - this.lastHit < HIT.gap) return null;
    this.lastHit = t;
    return { t, strength: over };
  }
}

// A whole sound track: { rate, env, hits: [{ t, strength }] }.
export function analyzeSound(samples, sampleRate) {
  const l = new HitListener(sampleRate);
  const hits = l.push(samples);
  hits.push(...l.push(new Float32Array(Math.ceil(sampleRate * HOP * (DECAY + 1))))); // a hit at the very end
  return { rate: ENV_RATE, env: Float32Array.from(l.env), hits };
}

// Which sound belongs to which stroke. times: contact times from the hand's
// speed. Returns, per stroke, the hit closest to it within `within`, or null.
// A sound is used once; the closest pair wins.
export function matchHits(times, hits, within = MATCH_WITHIN) {
  const out = times.map(() => null);
  const pairs = [];
  times.forEach((t, i) => hits.forEach((h) => { const d = Math.abs(h.t - t); if (d <= within) pairs.push({ i, h, d }); }));
  const used = new Set();
  for (const { i, h } of pairs.sort((a, b) => a.d - b.d)) {
    if (out[i] || used.has(h)) continue;
    out[i] = h; used.add(h);
  }
  return out;
}

// ---------- browser only ----------
const MAX_BYTES = 300e6; // decoding needs the whole file in memory

// The sound track of a video file, or null when it has none (or the browser
// can't read it): everything else still works without sound.
export async function decodeSound(file) {
  const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Ctx || !file || file.size > MAX_BYTES) return null;
  try {
    const buf = await new Ctx(1, 1, 16000).decodeAudioData(await file.arrayBuffer());
    const x = buf.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < x.length; i++) if (x[i] > peak) peak = x[i];
    return peak > 1e-4 ? analyzeSound(x, buf.sampleRate) : null;
  } catch { return null; }
}

// The live microphone. poll() on every camera frame returns the new hits, with
// times on the performance.now() clock (seconds).
export class MicListener {
  constructor(stream) {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    this.ctx = new Ctx();
    this.src = this.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    this.node = this.ctx.createAnalyser();
    this.node.fftSize = 16384; // about 0.35 s, longer than a slow camera frame
    this.src.connect(this.node);
    this.ctx.resume?.().catch(() => {});
    this.buf = new Float32Array(this.node.fftSize);
    this.listener = null;
    this.last = 0;
    this.offset = 0;
  }

  poll() {
    if (this.ctx.state !== 'running') return [];
    const at = this.ctx.currentTime, sr = this.ctx.sampleRate;
    const wanted = this.listener ? Math.round((at - this.last) * sr) : 0;
    if (!this.listener || wanted > this.buf.length) { // first time, or a long pause: start afresh
      this.listener = new HitListener(sr, at);
      this.last = at;
      this.offset = performance.now() / 1000 - at;
      return [];
    }
    if (wanted <= 0) return [];
    this.node.getFloatTimeDomainData(this.buf);
    this.last = at;
    const hits = this.listener.push(this.buf.subarray(this.buf.length - wanted));
    const env = this.listener.env;
    if (env.length > 20 * ENV_RATE) env.splice(0, env.length - 10 * ENV_RATE);
    return hits.map((h) => ({ ...h, t: h.t + this.offset }));
  }

  close() { this.src.disconnect(); this.ctx.close().catch(() => {}); }
}

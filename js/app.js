import { SHOTS, SHOT_BY_ID, VIEWS, AUTO, METRICS, shotFromName } from './shots.js';
import * as A from './analysis.js';
import { createEstimator } from './pose.js';
import { openVideo, processClip, extractFrames, MAX_CLIP_SECONDS, MAX_CLIP_TEXT, bitmapsToBlobs, blobsToBitmaps, LiveSession } from './capture.js';
import * as store from './store.js';
import { StrokeViewer } from './viewer.js';
import { makeDemoSamples, DEMO_SIZE } from './demo.js';
import { isKeypointCsv, refsFromKeypointFiles, clipTiming, TIMING_KEYS } from './prokeypoints.js';
import { summarizeSession, planFrames, SESSION_LIMITS, sessionRecord, progressByShot, GOOD } from './session.js';
import { videoSupported, recordCoachVideo, extFor } from './coachvideo.js';
import { aggregateFindings } from './report.js';
import { LONG_CLIP, MAX_CLIP, SCAN, MEASURE_FPS, strokeSpan, planWindows, confirmStrokes, secondsLeft, fmtLeft } from './longclip.js';

const APP_VERSION = 'Version 12 · session progress, coach video and player report';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const viewName = (id) => VIEWS.find((v) => v.id === id)?.name || id;
const fmtTime = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const fmtClock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fmtDate = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// ---------- preferences (per device) ----------
const PREF_KEY = 'stroke-match-prefs';
const prefs = (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; } })();
const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } };

const state = {
  shot: SHOT_BY_ID[prefs.shot] ? prefs.shot : 'auto', // 'auto' = detect the shot type
  hand: prefs.hand === 'L' ? 'L' : 'R',
  view: VIEWS.some((v) => v.id === prefs.view) ? prefs.view : 'side',
  student: prefs.student || '',
  refs: [],
  sessions: [],
  current: null,
  clip: null,
  liveStrokes: [],
  liveTally: {},
  live: null,
  refBitmaps: new Map(),
  busy: null,
};

// ---------- pose models ----------
const estimators = {};
async function getEstimator(kind, onStatus) {
  if (!estimators[kind]) {
    onStatus?.(kind === 'thunder' ? 'Loading the accurate pose model (12 MB, first time only)…' : 'Loading the fast pose model…');
    estimators[kind] = createEstimator(kind).catch((e) => { delete estimators[kind]; throw e; });
  }
  return estimators[kind];
}

// ---------- messages & progress ----------
function showMessage(el, text, kind = '') {
  el.textContent = text;
  el.className = `message ${kind}`;
  el.hidden = !text;
}
function setProgress(prefix, text, frac) {
  $(`${prefix}progress`).hidden = false;
  $(`${prefix}progress-text`).textContent = text;
  $(`${prefix}progress-fill`).style.width = `${Math.round((frac || 0) * 100)}%`;
}
const hideProgress = (prefix) => { $(`${prefix}progress`).hidden = true; };

// ---------- tabs ----------
function route() {
  const tab = (location.hash || '#analyze').slice(1);
  const valid = ['analyze', 'library', 'history'].includes(tab) ? tab : 'analyze';
  for (const t of ['analyze', 'library', 'history']) $(`view-${t}`).hidden = t !== valid;
  document.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === valid) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (valid === 'library') renderLibrary();
  if (valid === 'history') renderHistory();
  if (valid === 'analyze') viewer.resize();
}
window.addEventListener('hashchange', route);

// ---------- setup form ----------
function buildSetup() {
  $('shot-chips').innerHTML = [AUTO, ...SHOTS].map((s) => `
    <label class="chip${s.id === 'auto' ? ' chip-auto' : ''}"><input type="radio" name="shot" value="${s.id}" ${s.id === state.shot ? 'checked' : ''}>${esc(s.name)}</label>`).join('');
  const viewOpts = VIEWS.map((v) => `<option value="${v.id}">${v.name}</option>`).join('');
  $('view-select').innerHTML = viewOpts;
  $('view-select').value = state.view;
  $('ref-view').innerHTML = viewOpts;
  $('ref-shot').innerHTML = [AUTO, ...SHOTS].map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  $('ref-shot').value = 'auto';
  $(`hand-${state.hand.toLowerCase()}`).checked = true;
  $('student-name').value = state.student;

  $('shot-chips').addEventListener('change', (e) => {
    state.shot = e.target.value; prefs.shot = state.shot; savePrefs();
    if (state.live) state.live.config.shot = state.shot;
    const c = state.current;
    // Picking a shot also corrects the one on screen; Auto goes back to the detected one.
    if (c && c.source !== 'demo') setCurrentShot(state.shot === 'auto' ? c.detected.shot : state.shot);
    else refreshSetup();
  });
  document.querySelectorAll('input[name="hand"]').forEach((r) => r.addEventListener('change', () => {
    state.hand = r.value; prefs.hand = state.hand; savePrefs();
    if (state.live) state.live.config.hand = state.hand;
    const c = state.current;
    rescoreSession();
    if (c && c.source !== 'demo') {
      c.detected = A.detectShot(c.full.stroke, { hand: state.hand, view: state.view });
      setCurrentShot(state.shot === 'auto' && !c.manualShot ? c.detected.shot : c.shot);
    }
  }));
  $('view-select').addEventListener('change', (e) => {
    state.view = e.target.value; prefs.view = state.view; savePrefs();
    if (state.live) state.live.config.view = state.view;
    // The shot recogniser depends on the camera angle, so re-check the stroke on screen.
    const c = state.current;
    rescoreSession();
    if (c && c.source !== 'demo') {
      c.detected = A.detectShot(c.full.stroke, { hand: state.hand, view: state.view });
      setCurrentShot(state.shot === 'auto' && !c.manualShot ? c.detected.shot : c.shot);
    } else refreshSetup();
  });
  $('ref-select').addEventListener('change', (e) => {
    const shot = effectiveShot();
    if (shot) prefs.refByShot = { ...(prefs.refByShot || {}), [shot]: e.target.value || 'none' };
    savePrefs();
    if (state.current) state.current.vs = null; // choosing a reference leaves the best-vs-weakest view
    rescoreSession({ redetect: false });
    renderCurrent();
  });
  $('student-name').addEventListener('input', (e) => { state.student = e.target.value.trim(); prefs.student = state.student; savePrefs(); });
  $('setup').addEventListener('submit', (e) => e.preventDefault());
}

function refsForShot(shot) { return state.refs.filter((r) => r.shot === shot).sort((a, b) => b.createdAt - a.createdAt); }

const BEST = '__best';

function selectedRef() {
  const id = $('ref-select').value;
  return id && id !== BEST ? state.refs.find((r) => r.id === id) || null : null;
}

// References a stroke can be compared with: same shot, and the same camera
// angle when the library has any from that angle.
function candidateRefs(shot) {
  const refs = refsForShot(shot);
  const same = refs.filter((r) => r.view === state.view);
  return same.length ? same : refs;
}

// The reference most similar to this stroke.
function closestRef(analysis, shot) {
  let best = null;
  for (const ref of candidateRefs(shot)) {
    const cmp = A.compareStrokes(analysis, refAnalysis(ref));
    if (cmp.score != null && (!best || cmp.score > best.score)) best = { ref, score: cmp.score };
  }
  return best?.ref || null;
}

// The reference a stroke of this shot is scored against: the one chosen for
// the shot (as the reference menu picks it), or the closest match.
function refForShot(analysis, shot) {
  const refs = refsForShot(shot);
  const pref = prefs.refByShot?.[shot];
  if (pref === 'none') return null;
  const chosen = pref && pref !== BEST ? refs.find((r) => r.id === pref) : null;
  if (chosen) return chosen;
  return refs.length > 1 ? closestRef(analysis, shot) : refs[0] || null;
}

// The session entry (live or clip stroke) a result belongs to, if any.
const sessionEntry = (c) => (c ? state.liveStrokes.find((x) => x.current === c) || null : null);

// Score a session stroke without showing it, for the session review.
function scoreEntry(e) {
  const c = e.current;
  if (!c) return;
  const ref = refForShot(c.analysis, c.shot);
  const res = A.evaluate(c.analysis.metrics, ref ? refAnalysis(ref).metrics : null, c.shot, 'the reference', state.view);
  const cmp = ref ? A.compareStrokes(c.analysis, refAnalysis(ref)) : null;
  e.score = cmp?.score ?? null;
  e.onTarget = res.onTarget;
  e.rated = res.rated;
  e.shot = c.shot;
}

// After the hand, camera angle or references change: check every stroke of
// the session again (the one on screen is redone by renderCurrent).
function rescoreSession({ redetect = true } = {}) {
  for (const e of state.liveStrokes) {
    const c = e.current;
    if (!c || c === state.current) continue;
    if (redetect) {
      c.detected = A.detectShot(c.full.stroke, { hand: state.hand, view: state.view });
      applyShot(c, state.shot === 'auto' && !c.manualShot ? c.detected.shot : c.shot);
    }
    scoreEntry(e);
  }
  renderSessionReview();
  if (state.liveStrokes.length) renderLiveChips(state.liveStrokes.findIndex((e) => e.current && e.current === state.current));
}

// The shot being worked on: the one on screen, else the chosen one (null
// while auto-detecting with nothing captured yet).
function effectiveShot() {
  const c = state.current;
  if (c && c.source !== 'demo') return c.shot;
  return state.shot === 'auto' ? null : state.shot;
}

function refreshSetup() {
  const shot = effectiveShot();
  const cfg = shot ? SHOT_BY_ID[shot] : AUTO;
  $('film-tip').innerHTML = state.shot === 'auto' && !shot
    ? `<strong>Filming any shot:</strong> ${esc(AUTO.film)} The shot type is detected for each swing.`
    : `<strong>Filming ${esc(cfg.name.toLowerCase())}:</strong> ${esc(cfg.film)}`;
  if (state.view !== 'side') {
    $('film-tip').innerHTML += state.view === 'front'
      ? ' <strong>Front camera:</strong> shot recognition is less reliable from the front (about 66% right, against 83% side-on) and elbow, knee and contact-in-front checks are hidden. Side-on gives the most complete analysis.'
      : ' <strong>Behind camera:</strong> shot recognition works about as well as side-on, but elbow, knee and contact-in-front checks need a side-on camera.';
  }
  const sel = $('ref-select');
  if (!shot) {
    sel.innerHTML = '<option value="">Matched to each detected shot</option>';
    sel.disabled = true;
  } else sel.disabled = false;
  const names = new Set(state.sessions.map((s) => s.student).filter(Boolean));
  $('student-list').innerHTML = [...names].sort().map((n) => `<option value="${esc(n)}"></option>`).join('');
  if (!shot) return;
  const refs = refsForShot(shot);
  const nBest = candidateRefs(shot).length;
  sel.innerHTML = (refs.length > 1 ? `<option value="${BEST}">Closest match of ${nBest} ${nBest === 1 ? 'reference' : 'references'}${nBest < refs.length ? ` (${viewName(state.view).toLowerCase()})` : ''}</option>` : '')
    + refs.map((r) => `<option value="${r.id}">${esc(r.label)} · ${viewName(r.view)}${r.view !== state.view ? ' (different angle)' : ''}</option>`).join('')
    + `<option value="">${refs.length ? 'Guide ranges only (no reference)' : `No ${esc(cfg.name.toLowerCase())} reference yet: guide ranges`}</option>`;
  const pref = prefs.refByShot?.[shot];
  if (pref === 'none') sel.value = '';
  else if (pref === BEST && refs.length > 1) sel.value = BEST;
  else if (pref && refs.some((r) => r.id === pref)) sel.value = pref;
  else if (refs.length > 1) sel.value = BEST;
  else sel.value = refs[0]?.id || '';
}

// ---------- reference helpers ----------
const refAnalyses = new Map();
function refAnalysis(ref) {
  if (!refAnalyses.has(ref.id)) {
    const an = A.analyzeStroke({ frames: ref.frames, fps: ref.fps, contact: ref.contact }, { shot: ref.shot, hand: ref.hand, view: ref.view });
    if (ref.clipCount > 1) {
      // An average of many clips: its skeleton swings slower than any real
      // stroke, so speed and timing come from the clips themselves.
      const timing = ref.timing || averageTiming(ref);
      for (const k of TIMING_KEYS) an.metrics[k] = timing?.[k] ?? null;
    }
    // The broadcast pro clips were tracked by another pose model on small,
    // motion-blurred frames, which loses the hand at its fastest, so their
    // hand speed reads low: don't rate the student's hand speed against it.
    if (ref.id?.startsWith('ref_pro_')) an.metrics.wristSpeed = null;
    // A slow-motion clip of unknown speed: timing could be off by 2× either way.
    if (ref.timingUnknown) for (const k of TIMING_KEYS) an.metrics[k] = null;
    refAnalyses.set(ref.id, an);
  }
  return refAnalyses.get(ref.id);
}

// Averages saved before they kept their timing: measure the same player's
// single clips if they are in the library, otherwise leave speed and timing
// unrated rather than compare against a misleading value.
function averageTiming(ref) {
  // Older clips have no player field: their label starts with the name.
  const who = (r) => r.player || (r.id?.startsWith('ref_pro_') ? r.label.split(' · ')[0] : null);
  const clips = state.refs.filter((r) => r.shot === ref.shot && !(r.clipCount > 1) && who(r) && who(r) === who(ref));
  if (clips.length < 3) return null;
  return clipTiming(clips.map((r) => A.analyzeStroke({ frames: r.frames, fps: r.fps, contact: r.contact }, { shot: r.shot, hand: r.hand, view: r.view }).metrics));
}

function refSide(ref) {
  return { analysis: refAnalysis(ref), frames: ref.frames, width: ref.width, height: ref.height, images: state.refBitmaps.get(ref.id) || null, label: ref.label, ref };
}

// Decoded frames are large, so only the last few references keep them.
async function loadRefBitmaps(ref) {
  if (!ref?.images?.length) return;
  if (state.refBitmaps.has(ref.id)) {
    const v = state.refBitmaps.get(ref.id);
    state.refBitmaps.delete(ref.id); state.refBitmaps.set(ref.id, v); // most recent last
    return;
  }
  try { state.refBitmaps.set(ref.id, await blobsToBitmaps(ref.images)); } catch { state.refBitmaps.set(ref.id, null); }
  while (state.refBitmaps.size > 3) {
    const [oldId, bmps] = state.refBitmaps.entries().next().value;
    state.refBitmaps.delete(oldId);
    bmps?.forEach((b) => b.close?.());
  }
}

async function reloadData() {
  state.refs = await store.getAll('refs');
  state.sessions = await store.getAll('sessions');
  refreshSetup();
  rescoreSession({ redetect: false });
}

// ---------- current result ----------
const viewer = new StrokeViewer($('viewer'));

function setCurrent(cur) {
  state.current = cur;
  renderCurrent();
}

function analyzeCurrent() {
  const c = state.current;
  if (!c || c.source === 'demo') return;
  c.analysis = A.analyzeStroke(c.stroke, { shot: c.shot, hand: state.hand, view: state.view });
}

// A captured stroke keeps its full capture window, so it can be re-cut when
// the shot type changes (a serve needs more lead-in than a volley).
function buildCurrent(source, full, images, width, height, extra = {}) {
  const c = { source, createdAt: Date.now(), full: { stroke: full, images }, width, height, ...extra };
  c.detected = A.detectShot(full, { hand: state.hand, view: state.view });
  applyShot(c, state.shot === 'auto' ? c.detected.shot : state.shot);
  return c;
}

function applyShot(c, shot) {
  c.shot = shot;
  const { range, stroke } = A.recut(c.full.stroke, shot);
  c.stroke = stroke;
  c.images = c.full.images ? c.full.images.slice(range[0], range[1] + 1) : null;
  c.analysis = A.analyzeStroke(c.stroke, { shot, hand: state.hand, view: state.view });
}

function setCurrentShot(shot) {
  const c = state.current;
  if (!c || c.source === 'demo') return;
  applyShot(c, shot);
  renderCurrent();
}

$('shot-pick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]');
  const c = state.current;
  if (!b || !c) return;
  c.manualShot = true; // corrected by hand: stop asking for this stroke
  c.vs = null;
  setCurrentShot(b.dataset.pick);
  const entry = state.liveStrokes.find((x) => x.current === c);
  if (entry) {
    if (entry.tallied && state.liveTally[entry.tallied]) state.liveTally[entry.tallied]--;
    state.liveTally[c.shot] = (state.liveTally[c.shot] || 0) + 1;
    entry.tallied = c.shot;
    renderTally();
    renderLiveChips(state.liveStrokes.indexOf(entry));
  }
});

async function renderCurrent() {
  const c = state.current;
  if (videoFor && videoFor !== c) { closeVideo(); videoFor = null; }
  if (!c) { $('result').hidden = true; return; }
  const isDemo = c.source === 'demo';
  const shotId = isDemo ? 'forehand' : c.shot;
  const cfg = SHOT_BY_ID[shotId];
  refreshSetup();
  let refData = null;
  if (isDemo) refData = c.demoRef;
  else {
    const best = $('ref-select').value === BEST;
    const ref = best ? closestRef(c.analysis, c.shot) : selectedRef();
    if (ref) {
      await loadRefBitmaps(ref);
      refData = refSide(ref);
      if (best) refData.label = `${ref.label} (closest of ${candidateRefs(c.shot).length})`;
    }
    c.refUsed = ref || null;
    // Session review: compare with this student's own best stroke instead.
    if (c.vs) {
      refData = { analysis: c.vs.analysis, frames: c.vs.stroke.frames, width: c.vs.width, height: c.vs.height, images: c.vs.images, label: c.vsLabel };
      c.refUsed = null;
    }
  }
  const studentLabel = isDemo ? 'Demo student' : (c.student || state.student || 'Student');
  const studentSide = { analysis: c.analysis, frames: c.stroke.frames, width: c.width, height: c.height, images: c.images, label: studentLabel };

  $('result').hidden = false;
  $('example-note').hidden = !isDemo;
  // A stroke opened from history is already saved.
  $('save-session').hidden = isDemo || c.source === 'history';
  $('keep-video-row').hidden = isDemo || c.source === 'history' || !c.full?.images?.length;
  $('save-as-ref').hidden = isDemo;
  $('discard-stroke').hidden = !sessionEntry(c);
  $('save-ref-form').hidden = true;
  document.querySelector('.result .contact-adjust').hidden = isDemo;

  // Tips say "the reference"; the full reference name is shown in the heading.
  const evalRes = A.evaluate(c.analysis.metrics, refData?.analysis.metrics || null, shotId, isDemo ? 'the demo pro' : c.vs ? 'their best stroke' : 'the reference', isDemo ? 'side' : state.view);
  let cmp = refData ? A.compareStrokes(c.analysis, refData.analysis) : null;
  if (cmp && cmp.score == null) cmp = null; // nothing comparable was tracked
  c.evaluation = evalRes;
  c.comparison = cmp;

  // Score
  const ring = $('score-ring'), num = $('score-num');
  if (cmp) {
    ring.style.setProperty('--p', cmp.score);
    ring.style.setProperty('--ring', cmp.score >= 75 ? 'var(--good)' : cmp.score >= 55 ? 'var(--close)' : 'var(--work)');
    num.textContent = String(cmp.score);
    num.className = 'score-num';
    ring.setAttribute('aria-label', `Match score ${cmp.score} out of 100`);
  } else {
    const p = evalRes.rated ? Math.round((100 * evalRes.onTarget) / evalRes.rated) : 0;
    ring.style.setProperty('--p', p);
    ring.style.setProperty('--ring', 'var(--court)');
    num.textContent = `${evalRes.onTarget}/${evalRes.rated}`;
    num.className = 'score-num small';
    ring.setAttribute('aria-label', `${evalRes.onTarget} of ${evalRes.rated} checkpoints on target`);
  }
  const auto = !isDemo && state.shot === 'auto' && !c.manualShot; // not after a manual fix or for a saved stroke
  const when = c.source === 'history' ? fmtDate(c.createdAt) : c.clipAt != null ? `${fmtTime(c.clipAt)} into the clip` : new Date(c.createdAt).toLocaleTimeString(undefined, { timeStyle: 'short' });
  $('result-eyebrow').textContent = `${studentLabel} · ${c.source === 'live' ? 'Live' : isDemo ? 'Example' : c.source === 'history' ? 'Saved' : 'Clip'} · ${when}${auto ? ' · Shot detected automatically' : ''}`;
  $('result-title').textContent = cfg.name;
  let sub = cmp ? `Match with ${refData.label}` : `Checked against guide ranges. Add a ${cfg.name.toLowerCase()} reference in the Pro library for a match score.`;
  // When the recogniser isn't sure, offer its two best guesses as one-tap fixes.
  const pick = $('shot-pick');
  const unsure = auto && !c.manualShot && !c.detected.sure;
  pick.hidden = !unsure;
  if (unsure) {
    pick.innerHTML = `<span>Not sure which shot this is:</span>${c.detected.alternatives.map((a) => `<button type="button" class="chip" data-pick="${a.shot}" aria-pressed="${a.shot === c.shot}">${esc(SHOT_BY_ID[a.shot].name)}</button>`).join('')}<span class="pick-hint">or choose any shot above</span>`;
  }
  if (c.analysis.handSwapped) sub += ` · The hitting arm looked like the ${c.analysis.hand === 'L' ? 'left' : 'right'} one; check the "Plays" setting.`;
  if (!isDemo && c.analysis.legsHidden) sub += ' · The legs weren\'t clearly in view, so the knee and stance checks were skipped. Move the camera back so the whole body is in frame.';
  if (!isDemo && c.analysis.armHidden) sub += ' · The hitting arm was hard to track, so arm checks may be missing. Try better light or a faster frame rate.';
  $('result-sub').textContent = sub;

  const pb = $('phase-bars');
  if (cmp) {
    pb.hidden = false;
    pb.innerHTML = [['prep', cfg.phases[0]], ['contact', cfg.phases[1]], ['finish', cfg.phases[2]]].map(([k, name]) => {
      const v = cmp.phases[k];
      const col = v >= 75 ? 'var(--good)' : v >= 55 ? 'var(--close)' : 'var(--work)';
      return `<dt>${esc(name)}</dt><dd><div class="track"><div class="fill" style="width:${v ?? 0}%;background:${col}"></div></div></dd><dd class="num">${v ?? '–'}</dd>`;
    }).join('');
  } else pb.hidden = true;

  // What's working, then what to fix
  $('works').innerHTML = evalRes.strengths.map((t) => `<li><span>${esc(t.text)}</span></li>`).join('');
  $('works-box').hidden = !evalRes.strengths.length;
  $('tips').innerHTML = evalRes.tips.length
    ? evalRes.tips.map((t) => `<li><span>${esc(t.text)}</span></li>`).join('')
    : `<li class="good"><span>${evalRes.rated ? 'All checkpoints are within range of ' + esc(refData ? refData.label : 'the guide ranges') + '. Use the overlay to fine-tune the swing shape.' : 'No checkpoints could be measured. Make sure the whole body is visible.'}</span></li>`;

  // Checkpoints
  $('target-col').textContent = refData ? 'Reference' : 'Guide';
  $('cp-view-note').textContent = !isDemo && state.view !== 'side'
    ? `Elbow and knee angles, contact in front, trunk lean and take-back are hidden: they need a side-on camera.` : '';
  const statusText = { good: 'On target', close: 'Close', work: 'Work on', none: '–' };
  document.querySelector('#checkpoints tbody').innerHTML = evalRes.rows.map((r) => `
    <tr>
      <td>${esc(r.label)}<span class="cp-help">${esc(r.help)}</span></td>
      <td>${esc(r.studentText)}</td>
      <td>${esc(r.targetText)}</td>
      <td><span class="status ${r.status}">${statusText[r.status]}</span></td>
    </tr>`).join('');

  viewer.setData({ student: studentSide, ref: refData, phases: cfg.phases });

  // Remember how each session stroke scored, for the session review. Not while
  // it is compared with the student's own best, which isn't a match with a pro.
  const entry = !c.vs && sessionEntry(c);
  if (entry) {
    entry.score = cmp?.score ?? null; entry.onTarget = evalRes.onTarget; entry.rated = evalRes.rated; entry.shot = c.shot;
    renderSessionReview();
  }
}

// ---------- demo ----------
function showDemo() {
  const mk = (kind) => {
    const seq = A.buildSequence(makeDemoSamples(kind), { fps: 30, ...DEMO_SIZE });
    const contact = A.detectStrokes(seq, { hand: 'R', shot: 'forehand' })[0];
    const stroke = A.cutStroke(seq, contact, 'forehand');
    return { stroke, analysis: A.analyzeStroke(stroke, { shot: 'forehand', hand: 'R' }) };
  };
  const pro = mk('pro'), stu = mk('student');
  setCurrent({
    source: 'demo', createdAt: Date.now(), stroke: stu.stroke, analysis: stu.analysis, images: null, ...DEMO_SIZE,
    demoRef: { analysis: pro.analysis, frames: pro.stroke.frames, ...DEMO_SIZE, images: null, label: 'Demo pro' },
  });
}

// ---------- contact adjust ----------
function nudgeContact(delta) {
  const c = state.current;
  if (!c || c.source === 'demo') return;
  const full = c.full.stroke;
  const at = full.contact + (c.analysis.events.contact - c.stroke.contact) + delta;
  c.full.stroke = { ...full, contact: Math.max(1, Math.min(full.frames.length - 2, at)) };
  applyShot(c, c.shot);
  renderCurrent().then(() => viewer.jumpTo('contact'));
}
$('contact-prev').addEventListener('click', () => nudgeContact(-1));
$('toggle-help').addEventListener('click', (e) => {
  const on = $('checkpoints').classList.toggle('show-help');
  e.currentTarget.setAttribute('aria-pressed', String(on));
  e.currentTarget.textContent = on ? 'Hide explanations' : 'Explain';
});
$('contact-next').addEventListener('click', () => nudgeContact(1));
$('contact-show').addEventListener('click', () => viewer.jumpTo('contact'));

// ---------- clip analysis ----------
// Every stroke found in a clip joins the session list (the same one the live
// camera fills), so a whole practice set gets a session review: every stroke
// with its shot and score, best and weakest per shot, and wrong ones removed
// or corrected. Clips longer than LONG_CLIP are tracked in two passes (see
// longclip.js) so a long set doesn't take hours.
let clipAbort = null;
$('progress-cancel').addEventListener('click', () => clipAbort?.abort());

// Cancel keeps the strokes measured so far.
// Stop a clip that is still being tracked: another clip, the camera or a saved
// stroke replaces it. The session already on screen stays until then.
function dropClip() {
  clipAbort?.abort();
  clipAbort = null;
}

async function analyzeClipFile(file) {
  stopLive();
  dropClip();
  showMessage($('analyze-message'), '');
  const abort = new AbortController();
  clipAbort = abort;
  const signal = abort.signal;
  const active = () => clipAbort === abort; // false once replaced by another clip, the camera or a saved stroke
  const timeScale = +$('slowmo').value || 1;
  // Tracking a long clip takes minutes: keep the screen on meanwhile.
  let wake = null;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; }
  let video = null;
  $('progress-hint').hidden = true;
  try {
    setProgress('', 'Opening the clip…', 0);
    video = await openVideo(file);
    if (video.duration > MAX_CLIP) throw new Error(`That clip is ${Math.round(video.duration / 60)} minutes long. Clips up to ${MAX_CLIP / 60} minutes can be analyzed: trim it or split it into parts.`);
    const opts = { hand: state.hand, shot: state.shot, view: state.view };
    const long = video.duration / timeScale > LONG_CLIP;
    const found = long ? await trackLongClip(video, timeScale, opts, signal) : await trackShortClip(video, timeScale, opts, signal);
    if (!active()) { URL.revokeObjectURL(video.src); return; }
    clipAbort = null;
    hideProgress('');
    releaseCurrent(); // a clip starts a new session
    state.current = null;
    state.clip = { video, duration: video.duration / timeScale, long };
    video = null; // kept for the session's frames
    if (found.stopped) showMessage($('analyze-message'), `Stopped: ${found.strokes.length === 1 ? '1 stroke was' : `${found.strokes.length} strokes were`} measured before you stopped.`, 'ok');
    if (!found.strokes.length) {
      $('result').hidden = true;
      $('stroke-strip').hidden = true;
      if (!found.stopped) showMessage($('analyze-message'), 'No swing was found in this clip. Check that the whole body is in the frame, the "Plays" setting matches the student, and the clip includes the full stroke.', 'error');
      return;
    }
    const now = Date.now();
    state.liveStrokes = found.strokes.map((s) => ({ full: s.full, bitmaps: null, width: found.width, height: found.height, createdAt: now, owner: null, times: s.times, at: s.at }));
    for (const e of state.liveStrokes) {
      e.current = buildCurrent('clip', e.full, null, e.width, e.height, { createdAt: now, clipAt: e.at });
      scoreEntry(e);
    }
    renderSessionReview();
    await selectLiveStroke(0);
    if (long && found.strokes.length > 1) $('session-review').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    if (video) URL.revokeObjectURL(video.src);
    if (!active()) return;
    clipAbort = null;
    hideProgress('');
    if (e.name !== 'AbortError') showMessage($('analyze-message'), e.message || String(e), 'error');
  } finally {
    try { await wake?.release(); } catch { /* ignore */ }
  }
}

function clipStroke(res, contact) {
  const full = A.cutStroke(res.seq, contact, 'auto');
  return { full, at: res.seq.t0 + contact / res.seq.fps, times: full.frames.map((_, k) => res.videoTime(full.offset + k)) };
}

// Short clips: the accurate model on every frame.
async function trackShortClip(video, timeScale, opts, signal) {
  const est = await getEstimator('thunder', (t) => setProgress('', t, 0));
  const t0 = performance.now();
  let res, stopped = false;
  try {
    res = await processClip(video, est, {
      fps: MEASURE_FPS, timeScale, signal,
      onProgress: (i, n) => setProgress('', `Tracking the player: frame ${i} of ${n}${n >= 300 ? ` · ${fmtLeft(secondsLeft((performance.now() - t0) / 1000, i, n))}` : ''}`, i / n),
    });
  } catch (e) {
    // Cancel keeps the strokes in the part that was tracked.
    if (e.name !== 'AbortError' || !e.partial || clipAbort?.signal !== signal) throw e;
    res = e.partial;
    stopped = true;
  }
  let contacts = A.detectStrokes(res.seq, opts);
  if (!contacts.length) contacts = A.detectStrokes(res.seq, { ...opts, sensitivity: 2.5, relative: 0.3 });
  return { width: res.width, height: res.height, strokes: contacts.map((c) => clipStroke(res, c)), stopped };
}

// Long clips: scan the whole clip with the fast model to find the swings,
// then measure a short window around each one with the accurate model.
async function trackLongClip(video, timeScale, opts, signal) {
  setProgress('', 'Loading the pose models…', 0);
  $('progress-hint').hidden = false;
  const fast = await getEstimator('lightning', (t) => setProgress('', t, 0));
  const accurate = await getEstimator('thunder', (t) => setProgress('', t, 0));
  const len = video.duration / timeScale;
  let t0 = performance.now();
  const scan = await processClip(video, fast, {
    fps: SCAN.fps, timeScale, signal,
    onProgress: (i, n) => setProgress('', `Step 1 of 2 · finding the strokes: ${fmtClock(Math.min(len, (i / n) * len))} of ${fmtClock(len)} · ${fmtLeft(secondsLeft((performance.now() - t0) / 1000, i, n))}`, i / n),
  });
  // Each swing's window: long for a serve or overhead, shorter for the rest.
  const spans = A.detectStrokes(scan.seq, { ...opts, sensitivity: SCAN.sensitivity, relative: SCAN.relative }).map((i) => {
    const guess = opts.shot === 'auto' ? A.detectShot(A.cutStroke(scan.seq, i, 'auto'), { hand: opts.hand, view: opts.view }) : null;
    return { t: scan.seq.t0 + i / scan.seq.fps, ...strokeSpan(SHOTS, opts.shot, guess) };
  });
  const hits = spans.map((x) => x.t);
  const windows = planWindows(spans, { duration: len });
  const total = windows.reduce((t, w) => t + Math.max(1, Math.floor((w.end - w.start) * MEASURE_FPS)), 0);
  let done = 0, measured = 0;
  t0 = performance.now();
  const strokes = [];
  for (const w of windows) {
    let res;
    try {
      res = await processClip(video, accurate, {
        fps: MEASURE_FPS, timeScale, signal, start: w.start * timeScale, end: w.end * timeScale,
        onProgress: (i) => setProgress('', `Step 2 of 2 · measuring stroke ${Math.min(hits.length, measured + 1)} of ${hits.length} · ${fmtLeft(secondsLeft((performance.now() - t0) / 1000, done + i, total))}`, (done + i) / total),
      });
    } catch (e) {
      // Cancel keeps the strokes measured so far (a clip replacing this one doesn't).
      if (e.name === 'AbortError' && clipAbort?.signal === signal && strokes.length) return { width: scan.width, height: scan.height, strokes, stopped: true };
      throw e;
    }
    done += Math.max(1, Math.floor((w.end - w.start) * MEASURE_FPS));
    measured += w.hits.length;
    const timeOf = (i) => res.seq.t0 + i / res.seq.fps;
    const contacts = confirmStrokes(w.hits, (o) => A.detectStrokes(res.seq, { ...opts, ...o }), timeOf);
    strokes.push(...contacts.map((c) => clipStroke(res, c)));
  }
  return { width: scan.width, height: scan.height, strokes };
}

$('clip-input').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) analyzeClipFile(f);
});

// Free the stroke on screen and the session it belongs to: opening a saved
// stroke or a new clip ends the session.
function releaseCurrent() {
  const c = state.current;
  if (c && c.source === 'history' && c.full?.images) c.full.images.forEach((b) => b.close?.());
  endSession();
}

function endSession() {
  if (state.liveStrokes.length) releaseLiveStrokes();
  if (state.clip?.video) URL.revokeObjectURL(state.clip.video.src);
  state.clip = null;
}

$('stroke-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-i]');
  if (b) selectLiveStroke(+b.dataset.i);
});

// ---------- live camera ----------
let wakeLock = null;
async function startLive() {
  showMessage($('analyze-message'), '');
  if (!window.isSecureContext) {
    showMessage($('analyze-message'), 'The live camera only works when the app is opened over https:// (or on localhost). Upload a clip instead, or open the hosted version.', 'error');
    return;
  }
  if (!LiveSession.supported()) {
    showMessage($('analyze-message'), 'This browser doesn\'t give web pages camera access. Use "Upload or record a clip" instead.', 'error');
    return;
  }
  if (state.live) return;
  dropClip();
  if (state.clip) { // the camera starts a new session after a clip
    endSession();
    state.current = null;
    $('result').hidden = true;
  }
  if (!state.liveStrokes.length) state.liveTally = {};
  renderTally();
  if (state.liveStrokes.length) renderLiveChips(state.current?.liveIndex ?? -1);
  else $('stroke-strip').hidden = true;
  $('live').hidden = false;
  $('live-status').textContent = 'Loading the pose model…';
  $('live-status').className = 'pill';
  try {
    const est = await getEstimator('lightning');
    const session = new LiveSession($('live-video'), $('live-overlay'));
    session.config = { hand: state.hand, shot: state.shot, sensitivity: +$('live-sensitivity').value || 1, view: state.view };
    session.addEventListener('frame', (e) => drawLiveOverlay(e.detail));
    session.addEventListener('stroke', (e) => onLiveStroke(e.detail));
    session.addEventListener('error', (e) => showMessage($('analyze-message'), `Pose tracking error: ${e.detail.message}`, 'error'));
    state.live = session;
    $('live-status').textContent = 'Starting camera…';
    await session.start(est, 'environment');
    document.querySelector('.live-stage').classList.toggle('mirror', session.facing === 'user');
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
  } catch (e) {
    const msg = e.name === 'NotAllowedError' ? 'Camera access was refused. Allow the camera for this site in the browser settings, or upload a clip instead.'
      : e.name === 'NotFoundError' || e.name === 'OverconstrainedError' ? 'No camera was found on this device. Upload a clip instead.'
        : e.message || String(e);
    showMessage($('analyze-message'), msg, 'error');
    stopLive();
  }
}

// Captured strokes keep their frames after the camera stops, so they can
// still be reviewed; they're freed when a clip replaces them or a new session
// starts.
// Free one captured stroke's frames, keeping any shared with other strokes.
// Frames still in the running camera's buffer are counted by it; frames from
// an earlier camera run, or decoded again for review, belong to the stroke.
function releaseLiveEntry(entry) {
  const bmps = entry.bitmaps || [];
  if (state.live && entry.owner === state.live) { state.live.release(bmps); return; }
  const inUse = new Set(state.liveStrokes.filter((s) => s !== entry).flatMap((s) => s.bitmaps || []));
  new Set(bmps).forEach((b) => { if (!inUse.has(b)) b.close?.(); });
}

function releaseLiveStrokes() {
  const all = state.liveStrokes;
  const own = new Set();
  for (const e of all) {
    if (state.live && e.owner === state.live) state.live.release(e.bitmaps || []);
    else (e.bitmaps || []).forEach((b) => own.add(b));
  }
  own.forEach((b) => b.close?.());
  state.liveStrokes = [];
  state.liveTally = {};
  stopReplay();
  renderSessionReview();
}

function renderLiveChips(active) {
  const n = state.liveStrokes.length;
  $('stroke-strip-label').textContent = `${state.clip ? 'This clip' : 'This session'} · ${n} ${n === 1 ? 'stroke' : 'strokes'}`;
  const chips = $('stroke-chips');
  chips.classList.add('scroll');
  chips.innerHTML = state.liveStrokes.map((x, k) => `<button type="button" class="chip" data-i="${k}" aria-pressed="${k === active}">#${k + 1}${x.current ? ` ${esc(SHOT_BY_ID[x.current.shot].short)}${state.shot === 'auto' && !x.current.manualShot && !x.current.detected.sure ? '?' : ''}` : ''}${x.score != null ? ` <span class="chip-score">${x.score}</span>` : ''}</button>`).join('');
  $('stroke-strip').hidden = !n;
  const on = chips.querySelector('[aria-pressed="true"]');
  if (on) chips.scrollLeft = Math.max(0, on.offsetLeft - chips.offsetLeft - chips.clientWidth / 2 + on.offsetWidth / 2);
}

// ---------- session review: keep every stroke, show best and weakest ----------
// Frames are large, so only some strokes keep them (see SESSION_LIMITS):
// recent ones ready to draw, more compressed, the rest as skeletons only.
async function compressFrames(bitmaps) {
  const uniq = [...new Set(bitmaps)];
  const blobs = await bitmapsToBlobs(uniq, 0.65);
  return { blobs, index: bitmaps.map((b) => uniq.indexOf(b)) };
}
async function decodeFrames(packed) {
  const bmps = await blobsToBitmaps(packed.blobs);
  return packed.index.map((k) => bmps[k]);
}

function sliceImages(c) {
  if (!c.full.images) { c.images = null; return; }
  const { range } = A.recut(c.full.stroke, c.shot);
  c.images = c.full.images.slice(range[0], range[1] + 1);
}

function dropFrames(e) {
  if (!e.bitmaps) return;
  releaseLiveEntry(e);
  e.bitmaps = null;
  if (e.current) { e.current.full.images = null; e.current.images = null; }
}

// extractFrames takes the clip's video one caller at a time (capture.js).
const clipFrames = (times) => extractFrames(state.clip.video, times);

// Make sure a stroke has ready-to-draw frames: decoded again from its
// compressed copy, or for a clip stroke read again from the clip.
function ensureFrames(e) {
  if (e.bitmaps) return Promise.resolve();
  const fromClip = !e.packed && e.times && state.clip?.video;
  if (!e.packed && !fromClip) return Promise.resolve();
  if (!e.loading) {
    e.loading = (async () => {
      try {
        const bmps = e.packed ? await decodeFrames(e.packed) : await clipFrames(e.times);
        if (!state.liveStrokes.includes(e)) { new Set(bmps).forEach((b) => b.close?.()); return; } // session ended meanwhile
        e.bitmaps = bmps;
        e.owner = null;
        if (e.current) { e.current.full.images = e.bitmaps; sliceImages(e.current); }
      } catch { e.bitmaps = null; }
    })().finally(() => { e.loading = null; });
  }
  return e.loading;
}

function sessionSummary() {
  return summarizeSession(state.liveStrokes.map((e) => ({ shot: e.shot || e.current?.shot, score: e.score ?? null, onTarget: e.onTarget || 0, rated: e.rated || 0 })), SHOTS.map((s) => s.id));
}

let framesBusy = false, framesAgain = false;
async function manageFrames() {
  if (framesBusy) { framesAgain = true; return; }
  framesBusy = true;
  try {
    do {
      framesAgain = false;
      const list = state.liveStrokes;
      const cur = state.current;
      const keep = [list.findIndex((e) => e.current && e.current === cur), cur?.vs ? list.findIndex((e) => e.current === cur.vs) : -1];
      const protect = sessionSummary().groups.flatMap((g) => [g.best?.i, g.worst?.i]).filter((i) => i != null);
      const plan = planFrames(list.length, { keep, protect });
      const inUse = (e) => e.current && (e.current === state.current || e.current === state.current?.vs);
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (plan.decoded.has(i)) continue;
        if (plan.video.has(i)) {
          if (e.bitmaps && !e.packed && !e.times) { // clip strokes can read the clip again instead
            try { e.packed = await compressFrames(e.bitmaps); } catch { e.packed = null; }
            if (!state.liveStrokes.includes(e)) continue; // session cleared meanwhile
          }
        } else e.packed = null; // skeleton only from now on
        if (!inUse(e)) dropFrames(e);
      }
    } while (framesAgain);
  } finally { framesBusy = false; }
}

function renderSessionReview() {
  const box = $('session-review');
  const list = state.liveStrokes;
  if (list.length < 2) { box.hidden = true; return; }
  const save = $('sr-save');
  if (save.dataset.n !== String(list.length) || save.dataset.clip !== String(!!state.clip)) { save.disabled = false; save.textContent = 'Save session'; }
  save.dataset.n = String(list.length); save.dataset.clip = String(!!state.clip);
  const sum = sessionSummary();
  if (state.clip) {
    const d = state.clip.duration;
    $('sr-meta').textContent = `${list.length} strokes · ${d < 90 ? `${Math.round(d)} s` : `${Math.round(d / 60)} min`} of video`;
  } else {
    const first = list[0].createdAt, last = list[list.length - 1].createdAt;
    const mins = Math.max(1, Math.round((last - first) / 60000));
    $('sr-meta').textContent = `${list.length} strokes · ${mins} min`;
  }
  const unit = (g, v) => (g.metric === 'match' ? `${v}` : `${v}%`);
  $('sr-rows').innerHTML = sum.groups.map((g) => {
    const name = SHOT_BY_ID[g.shot]?.name || g.shot;
    const avg = g.avg == null ? '' : ` · average ${g.metric === 'match' ? `match ${g.avg}` : `${g.avg}% of checkpoints on target`}`;
    const best = g.best ? `<button type="button" class="chip sr-best" data-sr="pick" data-i="${g.best.i}">Best #${g.best.i + 1} · ${unit(g, g.best.value)}</button>` : '';
    const worst = g.worst ? `<button type="button" class="chip sr-worst" data-sr="pick" data-i="${g.worst.i}">Weakest #${g.worst.i + 1} · ${unit(g, g.worst.value)}</button>` : '';
    const vs = g.best && g.worst ? `<button type="button" class="btn btn-secondary sr-vs" data-sr="vs" data-best="${g.best.i}" data-worst="${g.worst.i}">Weakest vs best</button>` : '';
    return `<div class="sr-row"><div class="sr-shot"><b>${esc(name)}</b><span>${g.count} ${g.count === 1 ? 'stroke' : 'strokes'}${avg}</span>${trendLine(g)}</div><div class="sr-actions">${best}${worst}${vs}</div></div>`;
  }).join('');
  const notes = [];
  if (sum.groups.some((g) => g.metric === 'checkpoints')) notes.push('Shots without a pro reference are ranked by checkpoints on target.');
  if (!state.clip && list.length > SESSION_LIMITS.video) notes.push(`Strokes older than the last ${SESSION_LIMITS.video} keep the skeleton only, except each shot's best and weakest.`);
  $('sr-note').textContent = notes.join(' ');
  $('sr-note').hidden = !notes.length;
  renderStrokeList();
  box.hidden = false;
}

// How the shot changed through the session, and its best run of good strokes.
function trendLine(g) {
  const parts = [];
  if (g.trend) {
    const { n, first, last, change } = g.trend;
    const u = g.metric === 'match' ? '' : '%';
    const word = change >= 3 ? 'better' : change <= -3 ? 'worse' : 'about the same';
    parts.push(`<span class="sr-trend ${change >= 3 ? 'up' : change <= -3 ? 'down' : ''}">First ${n} → last ${n}: ${first}${u} → ${last}${u} (${change > 0 ? '+' : ''}${change}, ${word})</span>`);
  }
  if (g.streak) parts.push(`<span>Best run: ${g.streak.length} good strokes in a row (#${g.streak.from + 1}–#${g.streak.to + 1})</span>`);
  return parts.join('');
}

// Keep the whole session in History: each shot's summary and every stroke's
// result (no video), so a student's progress can be followed week by week.
$('sr-save').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const list = state.liveStrokes;
  if (list.length < 2) return;
  const strokes = list.map((x) => ({ shot: x.shot || x.current?.shot, score: x.score ?? null, onTarget: x.onTarget || 0, rated: x.rated || 0 }));
  const duration = state.clip ? state.clip.duration : (list[list.length - 1].createdAt - list[0].createdAt) / 1000;
  const rec = sessionRecord(strokes, sessionSummary(), {
    id: store.newId('ses'), createdAt: Date.now(), student: state.student || 'Student',
    source: state.clip ? 'clip' : 'live', view: state.view, hand: state.hand, duration: Math.round(duration),
  });
  try {
    await store.put('sessions', rec);
    state.sessions.push(rec);
    refreshSetup();
    btn.textContent = 'Saved';
    btn.disabled = true;
    showMessage($('analyze-message'), `Saved this session (${rec.total} strokes) to ${rec.student}'s history. History shows how they progress from session to session.`, 'ok');
  } catch (err) { showMessage($('analyze-message'), `Couldn't save: ${err.message}`, 'error'); }
});

// Every stroke of the session, to check the shot type, remove a wrong one or
// open it.
function renderStrokeList() {
  const list = state.liveStrokes;
  $('sr-all-count').textContent = `(${list.length})`;
  const on = list.findIndex((e) => e.current && e.current === state.current);
  const options = (sel) => SHOTS.map((s) => `<option value="${s.id}"${s.id === sel ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
  $('sr-list').innerHTML = list.map((e, i) => {
    const c = e.current;
    const when = e.at != null ? fmtTime(e.at) : new Date(e.createdAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const score = e.score != null ? `Match ${e.score}` : e.rated ? `${e.onTarget}/${e.rated} on target` : '–';
    const unsure = c && state.shot === 'auto' && !c.manualShot && !c.detected.sure;
    return `<li class="sr-item${i === on ? ' on' : ''}">
      <button type="button" class="sr-open" data-sl="open" data-i="${i}" aria-label="Open stroke ${i + 1}"><b>#${i + 1}</b><span class="sr-when">${when}</span><span class="sr-score">${score}</span></button>
      ${c ? `<select class="sr-shot-pick${unsure ? ' unsure' : ''}" data-sl="shot" data-i="${i}" aria-label="Shot type of stroke ${i + 1}">${options(c.shot)}</select>${unsure ? '<span class="sr-check" title="The shot type is a guess: check it">check</span>' : ''}` : ''}
      <button type="button" class="btn btn-icon btn-small sr-del" data-sl="del" data-i="${i}" aria-label="Remove stroke ${i + 1}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </li>`;
  }).join('');
}

$('sr-list').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sl]');
  if (!b) return;
  const i = +b.dataset.i;
  if (b.dataset.sl === 'del') removeSessionStroke(i);
  else selectLiveStroke(i).then(() => $('result').scrollIntoView({ behavior: 'smooth', block: 'start' }));
});
$('sr-list').addEventListener('change', (e) => {
  const sel = e.target.closest('select[data-sl="shot"]');
  if (sel) fixStrokeShot(+sel.dataset.i, sel.value);
});

// Correct the shot type of one stroke of the session.
function fixStrokeShot(i, shot) {
  const e = state.liveStrokes[i];
  const c = e?.current;
  if (!c || !SHOT_BY_ID[shot]) return;
  c.manualShot = true;
  applyShot(c, shot);
  if (e.tallied) {
    if (state.liveTally[e.tallied]) state.liveTally[e.tallied]--;
    state.liveTally[shot] = (state.liveTally[shot] || 0) + 1;
    e.tallied = shot;
    renderTally();
  }
  scoreEntry(e);
  if (c === state.current) { c.vs = null; renderCurrent(); } else renderSessionReview();
  renderLiveChips(state.liveStrokes.findIndex((x) => x.current && x.current === state.current));
}

// Take one stroke out of the session (a wrong detection, a mishit).
function removeSessionStroke(i) {
  const gone = state.liveStrokes[i];
  if (!gone) return;
  const onScreen = !!gone.current && gone.current === state.current;
  const comparedWith = !!gone.current && state.current?.vs === gone.current;
  if (gone.tallied && state.liveTally[gone.tallied]) { state.liveTally[gone.tallied]--; renderTally(); }
  if (replay.c === gone.current) stopReplay();
  releaseLiveEntry(gone);
  state.liveStrokes.splice(i, 1);
  state.liveStrokes.forEach((e) => { if (e.current?.vs === gone.current) e.current.vs = null; });
  renderSessionReview();
  if (!onScreen) {
    if (comparedWith) renderCurrent();
    if (state.liveStrokes.length) renderLiveChips(state.liveStrokes.findIndex((e) => e.current && e.current === state.current));
    return;
  }
  if (state.liveStrokes.length) { selectLiveStroke(Math.min(i, state.liveStrokes.length - 1)); return; }
  state.current = null;
  $('result').hidden = true;
  $('stroke-strip').hidden = true;
  refreshSetup();
}

async function showWeakestVsBest(wi, bi) {
  const w = state.liveStrokes[wi], b = state.liveStrokes[bi];
  if (!w?.current || !b?.current) return;
  await Promise.all([ensureFrames(w), ensureFrames(b)]);
  const c = w.current;
  c.vs = b.current;
  c.vsLabel = `their best ${SHOT_BY_ID[b.current.shot].name.toLowerCase()} this session (#${bi + 1})`;
  c.liveIndex = wi;
  state.current = c;
  await renderCurrent();
  renderLiveChips(wi);
  const st = $('live-status');
  if (st && state.live) { st.textContent = `Stroke ${wi + 1} vs best (#${bi + 1})`; st.className = 'pill ready'; }
  manageFrames();
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('sr-rows').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sr]');
  if (!b) return;
  if (b.dataset.sr === 'vs') showWeakestVsBest(+b.dataset.worst, +b.dataset.best);
  else selectLiveStroke(+b.dataset.i).then(() => $('result').scrollIntoView({ behavior: 'smooth', block: 'start' }));
});

let clearArmed = null;
$('sr-clear').addEventListener('click', (e) => {
  const btn = e.currentTarget;
  if (!clearArmed) {
    btn.textContent = 'Tap again to clear';
    clearArmed = setTimeout(() => { clearArmed = null; btn.textContent = 'New session'; }, 3000);
    return;
  }
  clearTimeout(clearArmed); clearArmed = null;
  btn.textContent = 'New session';
  endSession();
  renderTally();
  state.current = null;
  $('result').hidden = true;
  $('stroke-strip').hidden = true;
  if (state.live) { state.live.recentPeaks = []; }
});

function stopLive() {
  stopReplay();
  $('live-banner').hidden = true;
  if (!state.live) { $('live').hidden = true; return; }
  state.live.stop();
  state.live = null;
  $('live').hidden = true;
  try { wakeLock?.release(); } catch { /* ignore */ }
  wakeLock = null;
}

function drawLiveOverlay({ kps, w, h, visible }) {
  const cv = $('live-overlay');
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const lw = Math.max(2, w / 220);
  ctx.lineCap = 'round';
  for (const [a, b] of A.EDGES) {
    if (kps[a][2] < 0.25 || kps[b][2] < 0.25) continue;
    const hit = (state.hand === 'L' ? [7, 9, 5] : [8, 10, 6]);
    ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = lw + 3;
    ctx.beginPath(); ctx.moveTo(kps[a][0], kps[a][1]); ctx.lineTo(kps[b][0], kps[b][1]); ctx.stroke();
    ctx.strokeStyle = hit.includes(a) && hit.includes(b) ? '#e3f25a' : '#ffffff'; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(kps[a][0], kps[a][1]); ctx.lineTo(kps[b][0], kps[b][1]); ctx.stroke();
  }
  // Hand path over the last 0.8 s, fading out, so the swing shape shows live.
  const buf = state.live?.buffer || [];
  const wi = state.hand === 'L' ? 9 : 10;
  const tNow = buf.length ? buf[buf.length - 1].t : 0;
  const trail = buf.filter((s) => s.t >= tNow - 0.8 && s.kps[wi][2] >= 0.2);
  for (let k = 1; k < trail.length; k++) {
    const age = (tNow - trail[k].t) / 0.8;
    ctx.strokeStyle = `rgba(227, 242, 90, ${(0.9 * (1 - age)).toFixed(2)})`;
    ctx.lineWidth = lw * (1.8 - age);
    ctx.beginPath();
    ctx.moveTo(trail[k - 1].kps[wi][0], trail[k - 1].kps[wi][1]);
    ctx.lineTo(trail[k].kps[wi][0], trail[k].kps[wi][1]);
    ctx.stroke();
  }
  const st = $('live-status');
  const paused = !state.live?.detecting;
  if (paused) { st.textContent = 'Detection paused'; st.className = 'pill'; }
  else if (visible) { st.textContent = `Tracking · ready for ${state.shot === 'auto' ? 'any stroke' : `a ${SHOT_BY_ID[state.shot].name.toLowerCase()}`}`; st.className = 'pill ready'; }
  else { st.textContent = 'Step into view: whole body in the frame'; st.className = 'pill warn'; }
  const fps = state.live?.fpsEstimate;
  $('live-fps').textContent = fps ? `${Math.round(fps)} fps` : '';
  $('live-fps').hidden = !fps;
}

function onLiveStroke({ stroke, bitmaps, width, height }) {
  const entry = { full: stroke, bitmaps, width, height, createdAt: Date.now(), owner: state.live };
  state.liveStrokes.push(entry);
  while (state.liveStrokes.length > SESSION_LIMITS.strokes) {
    const old = state.liveStrokes.shift();
    releaseLiveEntry(old);
    old.bitmaps = null;
  }
  selectLiveStroke(state.liveStrokes.length - 1).then(() => {
    const c = entry.current;
    state.liveTally[c.shot] = (state.liveTally[c.shot] || 0) + 1;
    entry.tallied = c.shot;
    renderTally();
    showSwingBanner(c);
    startReplay(c);
  });
}

// ---------- live overlay: swing label, shot count, instant replay ----------
let bannerTimer = null;
function showSwingBanner(c) {
  const b = $('live-banner');
  const unsure = state.shot === 'auto' && !c.manualShot && !c.detected.sure;
  $('lb-shot').textContent = `${SHOT_BY_ID[c.shot].name}${unsure ? '?' : ''}`;
  $('lb-score').textContent = c.comparison ? `Match ${c.comparison.score}` : `${c.evaluation.onTarget}/${c.evaluation.rated} on target`;
  const top = c.evaluation.tips[0];
  $('lb-tip').textContent = top ? `Work on: ${METRICS[top.key].short.toLowerCase()}` : (c.evaluation.rated ? 'Nice one' : '');
  b.hidden = false;
  b.classList.remove('fade');
  b.style.animation = 'none'; void b.offsetWidth; b.style.animation = ''; // replay the entrance
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { b.classList.add('fade'); bannerTimer = setTimeout(() => { b.hidden = true; }, 600); }, 2600);
}

function renderTally() {
  const entries = SHOTS.filter((s) => state.liveTally[s.id]).map((s) => `<span>${esc(s.short)}<b>${state.liveTally[s.id]}</b></span>`);
  $('live-tally').innerHTML = entries.join('');
  $('live-tally').hidden = !entries.length;
}

// Loop the last stroke in slow motion in the corner of the live view.
const replay = { raf: 0, c: null };
function startReplay(c) {
  stopReplay();
  if (!c.images?.length) return;
  replay.c = c;
  const box = $('live-replay-box'), cv = $('live-replay');
  const img0 = c.images[0];
  cv.width = Math.min(480, img0.width);
  cv.height = Math.round((cv.width * img0.height) / img0.width);
  $('live-replay-cap').textContent = `Replay · ${SHOT_BY_ID[c.shot].short}`;
  box.hidden = false;
  const n = c.images.length, fps = c.stroke.fps * 0.4; // 0.4x speed
  const hit = c.analysis.hand === 'L' ? [[5, 7], [7, 9]] : [[6, 8], [8, 10]];
  const t0 = performance.now();
  const frame = (now) => {
    if (replay.c !== c) return;
    // rAF timestamps can be slightly earlier than t0, so clamp at 0.
    const i = Math.floor(((Math.max(0, now - t0) / 1000) * fps) % (n + 8)); // short pause at the end
    const k = Math.min(i, n - 1, c.stroke.frames.length - 1);
    const ctx = cv.getContext('2d');
    try { ctx.drawImage(c.images[k], 0, 0, cv.width, cv.height); } catch { ctx.fillStyle = '#0a1a28'; ctx.fillRect(0, 0, cv.width, cv.height); }
    const sx = cv.width / c.width;
    const kps = c.stroke.frames[k];
    ctx.lineCap = 'round';
    for (const [a, b] of A.EDGES) {
      ctx.strokeStyle = hit.some(([x, y]) => (x === a && y === b) || (x === b && y === a)) ? '#e3f25a' : 'rgba(124, 208, 255, 0.95)';
      ctx.lineWidth = Math.max(2, cv.width / 140);
      ctx.beginPath(); ctx.moveTo(kps[a][0] * sx, kps[a][1] * sx); ctx.lineTo(kps[b][0] * sx, kps[b][1] * sx); ctx.stroke();
    }
    if (Math.abs(k - c.analysis.events.contact) <= 1) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(cv.width - 78, 6, 72, 20);
      ctx.fillStyle = '#fff'; ctx.font = '600 12px Barlow, sans-serif'; ctx.fillText('CONTACT', cv.width - 70, 20);
    }
    replay.raf = requestAnimationFrame(frame);
  };
  replay.raf = requestAnimationFrame(frame);
}
function stopReplay() {
  cancelAnimationFrame(replay.raf);
  replay.c = null;
  $('live-replay-box').hidden = true;
}

async function selectLiveStroke(i) {
  const s = state.liveStrokes[i];
  if (!s) return;
  const reading = !s.bitmaps && !s.packed && s.times;
  if (reading) setProgress('', 'Preparing frames…', 0.5);
  await ensureFrames(s);
  if (reading) hideProgress('');
  if (!s.current) s.current = buildCurrent(s.times ? 'clip' : 'live', s.full, s.bitmaps, s.width, s.height, { createdAt: s.createdAt, clipAt: s.at });
  s.current.liveIndex = i;
  s.current.vs = null; // back to the pro comparison
  state.current = s.current;
  return renderCurrent().then(() => {
    manageFrames();
    renderLiveChips(i);
    const st = $('live-status');
    if (st) { st.textContent = `Stroke ${i + 1}: ${SHOT_BY_ID[s.current.shot].name}${s.score != null ? ` · match ${s.score}` : ''}`; st.className = 'pill ready'; }
  });
}

$('live-start').addEventListener('click', startLive);
$('live-stop').addEventListener('click', stopLive);
if (['0.75', '1', '1.4'].includes(String(prefs.sensitivity))) $('live-sensitivity').value = String(prefs.sensitivity);
$('live-sensitivity').addEventListener('change', (e) => {
  prefs.sensitivity = +e.target.value; savePrefs();
  if (state.live) state.live.config.sensitivity = +e.target.value;
});
$('discard-stroke').addEventListener('click', () => {
  const i = state.liveStrokes.findIndex((s) => s.current && s.current === state.current);
  if (i >= 0) removeSessionStroke(i);
});
$('live-flip').addEventListener('click', async () => {
  if (!state.live) return;
  try {
    await state.live.flip();
    document.querySelector('.live-stage').classList.toggle('mirror', state.live.facing === 'user');
  } catch (e) { showMessage($('analyze-message'), `Couldn't switch camera: ${e.message}`, 'error'); }
});
$('live-pause').addEventListener('click', (e) => {
  if (!state.live) return;
  state.live.detecting = !state.live.detecting;
  e.currentTarget.setAttribute('aria-pressed', String(!state.live.detecting));
  e.currentTarget.textContent = state.live.detecting ? 'Pause detection' : 'Resume detection';
});
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && state.live && !wakeLock) {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
  }
});

// ---------- saving ----------
async function contactThumb(c) {
  const img = c.images?.[c.analysis.events.contact];
  if (!img) return null;
  const k = 160 / Math.max(img.width, img.height);
  const cv = document.createElement('canvas');
  cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.7));
}

const roundFrames = (frames) => frames.map((f) => f.map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, Math.round(p[2] * 100) / 100]));

$('save-session').addEventListener('click', async () => {
  const c = state.current;
  if (!c || c.source === 'demo') return;
  const ref = c.refUsed;
  const rec = {
    id: store.newId('ses'), createdAt: Date.now(), student: state.student || 'Student', shot: c.shot,
    hand: c.analysis.hand, view: state.view, source: c.source,
    refId: ref?.id || null, refLabel: ref?.label || null,
    score: c.comparison?.score ?? null, phases: c.comparison?.phases || null,
    onTarget: c.evaluation.onTarget, rated: c.evaluation.rated,
    metrics: c.analysis.metrics, tips: c.evaluation.tips.map((t) => t.text), strengths: c.evaluation.strengths.map((t) => t.text),
    thumb: await contactThumb(c),
    // The stroke itself, so it can be reopened frame by frame: the whole
    // capture window (so the shot can still be changed), and its video.
    manualShot: !!c.manualShot,
    stroke: {
      frames: roundFrames(c.full.stroke.frames), fps: c.full.stroke.fps, contact: c.full.stroke.contact,
      width: c.width, height: c.height,
    },
    images: $('keep-video').checked && c.full.images?.length ? await bitmapsToBlobs(c.full.images) : [],
  };
  try {
    await store.put('sessions', rec);
    store.requestPersistence();
    state.sessions.push(rec);
    refreshSetup();
    showMessage($('analyze-message'), `Saved to ${rec.student}'s history.`, 'ok');
  } catch (e) { showMessage($('analyze-message'), `Couldn't save: ${e.message}`, 'error'); }
});

if (prefs.keepVideo === false) $('keep-video').checked = false;
$('keep-video').addEventListener('change', (e) => { prefs.keepVideo = e.target.checked; savePrefs(); });

// Reopen a saved stroke on the Analyze page, frame by frame.
async function openSession(rec) {
  if (!rec?.stroke) return;
  stopLive();
  releaseCurrent();
  dropClip();
  hideProgress('');
  $('stroke-strip').hidden = true;
  // Analyse it as it was recorded: same camera angle and hand.
  state.view = rec.view || state.view;
  state.hand = rec.hand === 'L' ? 'L' : 'R';
  $('view-select').value = state.view;
  $(`hand-${state.hand.toLowerCase()}`).checked = true;
  let images = null;
  try { images = rec.images?.length ? await blobsToBitmaps(rec.images) : null; } catch { images = null; }
  const full = { ...rec.stroke, offset: 0, t0: 0 };
  const c = { source: 'history', createdAt: rec.createdAt, full: { stroke: full, images }, width: rec.stroke.width, height: rec.stroke.height, student: rec.student, sessionId: rec.id };
  c.detected = A.detectShot(full, { hand: state.hand, view: state.view });
  c.manualShot = true; // keep the shot it was saved as
  applyShot(c, SHOT_BY_ID[rec.shot] ? rec.shot : c.detected.shot);
  state.current = c;
  location.hash = '#analyze';
  await renderCurrent();
  showMessage($('analyze-message'), `Opened ${rec.student}'s ${SHOT_BY_ID[c.shot].name.toLowerCase()} from ${fmtDate(rec.createdAt)}${images ? '' : ' (saved without video: the skeleton replays)'}. It is compared with your current references, so the score can differ from the one saved.`, 'ok');
  viewer.jumpTo('contact');
}

$('save-as-ref').addEventListener('click', () => {
  $('save-ref-form').hidden = false;
  $('save-ref-name').value = `${state.student || 'Coach'} · ${SHOT_BY_ID[state.current.shot].name}`;
  $('save-ref-name').focus();
});
$('save-ref-cancel').addEventListener('click', () => { $('save-ref-form').hidden = true; });
$('save-ref-confirm').addEventListener('click', async () => {
  const c = state.current;
  if (!c) return;
  await saveReference({
    shot: c.shot, label: $('save-ref-name').value.trim() || SHOT_BY_ID[c.shot].name,
    hand: c.analysis.hand, view: state.view, stroke: c.stroke, contact: c.analysis.events.contact,
    width: c.width, height: c.height, images: c.images,
  });
  $('save-ref-form').hidden = true;
  showMessage($('analyze-message'), 'Saved to the pro library. Pick it under "Compare with" to use it.', 'ok');
});

// Strokes in a reference clip, retrying with the looser setting. A clip of
// unknown slow-motion speed was tracked as 4×; if no swing turns up, read the
// same frames as 8× or 2× (only the frame rate they stand for changes).
function findRefStrokes(seq, opts, timingUnknown) {
  for (const k of timingUnknown ? [1, 2, 0.5] : [1]) {
    const s = k === 1 ? seq : { ...seq, fps: seq.fps * k };
    let strokes = A.detectStrokes(s, opts);
    if (!strokes.length) strokes = A.detectStrokes(s, { ...opts, sensitivity: 2.5, relative: 0.3 });
    if (strokes.length) return { seq: s, strokes };
  }
  return { seq, strokes: [] };
}

// The clip speed setting. A slow-motion clip of unknown speed (most slowed
// down YouTube videos) is tracked as if it were 4× (120 fps played at 30),
// so the swing is sampled finely enough, and its swing time and hand speed
// are never rated because they could be off by 2× either way.
function refClipSpeed() {
  const v = $('ref-slowmo').value;
  return v === 'unknown' ? { timeScale: 4, timingUnknown: true } : { timeScale: +v || 1, timingUnknown: false };
}

async function saveReference({ shot, label, hand, view, stroke, contact, width, height, images, timingUnknown = false, isPrivate = false }) {
  const rec = {
    id: store.newId('ref'), createdAt: Date.now(), shot, label, hand, view,
    fps: stroke.fps, width, height, contact, frames: roundFrames(stroke.frames),
    images: images?.length ? await bitmapsToBlobs(images) : [],
    ...(timingUnknown ? { timingUnknown: true } : {}),
    ...(isPrivate ? { private: true } : {}),
  };
  await store.put('refs', rec);
  store.requestPersistence();
  state.refs.push(rec);
  if (!bulkAbort) refreshSetup();
  return rec;
}

// ---------- library ----------
const refViewer = new StrokeViewer($('ref-viewer'));
const refDraft = { clip: null, current: null };
let refAbort = null;
$('ref-progress-cancel').addEventListener('click', () => refAbort?.abort());

$('ref-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  showMessage($('ref-message'), '');
  $('ref-pick').hidden = true;
  refAbort = new AbortController();
  const shot = $('ref-shot').value;
  const hand = document.querySelector('input[name="ref-hand"]:checked').value;
  const { timeScale, timingUnknown } = refClipSpeed();
  try {
    setProgress('ref-', 'Loading the pose model…', 0);
    const est = await getEstimator('thunder', (t) => setProgress('ref-', t, 0));
    const video = await openVideo(file);
    if (video.duration > MAX_CLIP_SECONDS) throw new Error(`That clip is longer than ${MAX_CLIP_TEXT}. Trim it to the strokes you want.`);
    const res = await processClip(video, est, {
      fps: 30, timeScale, signal: refAbort.signal,
      onProgress: (i, n) => setProgress('ref-', `Tracking the player: frame ${i} of ${n}`, i / n),
    });
    const refView = $('ref-view').value;
    const found = findRefStrokes(res.seq, { hand, shot, view: refView }, timingUnknown);
    res.seq = found.seq;
    const strokes = found.strokes;
    hideProgress('ref-');
    if (!strokes.length) { showMessage($('ref-message'), 'No swing was found. Check the whole body is visible and "Plays" is set correctly.', 'error'); return; }
    const items = strokes.map((contact) => {
      const full = A.cutStroke(res.seq, contact, 'auto');
      const detected = A.detectShot(full, { hand, view: $('ref-view').value });
      return { contact, full, shot: shot === 'auto' ? detected.shot : shot };
    });
    if (refDraft.clip?.video) URL.revokeObjectURL(refDraft.clip.video.src);
    refDraft.clip = { video, ...res, strokes, items, shot, hand, timingUnknown };
    $('ref-stroke-chips').innerHTML = items.map((it, i) => `<button type="button" class="chip" data-i="${i}" aria-pressed="${i === 0}">${i + 1} · ${esc(SHOT_BY_ID[it.shot].short)} · ${fmtTime(res.videoTime(it.contact))}</button>`).join('');
    $('ref-pick').hidden = false;
    await pickRefStroke(0);
  } catch (err) {
    hideProgress('ref-');
    if (err.name !== 'AbortError') showMessage($('ref-message'), err.message || String(err), 'error');
  }
});

async function pickRefStroke(i) {
  const clip = refDraft.clip;
  $('ref-stroke-chips').querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.i === i)));
  const it = clip.items[i];
  const { range, stroke } = A.recut(it.full, it.shot);
  const images = await extractFrames(clip.video, stroke.frames.map((_, k) => clip.videoTime(it.full.offset + range[0] + k)));
  refDraft.current?.images?.forEach((b) => b.close?.());
  refDraft.current = { stroke, images, shot: it.shot, width: clip.width, height: clip.height };
  renderRefDraft();
}

function renderRefDraft() {
  const d = refDraft.current, clip = refDraft.clip;
  d.analysis = A.analyzeStroke(d.stroke, { shot: d.shot, hand: clip.hand, view: $('ref-view').value });
  refViewer.setData({
    student: { analysis: d.analysis, frames: d.stroke.frames, width: d.width, height: d.height, images: d.images, label: `${$('ref-player').value || 'Reference'} · ${SHOT_BY_ID[d.shot].name}` },
    ref: null, phases: SHOT_BY_ID[d.shot].phases,
  });
}

$('ref-stroke-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) pickRefStroke(+b.dataset.i); });
const nudgeRef = (delta) => {
  const d = refDraft.current;
  if (!d) return;
  d.stroke = { ...d.stroke, contact: Math.max(1, Math.min(d.stroke.frames.length - 2, d.analysis.events.contact + delta)) };
  renderRefDraft();
  refViewer.jumpTo('contact');
};
$('ref-contact-prev').addEventListener('click', () => nudgeRef(-1));
$('ref-contact-next').addEventListener('click', () => nudgeRef(1));
$('ref-contact-show').addEventListener('click', () => refViewer.jumpTo('contact'));
$('ref-save').addEventListener('click', async () => {
  const d = refDraft.current, clip = refDraft.clip;
  if (!d) return;
  try {
    await saveReference({
      shot: d.shot, label: $('ref-player').value.trim() || `${SHOT_BY_ID[d.shot].name} reference`,
      hand: d.analysis.hand, view: $('ref-view').value, stroke: d.stroke, contact: d.analysis.events.contact,
      width: d.width, height: d.height, images: d.images,
      timingUnknown: clip.timingUnknown, isPrivate: $('ref-private').checked,
    });
    $('ref-pick').hidden = true;
    URL.revokeObjectURL(clip.video.src);
    refDraft.clip = null;
    showMessage($('ref-message'), `Saved as a ${SHOT_BY_ID[d.shot].name.toLowerCase()} reference. It is used automatically for that shot.`, 'ok');
    renderLibrary();
  } catch (e) { showMessage($('ref-message'), `Couldn't save: ${e.message}`, 'error'); }
});
$('add-ref').addEventListener('submit', (e) => e.preventDefault());

// ---------- bulk import ----------
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|3gp|ogv)$/i;
let bulkAbort = null;
if (!('webkitdirectory' in document.createElement('input'))) $('bulk-folder-btn').hidden = true;
$('bulk-cancel').addEventListener('click', () => bulkAbort?.abort());
for (const id of ['bulk-folder', 'bulk-files']) {
  $(id).addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) bulkImport(files);
  });
}

function bulkRow(li, status, what) {
  li.className = status;
  li.querySelector('.mark').textContent = { ok: '✓', fail: '✕', skip: '–', wait: '…', run: '▸' }[status];
  li.querySelector('.what').textContent = what;
}

async function bulkImport(files) {
  if (bulkAbort) return; // one import at a time
  const path = (f) => f.webkitRelativePath || f.name;
  const clips = files.filter((f) => VIDEO_EXT.test(f.name) || f.type.startsWith('video/'))
    .sort((a, b) => path(a).localeCompare(path(b), undefined, { numeric: true }));
  const csvs = files.filter((f) => isKeypointCsv(f.name));
  showMessage($('ref-message'), '');
  $('ref-pick').hidden = true;
  if (!clips.length && csvs.length) { await importKeypointFiles(csvs, path); return; }
  if (csvs.length) showMessage($('ref-message'), `${csvs.length} keypoint CSV ${csvs.length === 1 ? 'file was' : 'files were'} left out: import keypoint files on their own, without videos.`);
  if (!clips.length) { showMessage($('ref-message'), 'No video files or keypoint CSV files were found in that selection.', 'error'); return; }

  const opts = {
    shot: $('ref-shot').value,
    hand: document.querySelector('input[name="ref-hand"]:checked').value,
    view: $('ref-view').value,
    ...refClipSpeed(),
    isPrivate: $('ref-private').checked,
    keepFrames: $('bulk-frames').checked,
    prefix: $('ref-player').value.trim(),
  };
  bulkAbort = new AbortController();
  const signal = bulkAbort.signal;
  $('bulk-panel').hidden = false;
  $('bulk-list').innerHTML = clips.map((f) => `<li class="wait"><span class="mark">…</span><span class="name">${esc(path(f))}</span><span class="what">Waiting</span></li>`).join('');
  const rows = [...$('bulk-list').children];
  const counts = { ok: 0, fail: 0, skip: 0 };
  const setText = (i, extra = '') => {
    $('bulk-text').textContent = `Clip ${i + 1} of ${clips.length}${extra} · ${counts.ok} saved`;
    $('bulk-fill').style.width = `${Math.round((100 * i) / clips.length)}%`;
  };

  let est;
  try {
    $('bulk-text').textContent = 'Loading the pose model…';
    est = await getEstimator('thunder');
    await store.requestPersistence();
  } catch (e) {
    showMessage($('ref-message'), e.message || String(e), 'error');
    bulkAbort = null;
    return;
  }

  for (let i = 0; i < clips.length; i++) {
    if (signal.aborted) {
      for (let k = i; k < clips.length; k++) { bulkRow(rows[k], 'skip', 'Stopped'); counts.skip++; }
      break;
    }
    const file = clips[i], li = rows[i];
    bulkRow(li, 'run', 'Tracking…');
    li.scrollIntoView({ block: 'nearest' });
    setText(i);
    try {
      const r = await importClip(file, path(file), opts, est, signal, (k, n) => {
        li.querySelector('.what').textContent = `Tracking ${Math.round((100 * k) / n)}%`;
      });
      counts[r.status]++;
      bulkRow(li, r.status, r.text);
    } catch (e) {
      if (e.name === 'AbortError') { bulkRow(li, 'skip', 'Stopped'); counts.skip++; continue; }
      counts.fail++;
      bulkRow(li, 'fail', /could not be read|no picture/i.test(e.message || '')
        ? 'The browser can\'t play this file. Convert it to MP4 (H.264).'
        : (e.message || String(e)));
    }
  }
  $('bulk-fill').style.width = '100%';
  $('bulk-text').textContent = `Done: ${counts.ok} saved, ${counts.fail} failed, ${counts.skip} skipped.`;
  bulkAbort = null;
  refreshSetup();
  renderLibrary();
}

// Pro keypoint CSV files (see README, "Pro keypoint references"): one
// skeleton reference per player and shot, averaged over that player's clips,
// stored only in this browser. Picked from a folder, the player comes from
// the folder name; picked as single files (no folder), from this form.
async function importKeypointFiles(files, path) {
  bulkAbort = new AbortController();
  const signal = bulkAbort.signal;
  const sorted = files.sort((a, b) => path(a).localeCompare(path(b), undefined, { numeric: true }));
  const shotSetting = $('ref-shot').value;
  const fallback = {
    name: $('ref-player').value.trim(),
    hand: document.querySelector('input[name="ref-hand"]:checked').value,
    backhand: /^backhand[12]$/.test(shotSetting) ? shotSetting : null,
  };
  const noFolder = sorted.every((f) => !f.webkitRelativePath);
  $('bulk-panel').hidden = false;
  $('bulk-list').innerHTML = '';
  const texts = [];
  for (let i = 0; i < sorted.length; i++) {
    if (signal.aborted) break;
    texts.push({ text: await sorted[i].text(), path: path(sorted[i]) });
    if (i % 25 === 0) {
      $('bulk-text').textContent = `Reading file ${i + 1} of ${sorted.length}`;
      $('bulk-fill').style.width = `${Math.round((90 * i) / sorted.length)}%`;
      await new Promise((r) => setTimeout(r));
    }
  }
  if (signal.aborted) {
    bulkAbort = null;
    $('bulk-text').textContent = 'Stopped: nothing was saved.';
    return;
  }
  $('bulk-text').textContent = 'Averaging each player\'s strokes…';
  await new Promise((r) => setTimeout(r));
  const { refs, skipped, failed } = refsFromKeypointFiles(texts, { fallback, createdAt: Date.now() });
  await store.requestPersistence();
  for (const ref of refs) {
    await store.put('refs', ref);
    state.refs = state.refs.filter((x) => x.id !== ref.id);
    state.refs.push(ref);
    refAnalyses.delete(ref.id);
  }
  $('bulk-list').innerHTML = [
    ...refs.map((r) => `<li class="ok"><span class="mark">✓</span><span class="name">${esc(r.label)}</span><span class="what">Saved</span></li>`),
    ...[...skipped].map(([why, n]) => `<li class="skip"><span class="mark">–</span><span class="name">${n} ${n === 1 ? 'file' : 'files'}</span><span class="what">${esc(why)}</span></li>`),
    ...failed.slice(0, 20).map((f) => `<li class="fail"><span class="mark">✕</span><span class="name">${esc(f.path)}</span><span class="what">${esc(f.message)}</span></li>`),
  ].join('');
  $('bulk-fill').style.width = '100%';
  $('bulk-text').textContent = `Done: ${refs.length} pro ${refs.length === 1 ? 'reference' : 'references'} saved from ${sorted.length} files${failed.length ? `, ${failed.length} failed` : ''}.`;
  if (noFolder && refs.length) {
    showMessage($('ref-message'), `These files had no player folder, so they were named "${fallback.name || 'Pro'}" and saved as ${fallback.hand === 'L' ? 'left' : 'right'}-handed from the form. Use Import a folder to name players from their folders.`);
  }
  bulkAbort = null;
  refreshSetup();
  renderLibrary();
}

async function importClip(file, filePath, opts, est, signal, onProgress) {
  const named = opts.shot === 'auto' ? shotFromName(filePath) : opts.shot;
  if (named === 'unsupported') return { status: 'skip', text: 'Forehand slice isn\'t analyzed' };
  const video = await openVideo(file);
  try {
    if (video.duration > MAX_CLIP_SECONDS) return { status: 'skip', text: `Longer than ${MAX_CLIP_TEXT}` };
    const res = await processClip(video, est, { fps: 30, timeScale: opts.timeScale, signal, onProgress });
    const hint = named || 'auto';
    const found = findRefStrokes(res.seq, { hand: opts.hand, shot: hint, view: opts.view }, opts.timingUnknown);
    res.seq = found.seq;
    const contacts = found.strokes;
    if (!contacts.length) return { status: 'fail', text: 'No swing found' };
    // One reference per clip: the strongest stroke.
    const contact = A.strongestStroke(res.seq, contacts, opts.hand);
    const full = A.cutStroke(res.seq, contact, 'auto');
    const shot = named || A.detectShot(full, { hand: opts.hand, view: opts.view }).shot;
    const { range, stroke } = A.recut(full, shot);
    const analysis = A.analyzeStroke(stroke, { shot, hand: opts.hand, view: opts.view });
    let images = null;
    if (opts.keepFrames) images = await extractFrames(video, stroke.frames.map((_, k) => res.videoTime(full.offset + range[0] + k)));
    const base = filePath.replace(/\.[^./]+$/, '').split('/').slice(-2).join(' / ');
    try {
      await saveReference({
        shot, label: `${opts.prefix ? `${opts.prefix} · ` : ''}${base}`.slice(0, 80),
        hand: analysis.hand, view: opts.view, stroke, contact: analysis.events.contact,
        width: res.width, height: res.height, images,
        timingUnknown: opts.timingUnknown, isPrivate: opts.isPrivate,
      });
    } finally { images?.forEach((b) => b.close?.()); }
    return { status: 'ok', text: `${SHOT_BY_ID[shot].name}${named ? '' : ' (detected)'}` };
  } finally {
    URL.revokeObjectURL(video.src);
    video.removeAttribute('src');
    video.load();
  }
}

$('delete-all-refs').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1';
    btn.textContent = `Confirm: delete all ${state.refs.length} references`;
    setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Delete all references'; }, 5000);
    return;
  }
  btn.dataset.confirm = '';
  btn.textContent = 'Delete all references';
  for (const r of state.refs) await store.remove('refs', r.id);
  state.refs = [];
  state.refBitmaps.forEach((b) => b?.forEach((x) => x.close?.()));
  state.refBitmaps.clear();
  closeRefPreview();
  refAnalyses.clear();
  refreshSetup();
  renderLibrary();
  showMessage($('library-message'), 'All references deleted. Saved history is kept.', 'ok');
});

function drawThumb(canvas, img, kps, w, h, hand) {
  const W = canvas.width = 320, H = canvas.height = 240;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--stage').trim() || '#11273a';
  ctx.fillRect(0, 0, W, H);
  let tf;
  if (img) {
    const k = Math.min(W / img.width, H / img.height);
    const dw = img.width * k, dh = img.height * k, ox = (W - dw) / 2, oy = (H - dh) / 2;
    ctx.drawImage(img, ox, oy, dw, dh);
    tf = (p) => [ox + (p[0] * dw) / w, oy + (p[1] * dh) / h];
  } else {
    const xs = kps.map((p) => p[0]), ys = kps.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const k = 0.8 * Math.min(W / (x1 - x0 || 1), H / (y1 - y0 || 1));
    tf = (p) => [W / 2 + (p[0] - (x0 + x1) / 2) * k, H / 2 + (p[1] - (y0 + y1) / 2) * k];
  }
  const hit = hand === 'L' ? [5, 7, 9] : [6, 8, 10];
  ctx.lineCap = 'round';
  for (const [a, b] of A.EDGES) {
    const pa = tf(kps[a]), pb = tf(kps[b]);
    ctx.strokeStyle = hit.includes(a) && hit.includes(b) ? '#e3f25a' : '#7cd0ff';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(...pa); ctx.lineTo(...pb); ctx.stroke();
  }
}

const libraryExpanded = new Set();

async function renderLibrary() {
  const list = $('ref-list');
  if (!state.refs.length) {
    list.innerHTML = '<p class="empty">No references yet. Add a pro clip above, or use "Save as pro reference" on any analyzed stroke.</p>';
    $('delete-all-refs').hidden = true;
    return;
  }
  $('delete-all-refs').hidden = false;
  const SHOW = 8;
  list.innerHTML = SHOTS.filter((s) => state.refs.some((r) => r.shot === s.id)).map((s) => {
    const all = refsForShot(s.id);
    const shown = libraryExpanded.has(s.id) ? all : all.slice(0, SHOW);
    return `
    <section class="ref-group"><h2>${esc(s.name)} <span class="count">${all.length}</span></h2><div class="ref-cards">
      ${shown.map((r) => `
        <article class="ref-card" data-id="${r.id}">
          <canvas aria-label="Contact frame of ${esc(r.label)}"></canvas>
          <div class="ref-card-body">
            <div class="ref-card-title">${esc(r.label)}</div>
            <div class="ref-card-meta">${r.hand === 'L' ? 'Left' : 'Right'}-handed · ${viewName(r.view)} · ${fmtDate(r.createdAt)}</div>
            ${!r.images?.length || r.private || r.timingUnknown ? `<div class="ref-card-badges">${r.images?.length ? '' : `<span class="ref-card-badge" title="${r.id.startsWith('ref_pro_') || !r.width ? 'Made from keypoint data: there is no video for this reference.' : 'Saved without video frames.'}">Skeleton only</span>`}${r.private ? '<span class="ref-card-badge" title="Left out of exports and backups unless you choose to include it.">Private</span>' : ''}${r.timingUnknown ? '<span class="ref-card-badge" title="Slow-motion clip of unknown speed: swing time and hand speed are not compared.">Timing not rated</span>' : ''}</div>` : ''}
            <div class="ref-card-actions">
              <button type="button" class="btn btn-secondary btn-small" data-act="play">${r.images?.length ? 'Play' : 'Play skeleton'}</button>
              <button type="button" class="btn btn-ghost btn-small" data-act="use">Use for ${esc(s.name.toLowerCase())}</button>
              <button type="button" class="btn btn-danger btn-small" data-act="delete">Delete</button>
            </div>
          </div>
        </article>`).join('')}
    </div>${all.length > shown.length ? `<button type="button" class="btn btn-ghost" data-expand="${s.id}">Show all ${all.length}</button>` : ''}</section>`;
  }).join('');
  for (const card of list.querySelectorAll('.ref-card')) {
    const r = state.refs.find((x) => x.id === card.dataset.id);
    let img = null;
    if (r.images?.[r.contact]) { try { img = await createImageBitmap(r.images[r.contact]); } catch { img = null; } }
    drawThumb(card.querySelector('canvas'), img, r.frames[r.contact], r.width, r.height, r.hand);
    img?.close?.();
  }
}

$('ref-list').addEventListener('click', async (e) => {
  const exp = e.target.closest('[data-expand]');
  if (exp) { libraryExpanded.add(exp.dataset.expand); renderLibrary(); return; }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = btn.closest('.ref-card').dataset.id;
  const r = state.refs.find((x) => x.id === id);
  if (btn.dataset.act === 'play') {
    await openRefPreview(r);
  } else if (btn.dataset.act === 'use') {
    // Make it the reference for its shot (works with auto-detect too).
    prefs.refByShot = { ...(prefs.refByShot || {}), [r.shot]: r.id };
    savePrefs();
    location.hash = '#analyze';
    renderCurrent();
    showMessage($('analyze-message'), `"${r.label}" is now the reference for every ${SHOT_BY_ID[r.shot].name.toLowerCase()}.`, 'ok');
  } else if (btn.dataset.act === 'delete') {
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1';
      btn.textContent = 'Confirm delete';
      setTimeout(() => { if (btn.isConnected) { btn.dataset.confirm = ''; btn.textContent = 'Delete'; } }, 4000);
      return;
    }
    if (refPreview.id === id) closeRefPreview();
    await store.remove('refs', id);
    state.refs = state.refs.filter((x) => x.id !== id);
    state.refBitmaps.get(id)?.forEach((b) => b.close?.());
    state.refBitmaps.delete(id);
    refAnalyses.delete(id);
    refreshSetup();
    renderLibrary();
  }
});

// Play a saved reference on its own: full video frames when it has them,
// with the skeleton overlay that can be switched off.
const refPreview = { id: null, images: null, viewer: null };
async function openRefPreview(r) {
  closeRefPreview();
  refPreview.viewer ||= new StrokeViewer($('ref-preview-viewer'));
  let images = null;
  try { images = r.images?.length ? await blobsToBitmaps(r.images) : null; } catch { images = null; }
  refPreview.id = r.id;
  refPreview.images = images;
  const side = { ...refSide(r), images };
  $('ref-preview-title').textContent = `${r.label} · ${SHOT_BY_ID[r.shot].name}${images ? '' : ' (skeleton only)'}`;
  $('ref-preview').hidden = false;
  refPreview.viewer.setMode('side');
  refPreview.viewer.setData({ student: side, ref: null, phases: SHOT_BY_ID[r.shot].phases });
  refPreview.viewer.jumpTo('contact');
  $('ref-preview').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function closeRefPreview() {
  if (!refPreview.id) return;
  refPreview.viewer?.pause();
  refPreview.images?.forEach((b) => b.close?.());
  refPreview.id = null;
  refPreview.images = null;
  $('ref-preview').hidden = true;
}
$('ref-preview-close').addEventListener('click', closeRefPreview);

$('starter-btn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  showMessage($('library-message'), 'Adding starter references…');
  try {
    const res = await fetch('library/starter.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`the file could not be loaded (${res.status})`);
    const r = await store.importAll(await res.json());
    await store.requestPersistence();
    await reloadData();
    refAnalyses.clear();
    renderLibrary();
    showMessage($('library-message'), `Added ${r.refs} starter references. Strokes are now compared with the closest one for the shot and camera angle.`, 'ok');
  } catch (err) {
    showMessage($('library-message'), `Couldn't add the starter references: ${err.message}. Check the connection and try again.`, 'error');
  } finally { btn.disabled = false; }
});

// Export from the Pro library or the History page; the message shows where
// the button was.
async function exportData(msgEl) {
  try {
    const nPrivate = state.refs.filter((r) => r.private).length;
    const withPrivate = nPrivate > 0 && window.confirm(`Also export your ${nPrivate} private ${nPrivate === 1 ? 'reference' : 'references'}?\n\nOnly do this to move them to your own device. You don't own their source footage, so don't share the file. Choose Cancel to leave them out.`);
    const data = await store.exportAll({ includePrivate: withPrivate });
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stroke-match-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    showMessage(msgEl, `Exported ${data.refs.length} references and ${data.sessions.length} saved analyses${nPrivate && !withPrivate ? ` (${nPrivate} private ${nPrivate === 1 ? 'reference' : 'references'} left out)` : ''}. Look for the file in your Downloads.`, 'ok');
  } catch (e) { showMessage(msgEl, `Export failed: ${e.message}`, 'error'); }
}
$('export-btn').addEventListener('click', () => exportData($('library-message')));
$('export-btn-history').addEventListener('click', () => exportData($('history-message')));
$('import-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const res = await store.importAll(JSON.parse(await f.text()));
    await reloadData();
    renderLibrary();
    showMessage($('library-message'), `Imported ${res.refs} references and ${res.sessions} saved analyses.`, 'ok');
  } catch (err) { showMessage($('library-message'), `Import failed: ${err.message}`, 'error'); }
});

// ---------- history ----------
const thumbUrls = [];
// A saved session: its size and each shot's average and trend.
function sessionRow(s) {
  const shots = (s.groups || []).map((g) => {
    const name = SHOT_BY_ID[g.shot]?.short || g.shot;
    const avg = g.avg == null ? '' : ` · ${g.metric === 'match' ? `avg ${g.avg}` : `${g.avg}% on target`}`;
    const tr = g.trend ? ` (${g.trend.change > 0 ? '+' : ''}${g.trend.change} first to last)` : '';
    return `${esc(name)} ${g.count}${avg}${tr}`;
  }).join(' · ');
  const len = s.duration ? ` · ${s.duration < 90 ? `${s.duration} s` : `${Math.round(s.duration / 60)} min`}` : '';
  return `<div class="history-row session-row" data-id="${s.id}">
    <div class="session-badge">${s.total}<small>strokes</small></div>
    <div class="history-main">
      <div class="history-title">Session · ${esc(s.student)}</div>
      <div class="history-meta">${fmtDate(s.createdAt)} · ${s.source === 'live' ? 'live camera' : 'clip'}${len}</div>
      <div class="history-meta">${shots}</div>
    </div>
    <div class="history-actions"><button type="button" class="btn btn-danger btn-small" data-act="delete">Delete</button></div>
  </div>`;
}

// One student's progress: a small chart per shot of each saved session's
// average, oldest to newest.
function renderProgress(student) {
  const box = $('progress-box');
  const any = state.sessions.some((r) => r.kind === 'session');
  if (!any) { box.hidden = true; return; }
  box.hidden = false;
  const charts = $('progress-charts');
  if (!student) {
    $('progress-title').textContent = 'Progress';
    $('progress-note').textContent = 'Choose a student above to see their progress from session to session.';
    charts.innerHTML = '';
    return;
  }
  const prog = progressByShot(state.sessions, student, SHOTS.map((x) => x.id));
  $('progress-title').textContent = `Progress · ${student}`;
  const n = new Set(prog.flatMap((p) => p.points.map((q) => q.id))).size;
  $('progress-note').textContent = !prog.length
    ? `No saved sessions for ${student} yet. Use "Save session" in the session review after a drill or a clip.`
    : `Each point is one saved session: the average of that shot's strokes.${n < 2 ? ' Save another session to see a trend.' : ''} Hover or tap a point for details.`;
  charts.innerHTML = prog.map(progressChart).join('');
}

const fmtDay = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function progressChart({ shot, metric, points }) {
  const W = 300, H = 140, L = 28, R = 34, T = 10, B = 22;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const x = (t) => (t1 > t0 ? L + ((t - t0) / (t1 - t0)) * (W - L - R) : (L + W - R) / 2);
  // The scale runs to 100; it starts at 50, or lower when a session was
  // below that, so a change of a few points can still be seen.
  const lo = Math.max(0, Math.min(50, Math.floor((Math.min(...points.map((p) => p.value)) - 5) / 10) * 10));
  const y = (v) => T + (1 - (Math.max(lo, Math.min(100, v)) - lo) / (100 - lo)) * (H - T - B);
  const unit = metric === 'match' ? 'match score' : '% of checkpoints on target';
  const grid = [lo, Math.round((lo + 100) / 2), 100].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('');
  const line = points.length > 1 ? `<polyline class="line" points="${points.map((p) => `${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')}"/>` : '';
  const dots = points.map((p, k) => `<circle class="hit" r="12" cx="${x(p.t)}" cy="${y(p.value)}" tabindex="0" role="img" aria-label="${esc(`${fmtDay(p.t)}: ${p.value}${metric === 'match' ? '' : '%'}, ${p.count} strokes`)}" data-k="${k}" data-tip="${esc(`${fmtDate(p.t)} · ${metric === 'match' ? `match ${p.value}` : `${p.value}% on target`} · ${p.count} ${p.count === 1 ? 'stroke' : 'strokes'}`)}"/><circle class="dot" r="4" cx="${x(p.t)}" cy="${y(p.value)}"/>`).join('');
  const last = points[points.length - 1];
  const lastLabel = `<text class="last" x="${x(last.t) + 8}" y="${y(last.value) + 4}">${last.value}${metric === 'match' ? '' : '%'}</text>`;
  const xLabels = `<text class="axis" x="${L}" y="${H - 6}">${fmtDay(t0)}</text>${t1 > t0 ? `<text class="axis" x="${W - R}" y="${H - 6}" text-anchor="end">${fmtDay(t1)}</text>` : ''}`;
  return `<figure class="pchart"><h3>${esc(SHOT_BY_ID[shot]?.name || shot)} <span>· ${unit}</span></h3>
    <svg viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(`${SHOT_BY_ID[shot]?.name || shot}, ${unit}, ${points.length} sessions`)}">${grid}${line}${dots}${lastLabel}${xLabels}</svg>
    <div class="pchart-tip" hidden></div></figure>`;
}

function showChartTip(hit) {
  const fig = hit.closest('.pchart');
  const tip = fig.querySelector('.pchart-tip');
  const svg = fig.querySelector('svg');
  const box = svg.getBoundingClientRect(), fbox = fig.getBoundingClientRect();
  const k = box.width / svg.viewBox.baseVal.width;
  tip.textContent = hit.dataset.tip;
  const cx = hit.cx.baseVal.value;
  tip.style.left = `${box.left - fbox.left + cx * k}px`;
  // Keep the tip inside the chart near its left and right edges.
  const f = cx / svg.viewBox.baseVal.width;
  tip.style.transform = `translate(${f > 0.66 ? 'calc(-100% + 16px)' : f < 0.34 ? '-16px' : '-50%'}, calc(-100% - 10px))`;
  tip.style.top = `${box.top - fbox.top + hit.cy.baseVal.value * k}px`;
  tip.hidden = false;
  fig.querySelectorAll('.dot.on').forEach((d) => d.classList.remove('on'));
  hit.nextElementSibling?.classList.add('on');
}
function hideChartTip(fig) {
  if (!fig) return;
  fig.querySelector('.pchart-tip').hidden = true;
  fig.querySelectorAll('.dot.on').forEach((d) => d.classList.remove('on'));
}
$('progress-charts').addEventListener('pointerover', (e) => { const h = e.target.closest('.hit'); if (h) showChartTip(h); });
$('progress-charts').addEventListener('pointerout', (e) => { const h = e.target.closest('.hit'); if (h) hideChartTip(h.closest('.pchart')); });
$('progress-charts').addEventListener('focusin', (e) => { const h = e.target.closest('.hit'); if (h) showChartTip(h); });
$('progress-charts').addEventListener('focusout', (e) => hideChartTip(e.target.closest('.pchart')));

function renderHistory() {
  thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const filter = $('history-filter');
  const names = [...new Set(state.sessions.map((s) => s.student))].sort();
  const cur = filter.value;
  filter.innerHTML = '<option value="">All students</option>' + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  filter.value = names.includes(cur) ? cur : '';
  const rows = state.sessions.filter((s) => !filter.value || s.student === filter.value).sort((a, b) => b.createdAt - a.createdAt);
  renderProgress(filter.value || (names.length === 1 ? names[0] : ''));
  if (!rows.length) {
    $('history-list').innerHTML = '<p class="empty">Nothing saved yet. After analyzing a stroke, use "Save to history"; after a drill or a clip, use "Save session" in the session review.</p>';
    return;
  }
  $('history-list').innerHTML = rows.map((s) => {
    if (s.kind === 'session') return sessionRow(s);
    let src = '';
    if (s.thumb) { src = URL.createObjectURL(s.thumb); thumbUrls.push(src); }
    const score = s.score != null ? `${s.score}<small>match</small>` : `${s.onTarget}/${s.rated}<small>on target</small>`;
    return `<div class="history-row" data-id="${s.id}">
      ${src ? `<img src="${src}" alt="">` : '<img alt="">'}
      <div class="history-score">${score}</div>
      <div class="history-main">
        <div class="history-title">${esc(SHOT_BY_ID[s.shot]?.name || s.shot)} · ${esc(s.student)}</div>
        <div class="history-meta">${fmtDate(s.createdAt)} · ${s.refLabel ? `vs ${esc(s.refLabel)}` : 'guide ranges'}${s.tips?.length ? ` · ${esc(s.tips[0])}` : ''}</div>
      </div>
      <div class="history-actions">
        ${s.stroke ? `<button type="button" class="btn btn-secondary btn-small" data-act="open">${s.images?.length ? 'Replay' : 'Replay skeleton'}</button>` : '<span class="history-meta" title="Saved before replay was available">Result only</span>'}
        <button type="button" class="btn btn-danger btn-small" data-act="delete">Delete</button>
      </div>
    </div>`;
  }).join('');
}
$('history-filter').addEventListener('change', renderHistory);
$('history-list').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-act="open"]');
  if (open) {
    open.disabled = true;
    await openSession(state.sessions.find((s) => s.id === open.closest('.history-row').dataset.id));
    open.disabled = false;
    return;
  }
  const btn = e.target.closest('[data-act="delete"]');
  if (!btn) return;
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1'; btn.textContent = 'Confirm delete';
    setTimeout(() => { if (btn.isConnected) { btn.dataset.confirm = ''; btn.textContent = 'Delete'; } }, 4000);
    return;
  }
  const id = btn.closest('.history-row').dataset.id;
  await store.remove('sessions', id);
  state.sessions = state.sessions.filter((s) => s.id !== id);
  renderHistory();
});

// ---------- coach video ----------
let videoAbort = null, videoUrl = null, videoFile = null, videoFor = null;
const fileSafe = (s) => String(s).normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'student';
const brandText = () => (prefs.coach ? `${prefs.coach} · Stroke Match` : 'Stroke Match');

function closeVideo() {
  videoAbort?.abort();
  $('video-panel').hidden = true;
  $('video-out').removeAttribute('src');
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = null; videoFile = null;
}

$('make-video').addEventListener('click', async () => {
  const c = state.current;
  if (!c || !viewer.student || videoAbort) return;
  if (!videoSupported()) {
    showMessage($('analyze-message'), "This browser can't record video. Use Safari on iPhone or iPad, or Chrome.", 'error');
    return;
  }
  closeVideo();
  videoFor = c;
  const ev = c.evaluation, cmp = c.comparison;
  const shotName = SHOT_BY_ID[c.source === 'demo' ? 'forehand' : c.shot]?.name || 'Stroke';
  const student = viewer.student.label || 'Student';
  const day = new Date(c.createdAt || Date.now()).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const data = {
    student: viewer.student, ref: viewer.ref, phases: viewer.phases,
    title: `${student} · ${shotName}`,
    subtitle: viewer.ref ? `Compared with ${viewer.ref.label} · ${day}` : `Checked against guide ranges · ${day}`,
    scoreText: cmp ? `Match ${cmp.score}` : ev.rated ? `${ev.onTarget}/${ev.rated} on target` : '',
    scoreColor: cmp ? (cmp.score >= 75 ? '#2e8b57' : cmp.score >= 55 ? '#b7791f' : '#c0504d') : '#2f6f9f',
    works: ev.strengths.map((t) => t.text), tips: ev.tips.map((t) => t.text), brand: brandText(),
  };
  const panel = $('video-panel'), canvas = $('video-canvas');
  panel.hidden = false; canvas.hidden = false; $('video-out').hidden = true; $('video-actions').hidden = true; $('video-cancel').hidden = false;
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('make-video').disabled = true;
  videoAbort = new AbortController();
  try {
    const blob = await recordCoachVideo(canvas, data, {
      signal: videoAbort.signal,
      onProgress: (p, total) => { $('video-text').textContent = `Recording the coach video: ${Math.round(p * total)} of ${Math.round(total)} s. Keep this screen open.`; },
    });
    const name = `${fileSafe(student)}-${fileSafe(shotName)}-${new Date().toISOString().slice(0, 10)}.${extFor(blob.type)}`;
    videoFile = new File([blob], name, { type: blob.type });
    videoUrl = URL.createObjectURL(blob);
    const out = $('video-out');
    out.src = videoUrl; out.hidden = false; canvas.hidden = true;
    $('video-download').href = videoUrl; $('video-download').download = name;
    $('video-share').hidden = !(navigator.canShare && navigator.canShare({ files: [videoFile] }));
    $('video-actions').hidden = false; $('video-cancel').hidden = true;
    $('video-text').textContent = `Coach video ready (${(blob.size / 1e6).toFixed(1)} MB, ${extFor(blob.type).toUpperCase()}).${$('video-share').hidden ? ' Download it to send it.' : ''}`;
  } catch (e) {
    if (e.name === 'AbortError') panel.hidden = true;
    else $('video-text').textContent = `Couldn't make the video: ${e.message || e}`;
    $('video-cancel').hidden = true; $('video-actions').hidden = false; $('video-download').hidden = !videoUrl;
  } finally {
    videoAbort = null;
    $('make-video').disabled = false;
    $('video-download').hidden = !videoUrl;
  }
});
$('video-cancel').addEventListener('click', () => videoAbort?.abort());
$('video-close').addEventListener('click', closeVideo);
$('video-share').addEventListener('click', async () => {
  if (!videoFile) return;
  try { await navigator.share({ files: [videoFile], title: videoFile.name }); } catch (e) { if (e.name !== 'AbortError') $('video-text').textContent = `Couldn't share: ${e.message}`; }
});

// ---------- player report ----------
// The strokes the report covers: the whole session when the stroke on screen
// belongs to it (or nothing is open), otherwise just the stroke on screen.
function reportStrokes() {
  const c = state.current;
  const session = state.liveStrokes.filter((e) => e.current).map((e) => e.current);
  if (session.length && (!c || sessionEntry(c) || c.vs)) return { list: session, session: true };
  return { list: c && c.source !== 'demo' ? [c] : [], session: false };
}

function buildReport() {
  const { list, session } = reportStrokes();
  if (!list.length) return null;
  const order = SHOTS.map((s) => s.id);
  const items = list.map((c) => {
    const ref = refForShot(c.analysis, c.shot);
    const res = A.evaluate(c.analysis.metrics, ref ? refAnalysis(ref).metrics : null, c.shot, 'the reference', state.view);
    const cmp = ref ? A.compareStrokes(c.analysis, refAnalysis(ref)) : null;
    return { shot: c.shot, rows: res.rows, score: cmp?.score ?? null, onTarget: res.onTarget, rated: res.rated };
  });
  const student = (session ? state.student : list[0].student || state.student) || 'Student';
  const summary = summarizeSession(items, order);
  const findings = aggregateFindings(items, order);
  const prog = progressByShot(state.sessions, student, order).filter((p) => summary.groups.some((g) => g.shot === p.shot)).slice(0, 2);
  const nSessions = new Set(progressByShot(state.sessions, student, order).flatMap((p) => p.points.map((q) => q.id))).size;
  let when = list[0].createdAt || Date.now();
  const source = session ? (state.clip ? `clip, ${state.clip.duration < 90 ? `${Math.round(state.clip.duration)} s` : `${Math.round(state.clip.duration / 60)} min`}` : 'live camera') : list[0].source === 'history' ? 'saved stroke' : 'one stroke';
  if (list[0].source === 'history') when = list[0].createdAt;
  return { student, when, source, n: list.length, summary, findings, prog, nSessions };
}

function reportHtml(r) {
  const shotName = (id) => SHOT_BY_ID[id]?.name || id;
  const rows = r.summary.groups.map((g) => {
    const avg = g.avg == null ? '–' : g.metric === 'match' ? `${g.avg}` : `${g.avg}% on target`;
    const tr = g.trend ? `${g.trend.first} → ${g.trend.last} (${g.trend.change > 0 ? '+' : ''}${g.trend.change})` : '–';
    const run = g.streak ? `${g.streak.length} in a row` : '–';
    return `<tr><th scope="row">${esc(shotName(g.shot))}</th><td>${g.count}</td><td>${avg}</td><td>${tr}</td><td>${run}</td></tr>`;
  }).join('');
  const many = r.n > 1;
  const works = r.findings.works.map((w) => `<li>${esc(`${w.label}${r.summary.groups.length > 1 ? ` (${shotName(w.shot).toLowerCase()})` : ''}: ${w.studentText}, on target${many ? ` in ${w.count} of ${w.rated}` : ''}.`)}</li>`).join('')
    || '<li>Add a note on what is going well.</li>';
  const fixes = r.findings.fixes.map((f, i) => `
    <div class="rp-fix">
      <p class="rp-fix-text"><b>${i + 1}.</b> <span contenteditable="true">${esc(f.text)}${many ? ` Seen in ${f.count} of ${f.rated} ${esc(shotName(f.shot).toLowerCase())}s.` : ''}</span></p>
      ${f.drill ? `<div class="rp-drill"><div class="rp-drill-name">Drill: <span contenteditable="true">${esc(f.drill.name)}</span> · <span contenteditable="true">${esc(f.drill.dose)}</span></div><p contenteditable="true">${esc(f.drill.how)}</p></div>` : ''}
    </div>`).join('') || '<p contenteditable="true">No checkpoint stood out as needing work. Add the focus for next lesson here.</p>';
  const charts = r.prog.length
    ? `<div class="progress-charts">${r.prog.map(progressChart).join('')}</div><p class="rp-small">${r.nSessions < 2 ? 'One saved session so far: save more sessions to see a trend.' : `Each point is one saved session (${r.nSessions} so far).`}</p>`
    : '<p class="rp-small">No saved sessions yet. Use "Save session" in the session review to track progress from lesson to lesson.</p>';
  return `
    <header class="rp-head">
      <div>
        <div class="rp-eyebrow">Player report</div>
        <h1 contenteditable="true">${esc(r.student)}</h1>
        <div class="rp-meta">${esc(new Date(r.when).toLocaleDateString(undefined, { dateStyle: 'long' }))} · ${r.n} ${r.n === 1 ? 'stroke' : 'strokes'} · ${esc(r.source)}</div>
      </div>
      <div class="rp-coach"><span contenteditable="true" id="rp-coach" data-placeholder="Coach or academy name">${esc(prefs.coach || '')}</span><small>Stroke Match</small></div>
    </header>
    <table class="rp-table"><thead><tr><th scope="col">Shot</th><th scope="col">Strokes</th><th scope="col">Average</th><th scope="col">${many ? 'First → last' : 'Trend'}</th><th scope="col">Best run</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="rp-cols">
      <section><h2>What's working</h2><ul class="rp-works" contenteditable="true">${works}</ul></section>
      <section><h2>Work on</h2>${fixes}</section>
    </div>
    <section class="rp-progress"><h2>Progress</h2>${charts}</section>
    <section class="rp-notes-sec"><h2>Coach's notes</h2><div class="rp-notes" contenteditable="true" data-placeholder="Tap to add notes for the student or parents."></div></section>
    <footer class="rp-foot">Measured from video with body tracking (Stroke Match). Average is the match score with the reference (0–100), or the share of checkpoints on target. Angles are estimates; hand speed is not racquet speed.</footer>`;
}

function openReport() {
  const r = buildReport();
  if (!r) { showMessage($('analyze-message'), 'Analyze a stroke or a session first, then make the report.', 'error'); return; }
  $('report-page').innerHTML = reportHtml(r);
  $('report-view').hidden = false;
  document.body.classList.add('report-open');
  $('report-view').scrollTop = 0;
  $('rp-coach').addEventListener('input', (e) => { prefs.coach = e.target.textContent.trim(); savePrefs(); });
}
function closeReport() {
  $('report-view').hidden = true;
  document.body.classList.remove('report-open');
}
$('make-report').addEventListener('click', openReport);
$('sr-report').addEventListener('click', openReport);
$('report-close').addEventListener('click', closeReport);
$('report-print').addEventListener('click', () => window.print());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('report-view').hidden) closeReport(); });

// ---------- boot ----------
buildSetup();
refreshSetup();
route();
showDemo();
// Re-render whichever tab is open once the saved data has loaded, so a page
// opened straight on Library or History doesn't show them empty.
reloadData().then(() => {
  if (!location.hash || location.hash === '#analyze') renderCurrent();
  else if (location.hash === '#library') renderLibrary();
  else if (location.hash === '#history') renderHistory();
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
  // When a new version takes over, reload once so the page runs it.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || state.live || bulkAbort) return;
    reloaded = true;
    location.reload();
  });
}
$('app-version').textContent = APP_VERSION;

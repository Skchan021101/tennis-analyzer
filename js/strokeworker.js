// Runs the stroke finder beside the page, so the live camera never waits for it.
import { findHits } from './strokenet.js';

self.onmessage = ({ data }) => {
  try { self.postMessage({ id: data.id, hits: findHits(data.frames, data.opts) }); }
  catch (e) { self.postMessage({ id: data.id, error: String(e?.message || e) }); }
};

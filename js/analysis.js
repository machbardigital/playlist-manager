// BPM aus der 30-Sekunden-Hörprobe schätzen, komplett im Browser.
// Hörprobe: Deezer (über ISRC oder Suche), sonst Apple (iTunes Search API).
// Analyse: web-audio-beat-detector (MIT), gebündelt in vendor/beat-detector.js.
import { analyze } from "../vendor/beat-detector.js";
import { CONFIG } from "./config.js";
import { dzGet, searchCandidates } from "./deezer.js";
import { getMeta, setMeta } from "./store.js";
import { normalize, cleanTitle, similarity } from "./match.js";

const VERSION = 1;
const SETTING = "sl_analysis";

export const analysisEnabled = () => { try { return localStorage.getItem(SETTING) !== "off"; } catch { return true; } };
export const setAnalysisEnabled = (on) => { try { localStorage.setItem(SETTING, on ? "on" : "off"); } catch { /* egal */ } };

const firstArtist = (t) => (t.artists && t.artists[0]) || (t.artist || "").split(",")[0] || "";

async function deezerPreview(t) {
  if (t.isrc) {
    const d = await dzGet(`/track/isrc:${encodeURIComponent(t.isrc)}`);
    if (d && d.preview) return { url: d.preview, src: "deezer" };
  }
  const cands = await searchCandidates(t);
  const c = cands.find((x) => x.preview);
  return c ? { url: c.preview, src: "deezer" } : null;
}

async function itunesPreview(t) {
  const artist = firstArtist(t), title = cleanTitle(t.name);
  const r = await fetch(`https://itunes.apple.com/search?entity=song&limit=10&term=${encodeURIComponent(`${artist} ${title}`)}`);
  if (!r.ok) throw new Error(`Apple-Suche: HTTP ${r.status}`);
  const j = await r.json();
  const dur = (t.durationMs || 0) / 1000;
  let best = null, bestScore = 0;
  for (const x of j.results || []) {
    if (!x.previewUrl) continue;
    const a = similarity(normalize(artist), normalize(x.artistName || ""));
    const ti = similarity(normalize(title), normalize(cleanTitle(x.trackName || "")));
    const dd = dur && x.trackTimeMillis ? Math.abs(x.trackTimeMillis / 1000 - dur) : 0;
    const score = a * 50 + ti * 40 + (dur ? Math.max(0, 10 - dd) : 5);
    if (a >= 0.6 && ti >= 0.7 && (!dur || dd <= 15) && score > bestScore) { best = x; bestScore = score; }
  }
  return best ? { url: best.previewUrl, src: "apple" } : null;
}

let ctxRate = 44100;
async function decode(buf) {
  const ctx = new OfflineAudioContext(1, ctxRate * 35, ctxRate);
  return ctx.decodeAudioData(buf);
}

// Ergebnis: { bpm: Zahl|null, src: "deezer"|"apple"|null }. Wirft nur bei Netzwerkfehlern.
export async function estimateBpm(t) {
  if (!t.id || t.local || t.type !== "track") return { bpm: null, src: null };
  const key = "an:" + t.id;
  const cached = await getMeta(key);
  if (cached && cached.v === VERSION && (cached.bpm != null || Date.now() - (cached.ts || 0) < CONFIG.META_NOTFOUND_RETRY_DAYS * 86400000)) return cached;

  let p = null;
  try { p = await deezerPreview(t); } catch (e) { console.warn("Deezer-Hörprobe", e); }
  if (!p) p = await itunesPreview(t);
  let bpm = null;
  if (p) {
    const res = await fetch(p.url);
    if (!res.ok) throw new Error(`Hörprobe: HTTP ${res.status}`);
    const audio = await decode(await res.arrayBuffer());
    try {
      const v = await analyze(audio, { minTempo: 85, maxTempo: 175 });
      if (Number.isFinite(v) && v > 0) bpm = Math.round(v);
    } catch { bpm = null; } // kein erkennbarer Takt (z. B. Ambient)
  }
  const out = { bpm, src: p ? p.src : null, ts: Date.now(), v: VERSION };
  await setMeta(key, out);
  return out;
}

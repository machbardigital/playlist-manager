// BPM, Tonart und Energie über die freie ReccoBeats-API (ohne Schlüssel, per Spotify-ID, CORS erlaubt).
// Liefert dieselben Werte wie früher Spotifys "audio-features".
import { getMeta, setMeta } from "./store.js";
import { CONFIG } from "./config.js";

const BASE = "https://api.reccobeats.com/v1";
const BATCH = 40;
const META_VERSION = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Camelot-Rad: Tonhöhe 0 = C … 11 = B
const CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];
const NOTE = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "H"];

export function toCamelot(key, mode) {
  if (key == null || key < 0 || key > 11) return null;
  return mode === 1 ? CAMELOT_MAJOR[key] : CAMELOT_MINOR[key];
}

export function keyName(key, mode) {
  if (key == null || key < 0 || key > 11) return "";
  return NOTE[key] + (mode === 1 ? "-Dur" : "-Moll");
}

// Für die Sortierung: 1A, 1B, 2A, 2B …
export function camelotRank(c) {
  const m = /^(\d{1,2})([AB])$/.exec(c || "");
  return m ? parseInt(m[1], 10) * 2 + (m[2] === "B" ? 1 : 0) : null;
}

async function fetchBatch(ids) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${BASE}/audio-features?ids=${ids.join(",")}`, { headers: { Accept: "application/json" } });
    if (res.status === 429) {
      const ra = parseInt(res.headers.get("Retry-After") || "", 10);
      await sleep((Number.isFinite(ra) ? ra : 3 + attempt * 2) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`ReccoBeats HTTP ${res.status}`);
    const j = await res.json();
    const out = {};
    for (const c of j.content || []) {
      const id = (c.href || "").split("/").pop();
      if (id) out[id] = c;
    }
    return out;
  }
  throw new Error("ReccoBeats: Abfragelimit überschritten");
}

function fromApi(c) {
  const bpm = c.tempo > 0 ? Math.round(c.tempo) : null;
  return {
    bpm,
    key: Number.isInteger(c.key) && c.key >= 0 ? c.key : null,
    mode: Number.isInteger(c.mode) ? c.mode : null,
    energy: typeof c.energy === "number" ? c.energy : null,
    danceability: typeof c.danceability === "number" ? c.danceability : null,
  };
}

// tracks: Objekte mit .id. Ruft onTrack(track, features|null) für jeden Titel auf.
export async function loadFeatures(tracks, onTrack, isCancelled = () => false) {
  const todo = [];
  for (const t of tracks) {
    const cached = await getMeta("rb:" + t.id);
    const fresh =
      cached && (cached.v || 0) >= META_VERSION &&
      (cached.found || Date.now() - (cached.ts || 0) < CONFIG.META_NOTFOUND_RETRY_DAYS * 86400000);
    if (fresh) onTrack(t, cached.found ? cached.f : null);
    else todo.push(t);
  }
  for (let i = 0; i < todo.length; i += BATCH) {
    if (isCancelled()) return;
    const part = todo.slice(i, i + BATCH);
    let got;
    try {
      got = await fetchBatch([...new Set(part.map((t) => t.id))]);
    } catch (e) {
      console.warn(e);
      part.forEach((t) => onTrack(t, null, true));
      continue;
    }
    for (const t of part) {
      const c = got[t.id];
      const f = c ? fromApi(c) : null;
      await setMeta("rb:" + t.id, { found: !!f, f, ts: Date.now(), v: META_VERSION });
      onTrack(t, f);
    }
  }
}

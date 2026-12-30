// Gemeinsame setlane-Datenbank für BPM und Tonart (Schlüssel: ISRC).
// Lesen: öffentliche JSON-Dateien im Vercel-Blob-Speicher. Schreiben: /api/contribute auf der Landingpage.
// Geteilt werden nur ISRC, BPM, Tonart und die Quelle (rekordbox oder von Hand), keine Konto- oder Playlist-Daten.
import { getMeta, setMeta } from "./store.js";

export const READ_BASE = "https://e3wrts6iqjyb4hiv.public.blob.vercel-storage.com/v1/";
export const WRITE_URL = "https://setlane.machbar-digital.de/api/contribute";
const SHARE = "sl_share", CID = "sl_cid";
const FOUND_TTL = 3 * 86400000, MISS_TTL = 86400000;

export const shareEnabled = () => { try { return localStorage.getItem(SHARE) !== "off"; } catch { return false; } };
export const setShareEnabled = (on) => { try { localStorage.setItem(SHARE, on ? "on" : "off"); } catch { /* egal */ } };

function cid() {
  try {
    let id = localStorage.getItem(CID);
    if (!id) { id = crypto.randomUUID(); localStorage.setItem(CID, id); }
    return id;
  } catch { return crypto.randomUUID(); }
}

async function fetchOne(isrc) {
  const key = "cdb:" + isrc;
  const c = await getMeta(key);
  if (c && Date.now() - c.ts < (c.agg ? FOUND_TTL : MISS_TTL)) return c.agg;
  let agg = null;
  try {
    const r = await fetch(READ_BASE + isrc + ".json");
    if (r.ok) agg = (await r.json()).agg || null;
    else if (r.status !== 404 && r.status !== 403) return null; // Fehler: nicht cachen
  } catch { return null; }
  await setMeta(key, { agg, ts: Date.now() });
  return agg;
}

// Liefert Map isrc -> { bpm, bpmConf, key, keyConf, n }
export async function lookup(tracks) {
  const isrcs = [...new Set(tracks.map((t) => (t.isrc || "").toUpperCase()).filter((x) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(x)))];
  const out = new Map();
  let i = 0;
  const worker = async () => {
    while (i < isrcs.length) {
      const isrc = isrcs[i++];
      const agg = await fetchOne(isrc);
      if (agg) out.set(isrc, agg);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

// items: [{ isrc, bpm, camelot, src }]. Schickt nur, was noch nicht geschickt wurde. Fehler werden geschluckt.
export async function contribute(items) {
  if (!shareEnabled()) return 0;
  const todo = [];
  for (const it of items) {
    const isrc = (it.isrc || "").toUpperCase();
    if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) || (it.bpm == null && !it.camelot)) continue;
    const sig = `${it.src}|${it.bpm ?? ""}|${it.camelot ?? ""}`;
    const prev = await getMeta("csent:" + isrc);
    if (prev && prev.sig === sig) continue;
    todo.push({ isrc, bpm: it.bpm, camelot: it.camelot, src: it.src, sig });
  }
  let saved = 0;
  for (let i = 0; i < todo.length; i += 200) {
    const part = todo.slice(i, i + 200);
    try {
      const r = await fetch(WRITE_URL, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cid: cid(), items: part.map(({ sig, ...x }) => x) }),
      });
      if (!r.ok) continue;
      saved += (await r.json()).saved || 0;
      for (const x of part) await setMeta("csent:" + x.isrc, { sig: x.sig, ts: Date.now() });
    } catch { /* offline o. Ä. – beim nächsten Mal erneut */ }
  }
  return saved;
}

// ---------- GetSongBPM (über unseren Server, Schlüssel bleibt dort) ----------
export const SONGBPM_URL = "https://setlane.machbar-digital.de/api/songbpm";
const GSB_FOUND_TTL = 30 * 86400000, GSB_MISS_TTL = 7 * 86400000;

// tracks: Titel mit isrc, artist, name. Liefert Map isrc -> { bpm, camelot }
export async function songbpm(tracks) {
  const out = new Map(), todo = [];
  for (const t of tracks) {
    const isrc = (t.isrc || "").toUpperCase();
    if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) continue;
    const c = await getMeta("gsb:" + isrc);
    if (c && Date.now() - c.ts < (c.v ? GSB_FOUND_TTL : GSB_MISS_TTL)) { if (c.v) out.set(isrc, c.v); continue; }
    todo.push({ isrc, artist: t.artist, title: t.name });
  }
  for (let i = 0; i < todo.length; i += 30) {
    const part = todo.slice(i, i + 30);
    let j;
    try {
      const r = await fetch(SONGBPM_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: part }) });
      if (!r.ok) break;
      j = await r.json();
    } catch { break; }
    for (const it of part) {
      if (!(it.isrc in j.results)) continue; // nicht abgefragt (Limit) -> beim nächsten Mal
      const v = j.results[it.isrc];
      await setMeta("gsb:" + it.isrc, { v, ts: Date.now() });
      if (v) out.set(it.isrc, v);
    }
    if (j.limited) break;
  }
  return out;
}

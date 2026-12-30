// POST /api/songbpm – BPM und Tonart aus der GetSongBPM-Datenbank (getsongbpm.com, Backlink auf der Landingpage).
// Body: { items: [{ isrc, artist, title }] } (höchstens 30). Der API-Schlüssel bleibt auf dem Server.
// Ergebnisse werden je ISRC 30 Tage im Blob-Speicher zwischengespeichert, um das Limit (3.000 Abfragen/Stunde) zu schonen.
import { put } from "@vercel/blob";
import { normalize, cleanTitle, similarity, toCamelot } from "../lib/match-lite.js";
import { BLOB_BASE } from "./contribute.js";

const ORIGINS = ["https://machbardigital.github.io", "https://setlane.machbar-digital.de", "http://localhost:8771", "http://localhost:8773"];
const API = "https://api.getsong.co";
const MAX_ITEMS = 30;
const TTL_FOUND = 30 * 86400000, TTL_MISS = 7 * 86400000;
const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cors(req, res) {
  const o = req.headers.origin;
  if (ORIGINS.includes(o)) res.setHeader("Access-Control-Allow-Origin", o);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Max-Age", "86400");
  return ORIGINS.includes(o);
}

let last = 0;
async function gsb(path, key) {
  const wait = last + 400 - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const r = await fetch(`${API}${path}${path.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(key)}`, { headers: { Accept: "application/json" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GetSongBPM ${r.status}`);
  return r.json();
}

async function lookup(it, key) {
  const artist = String(it.artist || "").split(",")[0].trim();
  const title = cleanTitle(it.title);
  if (!artist || !title) return null;
  const q = `song:${title} artist:${artist}`;
  const r = await gsb(`/search/?type=both&limit=10&lookup=${encodeURIComponent(q)}`, key);
  const list = Array.isArray(r && r.search) ? r.search : [];
  let best = null, bestScore = 0;
  for (const s of list) {
    const a = similarity(normalize(artist), normalize(s.artist && s.artist.name));
    const t = similarity(normalize(title), normalize(cleanTitle(s.title)));
    const score = a * 0.5 + t * 0.5;
    if (a >= 0.7 && t >= 0.75 && score > bestScore) { best = s; bestScore = score; }
  }
  if (!best) return null;
  let song = best;
  if (song.tempo == null && song.open_key == null && song.key_of == null && song.id) {
    const d = await gsb(`/song/?id=${encodeURIComponent(song.id)}`, key);
    song = (d && d.song) || song;
  }
  const bpm = Number(song.tempo);
  return {
    id: song.id || null,
    bpm: Number.isFinite(bpm) && bpm >= 40 && bpm <= 250 ? Math.round(bpm) : null,
    camelot: toCamelot(song.open_key, song.key_of),
    score: Math.round(bestScore * 100) / 100,
  };
}

async function cached(isrc) {
  try {
    const r = await fetch(`${BLOB_BASE}/gsb/v1/${isrc}.json?fresh=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return null;
    const c = await r.json();
    return Date.now() - c.ts < (c.found ? TTL_FOUND : TTL_MISS) ? c : null;
  } catch { return null; }
}

export default async function handler(req, res) {
  const allowed = cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Nur POST" });
  if (!allowed) return res.status(403).json({ error: "Herkunft nicht erlaubt" });
  const key = process.env.GETSONGBPM_KEY;
  if (!key) return res.status(500).json({ error: "Server nicht eingerichtet" });

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS)
    .map((x) => ({ isrc: String(x.isrc || "").toUpperCase(), artist: String(x.artist || "").slice(0, 200), title: String(x.title || "").slice(0, 200) }))
    .filter((x) => ISRC_RE.test(x.isrc));
  const results = {};
  let limited = false;
  for (const it of items) {
    const c = await cached(it.isrc);
    if (c) { results[it.isrc] = c.found ? c.v : null; continue; }
    if (limited) continue;
    try {
      const v = await lookup(it, key);
      const found = !!(v && (v.bpm != null || v.camelot));
      results[it.isrc] = found ? v : null;
      await put(`gsb/v1/${it.isrc}.json`, JSON.stringify({ found, v: found ? v : null, ts: Date.now() }), {
        access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 3600,
      });
    } catch (e) {
      console.error("songbpm", it.isrc, e.message);
      if (/401|403|429/.test(e.message)) limited = true; // Limit erreicht: Rest beim nächsten Mal
    }
  }
  return res.status(200).json({ results, limited });
}

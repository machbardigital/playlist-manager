// rekordbox-Sammlung (XML) einlesen, mit Spotify-Titeln abgleichen und Gig-Exporte erzeugen.
// Reine Funktionen ohne DOM, damit sie auch in Node getestet werden können.
import { normalize, cleanTitle } from "./match.js";

// ---------- Tonarten ----------
export const CAMELOT_KEYS = [
  ["1A", "Abm"], ["2A", "Ebm"], ["3A", "Bbm"], ["4A", "Fm"], ["5A", "Cm"], ["6A", "Gm"],
  ["7A", "Dm"], ["8A", "Am"], ["9A", "Em"], ["10A", "Bm"], ["11A", "F#m"], ["12A", "Dbm"],
  ["1B", "B"], ["2B", "F#"], ["3B", "Db"], ["4B", "Ab"], ["5B", "Eb"], ["6B", "Bb"],
  ["7B", "F"], ["8B", "C"], ["9B", "G"], ["10B", "D"], ["11B", "A"], ["12B", "E"],
];
const ENHARMONIC = { "G#m": "1A", "D#m": "2A", "A#m": "3A", "C#m": "12A", "Gb": "2B", "C#": "3B", "G#": "4B", "D#": "5B", "A#": "6B", "Cb": "1B", "Gbm": "11A", "Ebm": "2A" };
const CLASSIC_TO_CAMELOT = Object.fromEntries(CAMELOT_KEYS.map(([c, k]) => [k.toLowerCase(), c]));
for (const [k, c] of Object.entries(ENHARMONIC)) CLASSIC_TO_CAMELOT[k.toLowerCase()] = c;
export const camelotLabel = (c) => { const e = CAMELOT_KEYS.find(([x]) => x === c); return e ? `${c} · ${e[1]}` : ""; };

// Akzeptiert "8A", "08A", "Am", "A min", "F#m", "Db", "Abmaj" …
export function toCamelotAny(s) {
  if (!s) return null;
  const v = String(s).trim();
  const m = /^0?(\d{1,2})\s*([ABab])$/.exec(v);
  if (m) { const n = +m[1]; return n >= 1 && n <= 12 ? `${n}${m[2].toUpperCase()}` : null; }
  const c = /^([A-Ga-g])\s*([#b♯♭]?)\s*(m|min|minor|moll|maj|major|dur)?$/.exec(v);
  if (!c) return null;
  const note = c[1].toUpperCase() + (c[2] === "♯" ? "#" : c[2] === "♭" ? "b" : c[2]);
  const minor = c[3] && /^m(in|inor|oll)?$/i.test(c[3]) && c[3] !== "M";
  return CLASSIC_TO_CAMELOT[(note + (minor ? "m" : "")).toLowerCase()] || null;
}

// ---------- XML ----------
function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
  });
}
const encodeXml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

function attrs(str) {
  const o = {};
  const re = /([A-Za-z_][\w.-]*)="([^"]*)"/g;
  let m;
  while ((m = re.exec(str))) o[m[1]] = decodeXml(m[2]);
  return o;
}

// Liest die COLLECTION einer rekordbox-XML (Datei > Sammlung im xml-Format exportieren).
export function parseRekordboxXml(text) {
  if (!/<DJ_PLAYLISTS[\s>]/.test(text)) throw new Error("Das ist keine rekordbox-XML. In rekordbox: Datei › Sammlung im xml-Format exportieren.");
  const a = text.indexOf("<COLLECTION"), b = text.indexOf("</COLLECTION>");
  const body = a >= 0 ? text.slice(a, b > a ? b : undefined) : "";
  const out = [];
  const re = /<TRACK\s([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(body))) {
    const t = attrs(m[1]);
    if (!t.TrackID || !(t.Name || t.Artist)) continue;
    const bpm = parseFloat(t.AverageBpm);
    out.push({
      id: t.TrackID,
      name: t.Name || "",
      artist: t.Artist || "",
      album: t.Album || "",
      mix: t.Mix || "",
      bpm: Number.isFinite(bpm) && bpm > 0 ? Math.round(bpm * 10) / 10 : null,
      camelot: toCamelotAny(t.Tonality),
      seconds: parseInt(t.TotalTime, 10) || 0,
      location: t.Location || "",
      kind: t.Kind || "",
    });
  }
  return out;
}

// Nur echte Dateien zählen als "vorhanden" (keine Streaming-Einträge).
export const isFile = (e) => /^file:/i.test(e.location || "");

// ---------- Abgleich ----------
const titleKey = (s) => normalize(cleanTitle(s || ""));
const artistTokens = (s) => normalize(s || "").split(" ").filter((w) => w.length > 1 && !["and", "the", "vs", "x"].includes(w));

export function indexLibrary(lib) {
  const byTitle = new Map();
  for (const e of lib) {
    const k = titleKey(e.name);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(e);
  }
  return byTitle;
}

// Liefert den besten Bibliothekseintrag für einen Spotify-Titel oder null.
// Regel: gleicher Kerntitel UND mindestens ein gemeinsames Interpreten-Wort.
// Bevorzugt Dateien vor Streaming-Einträgen und Einträge mit BPM.
export function matchTrack(t, index) {
  const cands = index.get(titleKey(t.name));
  if (!cands) return null;
  const at = new Set(artistTokens(t.artist));
  let best = null, bestScore = -1;
  for (const e of cands) {
    const et = artistTokens(e.artist);
    const shared = et.filter((w) => at.has(w)).length;
    if (!shared) continue;
    const score = shared * 10 + (isFile(e) ? 5 : 0) + (e.bpm ? 2 : 0) + (e.camelot ? 1 : 0);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

export function matchAll(tracks, lib) {
  const index = indexLibrary(lib);
  const res = new Map();
  for (const t of tracks) {
    const e = matchTrack(t, index);
    if (e) res.set(t, e);
  }
  return res;
}

// ---------- Exporte ----------
export function shopLinks(t) {
  const q = encodeURIComponent(`${(t.artist || "").split(",")[0]} ${cleanTitle(t.name)}`.trim());
  return {
    beatport: `https://www.beatport.com/search?q=${q}`,
    bandcamp: `https://bandcamp.com/search?q=${q}&item_type=t`,
    traxsource: `https://www.traxsource.com/search?term=${q}`,
  };
}

export function filePath(location) {
  let p = decodeURIComponent(String(location || "").replace(/^file:\/\/localhost/i, "").replace(/^file:\/\//i, ""));
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1); // Windows: /C:/… -> C:/…
  return p;
}

// Playlist-XML zum Import in rekordbox (Ansicht „rekordbox xml“). Nur vorhandene Dateien.
export function buildRekordboxXml(name, entries, version = "") {
  const files = entries.filter(isFile);
  const tracks = files.map((e, i) =>
    `    <TRACK TrackID="${i + 1}" Name="${encodeXml(e.name)}" Artist="${encodeXml(e.artist)}" Album="${encodeXml(e.album)}"` +
    ` TotalTime="${e.seconds || 0}"${e.bpm ? ` AverageBpm="${e.bpm.toFixed(2)}"` : ""}${e.camelot ? ` Tonality="${e.camelot}"` : ""}` +
    ` Location="${encodeXml(e.location)}"/>`).join("\n");
  const keys = files.map((_, i) => `        <TRACK Key="${i + 1}"/>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="setlane" Version="${encodeXml(version)}" Company="machbar digital"/>
  <COLLECTION Entries="${files.length}">
${tracks}
  </COLLECTION>
  <PLAYLISTS>
    <NODE Type="0" Name="ROOT" Count="1">
      <NODE Name="${encodeXml(name)}" Type="1" KeyType="0" Entries="${files.length}">
${keys}
      </NODE>
    </NODE>
  </PLAYLISTS>
</DJ_PLAYLISTS>
`;
}

export function buildM3u(entries) {
  const lines = ["#EXTM3U"];
  for (const e of entries.filter(isFile)) {
    lines.push(`#EXTINF:${e.seconds || -1},${e.artist} - ${e.name}`);
    lines.push(filePath(e.location));
  }
  return lines.join("\r\n") + "\r\n";
}

// Tap-Tempo: Zeitstempel in ms -> BPM (Mittel der letzten Abstände) oder null.
export function tapBpm(times) {
  if (times.length < 4) return null;
  const last = times.slice(-9);
  const gaps = [];
  for (let i = 1; i < last.length; i++) gaps.push(last[i] - last[i - 1]);
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  if (!(avg > 200 && avg < 2000)) return null;
  return Math.round(60000 / avg);
}

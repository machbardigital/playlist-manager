// Kleine Abgleich-Helfer für Server-Funktionen (Auszug aus js/match.js der App).
export function normalize(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Zusätze wie "(Original Mix)", "- Radio Edit", "feat. …", "Remastered 2011" entfernen
export function cleanTitle(s) {
  return String(s || "")
    .replace(/\s*[([][^)\]]*\b(feat|ft|with|remaster|remastered|original mix|extended mix|radio edit|edit|mix|version|live)\b[^)\]]*[)\]]/gi, "")
    .replace(/\s+-\s+.*\b(remaster|remastered|original mix|extended mix|radio edit|edit|version|mix)\b.*$/i, "")
    .replace(/\s+(feat\.?|ft\.?)\s+.*$/i, "")
    .trim();
}

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) { const b = s.slice(i, i + 2); out.set(b, (out.get(b) || 0) + 1); }
  return out;
}

// Dice-Koeffizient 0..1
export function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, total = 0;
  for (const [k, n] of A) { total += n; if (B.has(k)) inter += Math.min(n, B.get(k)); }
  for (const n of B.values()) total += n;
  return total ? (2 * inter) / total : 0;
}

const CAMELOT_MAJ = { C: 8, G: 9, D: 10, A: 11, E: 12, B: 1, "F#": 2, GB: 2, "C#": 3, DB: 3, "G#": 4, AB: 4, "D#": 5, EB: 5, "A#": 6, BB: 6, F: 7 };
const CAMELOT_MIN = { A: 8, E: 9, B: 10, "F#": 11, GB: 11, "C#": 12, DB: 12, "G#": 1, AB: 1, "D#": 2, EB: 2, "A#": 3, BB: 3, F: 4, C: 5, G: 6, D: 7 };

// Open Key ("1d", "8m") oder klassisch ("Em", "F♯m", "Bb") -> Camelot
export function toCamelot(openKey, keyOf) {
  const ok = /^(\d{1,2})\s*([dm])$/i.exec(String(openKey || "").trim());
  if (ok) {
    const n = +ok[1];
    if (n >= 1 && n <= 12) return `${((n + 6) % 12) + 1}${ok[2].toLowerCase() === "m" ? "A" : "B"}`;
  }
  const m = /^([A-Ga-g])\s*([#b♯♭]?)\s*(m|min|minor)?$/.exec(String(keyOf || "").trim());
  if (!m) return null;
  const note = (m[1] + (m[2] === "♯" ? "#" : m[2] === "♭" ? "b" : m[2])).toUpperCase();
  const n = (m[3] ? CAMELOT_MIN : CAMELOT_MAJ)[note];
  return n ? `${n}${m[3] ? "A" : "B"}` : null;
}

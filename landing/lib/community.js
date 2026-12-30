// Gemeinsame Datenbank: Beiträge zusammenführen (reine Funktionen, auch in Node-Tests nutzbar).
// Ein Datensatz pro ISRC:
// { isrc, c: [{ id, s, b, k, t }], agg: { bpm, bpmConf, key, keyConf, n } }
//   id = zufällige Installations-ID (pseudonym), s = Quelle ("rekordbox" | "manual"),
//   b = BPM, k = Camelot, t = Zeitstempel

export const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
export const CAMELOT_RE = /^(?:[1-9]|1[0-2])[AB]$/;
const WEIGHT = { rekordbox: 3, manual: 1 };
export const MAX_CONTRIB = 50;

export function cleanItem(it) {
  if (!it || typeof it !== "object") return null;
  const isrc = String(it.isrc || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!ISRC_RE.test(isrc)) return null;
  const s = it.src === "rekordbox" ? "rekordbox" : it.src === "manual" ? "manual" : null;
  if (!s) return null;
  let b = Number(it.bpm);
  b = Number.isFinite(b) && b >= 40 && b <= 250 ? Math.round(b * 10) / 10 : null;
  const k = CAMELOT_RE.test(String(it.camelot || "")) ? String(it.camelot) : null;
  if (b == null && !k) return null;
  return { isrc, s, b, k };
}

// Tempo in einen gemeinsamen Bereich falten, damit 64 und 128 als gleich gelten
const fold = (b) => { let v = b; while (v < 85) v *= 2; while (v > 175) v /= 2; return v; };

function cluster(values, eq) {
  // values: [{ v, w, id }] -> bester Cluster nach Gewicht
  const groups = [];
  for (const x of values) {
    const g = groups.find((g) => eq(g.v, x.v));
    if (g) { g.items.push(x); g.w += x.w; } else groups.push({ v: x.v, w: x.w, items: [x] });
  }
  groups.sort((a, b) => b.w - a.w);
  return groups;
}

function confidence(best, total) {
  if (!best) return null;
  const ids = new Set(best.items.map((x) => x.id));
  const fromRb = best.items.some((x) => x.s === "rekordbox");
  const share = best.w / total;
  if (share < 0.6) return "strittig";
  if (fromRb && (ids.size >= 2 || total === best.w)) return "bestätigt";
  if (ids.size >= 2) return "bestätigt";
  return "einzeln";
}

export function aggregate(contribs) {
  const bpms = contribs.filter((c) => c.b != null).map((c) => ({ v: fold(c.b), raw: c.b, w: WEIGHT[c.s] || 1, id: c.id, s: c.s }));
  const keys = contribs.filter((c) => c.k).map((c) => ({ v: c.k, w: WEIGHT[c.s] || 1, id: c.id, s: c.s }));
  const bg = cluster(bpms, (a, b) => Math.abs(a - b) <= 1.05);
  const kg = cluster(keys, (a, b) => a === b);
  const bTot = bpms.reduce((a, x) => a + x.w, 0), kTot = keys.reduce((a, x) => a + x.w, 0);
  let bpm = null;
  if (bg[0]) {
    // Wert aus rekordbox bevorzugen, sonst Mittel, und auf ganze BPM runden, wenn nahe dran
    const rb = bg[0].items.filter((x) => x.s === "rekordbox");
    const src = rb.length ? rb : bg[0].items;
    const avg = src.reduce((a, x) => a + x.raw, 0) / src.length;
    bpm = Math.abs(avg - Math.round(avg)) < 0.15 ? Math.round(avg) : Math.round(avg * 10) / 10;
  }
  return {
    bpm,
    bpmConf: confidence(bg[0], bTot),
    key: kg[0] ? kg[0].v : null,
    keyConf: confidence(kg[0], kTot),
    n: new Set(contribs.map((c) => c.id)).size,
  };
}

// Neuen Beitrag einer Installation einarbeiten (ersetzt deren früheren Beitrag)
export function merge(record, isrc, id, item, now = Date.now()) {
  const rec = record && Array.isArray(record.c) ? record : { isrc, c: [] };
  const c = rec.c.filter((x) => x.id !== id);
  c.push({ id, s: item.s, b: item.b, k: item.k, t: now });
  c.sort((a, b) => b.t - a.t);
  const kept = c.slice(0, MAX_CONTRIB);
  return { isrc, c: kept, agg: aggregate(kept), updated: now };
}

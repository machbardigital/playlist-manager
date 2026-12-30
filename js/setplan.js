// DJ-Set-Planer: ordnet Titel nach Tonart (Camelot), Tempo und gewünschtem Verlauf.
// Reine Funktionen ohne DOM, damit sie testbar bleiben.

function parseCamelot(c) {
  const m = /^(\d{1,2})([AB])$/.exec(c || "");
  return m ? { n: parseInt(m[1], 10), l: m[2] } : null;
}

// Abstand zweier Camelot-Zahlen auf dem Kreis (0..6)
function wheelDist(a, b) {
  const d = Math.abs(a - b) % 12;
  return Math.min(d, 12 - d);
}

// Wie gut passen zwei Tonarten? 0 = gleich, 1 = Nachbar, 2.5 = Energiewechsel (+2), 5 = passt nicht, 3 = unbekannt
export function keyCost(a, b) {
  const x = parseCamelot(a), y = parseCamelot(b);
  if (!x || !y) return 3;
  const d = wheelDist(x.n, y.n);
  if (d === 0 && x.l === y.l) return 0;
  if (d === 0) return 1; // 8A <-> 8B
  if (d === 1 && x.l === y.l) return 1; // 8A -> 9A
  if (d === 2 && x.l === y.l) return 2.5; // Energiesprung 8A -> 10A
  return 5;
}

// Tempo-Abstand, halbes/doppeltes Tempo zählt als passend (z. B. 70 und 140)
export function bpmGap(a, b) {
  if (a == null || b == null) return null;
  return Math.min(Math.abs(a - b), Math.abs(a - 2 * b), Math.abs(2 * a - b));
}

function bpmCost(a, b, maxJump) {
  const g = bpmGap(a, b);
  if (g == null) return 3;
  if (g <= 2) return 0;
  if (g <= maxJump) return (g / maxJump) * 2;
  return 6 + (g - maxJump) / 3;
}

// Bewertung eines Übergangs: "good" | "ok" | "hard" | "unknown"
export function rateTransition(a, b, maxJump = 6) {
  const g = bpmGap(a.bpm, b.bpm);
  const k = keyCost(a.camelot, b.camelot);
  if (g == null || !a.camelot || !b.camelot) return "unknown";
  if (k <= 1 && g <= maxJump) return "good";
  if (k <= 2.5 && g <= maxJump * 1.5) return "ok";
  if (k <= 1 && g <= maxJump * 2) return "ok";
  return "hard";
}

// Zielwert für das Tempo an Position p (0..1)
export function targetBpm(shape, p, lo, hi) {
  if (shape === "rising") return lo + (hi - lo) * p;
  if (shape === "wave") return p < 0.7 ? lo + (hi - lo) * (p / 0.7) : hi - (hi - lo) * 0.45 * ((p - 0.7) / 0.3);
  return (lo + hi) / 2; // "steady"
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q;
  const a = Math.floor(i), b = Math.ceil(i);
  return sorted[a] + (sorted[b] - sorted[a]) * (i - a);
}

function stepCost(prev, cand, p, opts, lo, hi) {
  const w = opts.harmonic ? 1.6 : 0.6;
  const curve = cand.bpm == null ? 3 : Math.abs(cand.bpm - targetBpm(opts.shape, p, lo, hi)) / 3;
  return keyCost(prev.camelot, cand.camelot) * w + bpmCost(prev.bpm, cand.bpm, opts.maxJump) + curve;
}

/**
 * Baut ein Set.
 * @param tracks Titel mit bpm, camelot (optional energy)
 * @param opts { shape: "rising"|"wave"|"steady", maxJump: Zahl, harmonic: bool, startIndex: Zahl|null }
 * @returns { order: Titel[], stats: { good, ok, hard, unknown, missing } }
 */
export function buildSet(tracks, opts = {}) {
  const o = { shape: "rising", maxJump: 6, harmonic: true, startIndex: null, ...opts };
  const known = tracks.filter((t) => t.bpm != null);
  const missing = tracks.filter((t) => t.bpm == null);
  if (!known.length) return { order: tracks.slice(), stats: summarize(tracks, o.maxJump, missing.length) };

  const sorted = known.map((t) => t.bpm).sort((a, b) => a - b);
  // Ausreißer (Intros, Halftime) nicht den Verlauf bestimmen lassen
  const lo = quantile(sorted, 0.1), hi = quantile(sorted, 0.9);

  let start;
  const chosen = o.startIndex != null ? tracks[o.startIndex] : null;
  if (chosen && chosen.bpm != null) start = chosen;
  else if (o.shape === "steady") {
    const mid = (lo + hi) / 2;
    start = known.reduce((best, t) => (Math.abs(t.bpm - mid) < Math.abs(best.bpm - mid) ? t : best), known[0]);
  } else {
    start = known.reduce((best, t) => (t.bpm < best.bpm ? t : best), known[0]);
  }

  const n = known.length;
  const posP = (i) => i / Math.max(1, n - 1);
  const w = o.harmonic ? 1.6 : 0.6;
  const trans = (a, b) => keyCost(a.camelot, b.camelot) * w + bpmCost(a.bpm, b.bpm, o.maxJump);
  const curve = (t, i) => (o.shape === "steady" ? 0 : Math.abs(t.bpm - targetBpm(o.shape, posP(i), lo, hi)) / 6);

  let order;
  if (o.shape === "steady") {
    // Gleichmäßig: von der Mitte aus immer den am besten passenden nächsten Titel
    const rest = new Set(known.filter((t) => t !== start));
    order = [start];
    while (rest.size) {
      const prev = order[order.length - 1];
      let best = null, bestCost = Infinity;
      for (const c of rest) {
        const cost = stepCost(prev, c, 0.5, o, lo, hi);
        if (cost < bestCost) { bestCost = cost; best = c; }
      }
      order.push(best);
      rest.delete(best);
    }
  } else {
    // Gerüst: Titel nach Tempo auf die Positionen des Zielverlaufs verteilen (Rang gegen Rang)
    const slots = [...Array(n).keys()].sort((a, b) => targetBpm(o.shape, posP(a), lo, hi) - targetBpm(o.shape, posP(b), lo, hi) || a - b);
    const byBpm = known.slice().sort((a, b) => a.bpm - b.bpm);
    order = new Array(n);
    slots.forEach((slot, r) => (order[slot] = byBpm[r]));
    // Starttitel vorgegeben: an Position 0 tauschen
    if (chosen && chosen.bpm != null && order[0] !== chosen) {
      const j = order.indexOf(chosen);
      [order[0], order[j]] = [order[j], order[0]];
    }
  }

  // Nachbesserung: Titel in einem kleinen Fenster tauschen, wenn Übergänge plus Verlauf besser werden
  const local = (i) => {
    let c = curve(order[i], i);
    if (i > 0) c += trans(order[i - 1], order[i]);
    if (i < n - 1) c += trans(order[i], order[i + 1]);
    return c;
  };
  const fixed0 = 1; // Starttitel bleibt vorne
  for (let pass = 0; pass < 12; pass++) {
    let improved = false;
    for (let i = fixed0; i < n; i++) {
      for (let j = i + 1; j < Math.min(n, i + 8); j++) {
        const before = local(i) + local(j) - (j === i + 1 ? trans(order[i], order[j]) : 0);
        [order[i], order[j]] = [order[j], order[i]];
        const after = local(i) + local(j) - (j === i + 1 ? trans(order[i], order[j]) : 0);
        if (after + 0.01 < before) improved = true;
        else [order[i], order[j]] = [order[j], order[i]];
      }
    }
    if (!improved) break;
  }

  const full = order.concat(missing);
  return { order: full, stats: summarize(full, o.maxJump, missing.length) };
}

export function summarize(order, maxJump = 6, missing = 0) {
  const s = { good: 0, ok: 0, hard: 0, unknown: 0, missing };
  for (let i = 1; i < order.length; i++) s[rateTransition(order[i - 1], order[i], maxJump)]++;
  return s;
}

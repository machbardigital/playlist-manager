// Ausführen: node tests/match.test.mjs
import assert from "node:assert/strict";
import {
  cleanTitle, parseImportText, scoreCandidate, findDuplicates, planReorder, planRemoval, spreadShuffle, normalize,
} from "../js/match.js";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log("✓", name); };

test("cleanTitle entfernt Versionszusätze", () => {
  assert.equal(cleanTitle("Wonderwall - 2011 Remaster"), "Wonderwall");
  assert.equal(cleanTitle("Imagine - Remastered 2010"), "Imagine");
  assert.equal(cleanTitle("Song (feat. Someone)"), "Song");
  assert.equal(cleanTitle("Insomnia - Radio Edit"), "Insomnia");
  assert.equal(cleanTitle("99 Luftballons"), "99 Luftballons");
  assert.equal(cleanTitle("21 Guns"), "21 Guns");
  assert.equal(cleanTitle("Part 2 - The Return"), "Part 2 - The Return");
  assert.equal(cleanTitle("For An Angel - PvD's E-Werk Club Mix"), "For An Angel");
  assert.equal(cleanTitle("Walhalla [ASOT 353] **ASOT Radio Classic** - Original Mix"), "Walhalla");
  assert.equal(cleanTitle("Liquid Skies (Throwback) (WYM137) - Original Mix"), "Liquid Skies");
  assert.equal(cleanTitle("Greece 2000 (Mixed)"), "Greece 2000");
});

test("parseImportText: Text mit Nummern und Spotify-Links", () => {
  const r = parseImportText("1. Faithless - Insomnia\n02) Robert Miles – Children\nhttps://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=x\n# Kommentar\n99 Luftballons");
  assert.equal(r.length, 4);
  assert.deepEqual([r[0].artist, r[0].title], ["Faithless", "Insomnia"]);
  assert.deepEqual([r[1].artist, r[1].title], ["Robert Miles", "Children"]);
  assert.equal(r[2].uri, "spotify:track:4uLU6hMCjMI75M1A2tKUQC");
  assert.equal(r[3].title, "99 Luftballons");
});

test("parseImportText: eigener CSV-Export", () => {
  const csv = "Position;Titel;Kuenstler;BPM;Jahr;Dauer;Spotify_URI\n1;Insomnia;Faithless;127;1995;3:35;spotify:track:4uLU6hMCjMI75M1A2tKUQC\n2;\"Children; Dream\";Robert Miles;137;1995;4:00;";
  const r = parseImportText(csv);
  assert.equal(r.length, 2);
  assert.equal(r[0].uri, "spotify:track:4uLU6hMCjMI75M1A2tKUQC");
  assert.equal(r[1].title, "Children; Dream");
  assert.equal(r[1].artist, "Robert Miles");
});

test("scoreCandidate bevorzugt Original vor Live/Karaoke", () => {
  const e = { artist: "Faithless", title: "Insomnia" };
  const orig = { name: "Insomnia", artist: "Faithless", artists: ["Faithless"], playable: true };
  const live = { name: "Insomnia - Live at Alexandra Palace", artist: "Faithless", artists: ["Faithless"], playable: true };
  const kara = { name: "Insomnia (Karaoke Version)", artist: "Karaoke Hits", artists: ["Karaoke Hits"], playable: true };
  assert.ok(scoreCandidate(e, orig) >= 90);
  assert.equal(scoreCandidate(e, live), 0);
  assert.ok(scoreCandidate(e, kara) < 40);
});

test("findDuplicates: URI, ISRC, Text+Dauer", () => {
  const t = [
    { uri: "a", name: "X", artist: "A", isrc: "I1", durationMs: 200000 },
    { uri: "b", name: "Y", artist: "B", durationMs: 180000 },
    { uri: "a", name: "X", artist: "A", isrc: "I1", durationMs: 200000 },
    { uri: "c", name: "X - 2011 Remaster", artist: "A", isrc: "I1", durationMs: 201000 },
    { uri: "d", name: "Y", artist: "B", durationMs: 400000 }, // Extended -> kein Duplikat
    { uri: "e", name: "Y", artist: "B", durationMs: 181000 },
  ];
  assert.deepEqual(findDuplicates(t), [2, 3, 5]);
});

test("planReorder erzeugt korrekte Zielreihenfolge", () => {
  for (let run = 0; run < 200; run++) {
    const items = Array.from({ length: 1 + Math.floor(Math.random() * 40) }, (_, i) => ({ i }));
    const target = items.slice().sort(() => Math.random() - 0.5);
    const ops = planReorder(items, target);
    const sim = items.slice();
    for (const op of ops) {
      // Spotify-Semantik: Element an range_start vor insert_before einfügen (insert_before < range_start)
      assert.ok(op.insertBefore < op.rangeStart);
      const [x] = sim.splice(op.rangeStart, 1);
      sim.splice(op.insertBefore, 0, x);
    }
    assert.deepEqual(sim, target);
    assert.ok(ops.length <= items.length);
  }
});

test("planRemoval behält nicht markierte Duplikate", () => {
  const t = ["a", "b", "a", "c", "a"].map((uri) => ({ uri }));
  const p = planRemoval(t, [2]); // nur das mittlere "a" löschen
  assert.deepEqual(p.uris, ["a"]);
  assert.deepEqual(p.finalList.map((x) => x.uri), ["a", "b", "c", "a"]);
  assert.deepEqual(p.reinserts, [{ uri: "a", position: 0 }, { uri: "a", position: 3 }]);
  // Simulation: alle "a" löschen, dann aufsteigend einfügen
  const sim = t.filter((x) => x.uri !== "a").map((x) => x.uri);
  for (const r of p.reinserts) sim.splice(r.position, 0, r.uri);
  assert.deepEqual(sim, ["a", "b", "c", "a"]);
});

test("spreadShuffle vermeidet gleiche Interpreten nebeneinander", () => {
  const t = [];
  for (let i = 0; i < 30; i++) t.push({ artist: ["A", "B", "C"][i % 3], name: "s" + i });
  for (let run = 0; run < 50; run++) {
    const s = spreadShuffle(t);
    assert.equal(s.length, t.length);
    for (let i = 1; i < s.length; i++) assert.notEqual(normalize(s[i].artist), normalize(s[i - 1].artist));
  }
});

import { keyCost, bpmGap, rateTransition, buildSet, summarize } from "../js/setplan.js";

test("keyCost: Camelot-Nachbarn", () => {
  assert.equal(keyCost("8A", "8A"), 0);
  assert.equal(keyCost("8A", "8B"), 1);
  assert.equal(keyCost("8A", "9A"), 1);
  assert.equal(keyCost("12A", "1A"), 1);
  assert.equal(keyCost("8A", "10A"), 2.5);
  assert.equal(keyCost("8A", "3B"), 5);
  assert.equal(keyCost(null, "3B"), 3);
});

test("bpmGap erkennt halbes Tempo", () => {
  assert.equal(bpmGap(70, 140), 0);
  assert.equal(bpmGap(124, 128), 4);
  assert.equal(bpmGap(null, 128), null);
});

test("buildSet: aufbauend, harmonisch, nichts geht verloren", () => {
  const keys = ["8A","9A","10A","11A","12A","1A","2A","3A"];
  const t = keys.map((k, i) => ({ name: "t" + i, bpm: 120 + i * 2, camelot: k }));
  const shuffled = [t[5], t[2], t[7], t[0], t[3], t[6], t[1], t[4], { name: "ohne", bpm: null, camelot: null }];
  const r = buildSet(shuffled, { shape: "rising", maxJump: 6, harmonic: true });
  assert.equal(r.order.length, shuffled.length);
  assert.equal(new Set(r.order).size, shuffled.length);
  assert.deepEqual(r.order.slice(0, 8).map((x) => x.name), t.map((x) => x.name));
  assert.equal(r.order[8].name, "ohne");
  assert.equal(r.stats.good, 7);
  assert.equal(r.stats.missing, 1);
});

test("buildSet: Welle steigt und fällt, Startvorgabe wird beachtet", () => {
  const t = [];
  for (let i = 0; i < 20; i++) t.push({ name: "w" + i, bpm: 118 + i, camelot: ((i % 12) + 1) + "A" });
  const r = buildSet(t, { shape: "wave", maxJump: 6, harmonic: false });
  const peak = r.order.reduce((m, x, i) => (x.bpm > r.order[m].bpm ? i : m), 0);
  assert.ok(peak > 8 && peak < 19, "Höhepunkt liegt im hinteren Drittel, nicht ganz am Ende: " + peak);
  const s = buildSet(t, { shape: "rising", startIndex: 5 });
  assert.equal(s.order[0].name, "w5");
});

test("rateTransition", () => {
  assert.equal(rateTransition({ bpm: 124, camelot: "8A" }, { bpm: 126, camelot: "9A" }), "good");
  assert.equal(rateTransition({ bpm: 124, camelot: "8A" }, { bpm: 126, camelot: "10A" }), "ok");
  assert.equal(rateTransition({ bpm: 124, camelot: "8A" }, { bpm: 140, camelot: "3B" }), "hard");
  assert.equal(rateTransition({ bpm: 124, camelot: null }, { bpm: 126, camelot: "8A" }), "unknown");
  assert.equal(summarize([{ bpm: 1, camelot: "8A" }]).good, 0);
});

console.log(`\n${n} Tests bestanden.`);

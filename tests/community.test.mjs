// Ausführen: node tests/community.test.mjs
import assert from "node:assert/strict";
import { cleanItem, merge, aggregate } from "../landing/lib/community.js";
let n = 0; const test = (name, fn) => { fn(); n++; console.log("✓", name); };

test("cleanItem prüft ISRC, BPM, Camelot und Quelle", () => {
  assert.deepEqual(cleanItem({ isrc: "gb-abc-24-00001", bpm: 126.04, camelot: "8A", src: "rekordbox" }), { isrc: "GBABC2400001", s: "rekordbox", b: 126, k: "8A" });
  assert.equal(cleanItem({ isrc: "X", bpm: 120, src: "manual" }), null);
  assert.equal(cleanItem({ isrc: "GBABC2400001", bpm: 300, camelot: "13A", src: "manual" }), null);
  assert.equal(cleanItem({ isrc: "GBABC2400001", bpm: 120, src: "analysis" }), null);
});

test("ein rekordbox-Beitrag gilt als bestätigt, ein manueller als einzeln", () => {
  let r = merge(null, "GBABC2400001", "a", { s: "rekordbox", b: 125.98, k: "8A" });
  assert.equal(r.agg.bpm, 126); assert.equal(r.agg.bpmConf, "bestätigt"); assert.equal(r.agg.keyConf, "bestätigt");
  r = merge(null, "GBABC2400001", "a", { s: "manual", b: 126, k: null });
  assert.equal(r.agg.bpmConf, "einzeln"); assert.equal(r.agg.key, null);
});

test("zwei übereinstimmende manuelle Beiträge sind bestätigt, halbes Tempo zählt gleich", () => {
  let r = merge(null, "GBABC2400001", "a", { s: "manual", b: 128, k: "5A" });
  r = merge(r, "GBABC2400001", "b", { s: "manual", b: 64, k: "5A" });
  assert.equal(r.agg.bpmConf, "bestätigt"); assert.equal(r.agg.keyConf, "bestätigt"); assert.equal(r.agg.n, 2);
});

test("Widerspruch: rekordbox gewinnt, gleiche Installation ersetzt ihren Beitrag", () => {
  let r = merge(null, "GBABC2400001", "a", { s: "manual", b: 120, k: "1A" });
  r = merge(r, "GBABC2400001", "b", { s: "rekordbox", b: 124, k: "2A" });
  assert.equal(r.agg.bpm, 124); assert.equal(r.agg.key, "2A");
  r = merge(r, "GBABC2400001", "a", { s: "manual", b: 124, k: "2A" });
  assert.equal(r.c.length, 2); assert.equal(r.agg.bpmConf, "bestätigt");
});

test("aggregate bei 1:1 ohne rekordbox ist strittig", () => {
  const a = aggregate([{ id: "a", s: "manual", b: 120, k: "1A" }, { id: "b", s: "manual", b: 126, k: "2A" }]);
  assert.equal(a.bpmConf, "strittig"); assert.equal(a.keyConf, "strittig");
});
console.log(`\n${n} Tests bestanden.`);

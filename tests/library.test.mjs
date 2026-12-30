// Ausführen: node tests/library.test.mjs
import assert from "node:assert/strict";
import { parseRekordboxXml, toCamelotAny, matchAll, isFile, buildRekordboxXml, buildM3u, filePath, tapBpm, shopLinks } from "../js/library.js";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log("✓", name); };

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="rekordbox" Version="7.2.18" Company="AlphaTheta"/>
  <COLLECTION Entries="4">
    <TRACK TrackID="11" Name="I Want Your Soul (Original Mix)" Artist="Armand Van Helden" Album="Ibiza" Kind="MP3 File" TotalTime="402" AverageBpm="125.98" Tonality="8A" Location="file://localhost/C:/Music/Armand%20Van%20Helden%20-%20I%20Want%20Your%20Soul.mp3">
      <TEMPO Inizio="0.025" Bpm="126.00" Metro="4/4" Battito="1"/>
    </TRACK>
    <TRACK TrackID="12" Name="Cola" Artist="CamelPhat &amp; Elderbrook" TotalTime="370" AverageBpm="122.00" Tonality="F#m" Location="file://localhost/Users/miguel/Music/Cola.aiff"/>
    <TRACK TrackID="13" Name="Losing It" Artist="FISHER" AverageBpm="125.00" Tonality="Db" Location="spotify:track:abc"/>
    <TRACK TrackID="14" Name="Ohne Werte" Artist="Niemand"/>
  </COLLECTION>
  <PLAYLISTS><NODE Type="0" Name="ROOT" Count="0"/></PLAYLISTS>
</DJ_PLAYLISTS>`;

test("toCamelotAny versteht Camelot und klassische Notation", () => {
  assert.equal(toCamelotAny("8A"), "8A");
  assert.equal(toCamelotAny("08b"), "8B");
  assert.equal(toCamelotAny("Am"), "8A");
  assert.equal(toCamelotAny("F#m"), "11A");
  assert.equal(toCamelotAny("Db"), "3B");
  assert.equal(toCamelotAny("C#"), "3B");
  assert.equal(toCamelotAny("G#m"), "1A");
  assert.equal(toCamelotAny("Abm"), "1A");
  assert.equal(toCamelotAny("C"), "8B");
  assert.equal(toCamelotAny("13A"), null);
  assert.equal(toCamelotAny(""), null);
});

test("parseRekordboxXml liest COLLECTION inkl. Entities, BPM und Tonart", () => {
  const lib = parseRekordboxXml(XML);
  assert.equal(lib.length, 4);
  assert.equal(lib[0].bpm, 126);
  assert.equal(lib[0].camelot, "8A");
  assert.equal(lib[1].artist, "CamelPhat & Elderbrook");
  assert.equal(lib[1].camelot, "11A");
  assert.equal(lib[3].bpm, null);
  assert.ok(isFile(lib[0]) && isFile(lib[1]) && !isFile(lib[2]));
  assert.throws(() => parseRekordboxXml("<html></html>"), /keine rekordbox-XML/);
});

test("matchAll: Kerntitel + gemeinsamer Interpret, Fassungen werden erkannt", () => {
  const lib = parseRekordboxXml(XML);
  const tracks = [
    { name: "I Want Your Soul", artist: "Armand Van Helden" },
    { name: "Cola - Extended Mix", artist: "CamelPhat, Elderbrook" },
    { name: "Losing It", artist: "FISHER" },
    { name: "Cola", artist: "Jemand Anderes" },
    { name: "Unbekannt", artist: "Armand Van Helden" },
  ];
  const m = matchAll(tracks, lib);
  assert.equal(m.get(tracks[0]).id, "11");
  assert.equal(m.get(tracks[1]).id, "12");
  assert.equal(m.get(tracks[2]).id, "13");
  assert.ok(!m.has(tracks[3]), "anderer Interpret darf nicht passen");
  assert.ok(!m.has(tracks[4]));
});

test("buildRekordboxXml: nur Dateien, Reihenfolge, gültige Struktur", () => {
  const lib = parseRekordboxXml(XML);
  const xml = buildRekordboxXml("setlane – Test & Co", [lib[1], lib[2], lib[0]], "2.3.0");
  const back = parseRekordboxXml(xml);
  assert.equal(back.length, 2);
  assert.equal(back[0].name, "Cola");
  assert.equal(back[1].bpm, 126);
  assert.match(xml, /Name="setlane – Test &amp; Co" Type="1" KeyType="0" Entries="2"/);
  assert.match(xml, /<TRACK Key="1"\/>\s*<TRACK Key="2"\/>/);
});

test("buildM3u und filePath für Windows und macOS", () => {
  assert.equal(filePath("file://localhost/C:/Music/A%20B.mp3"), "C:/Music/A B.mp3");
  assert.equal(filePath("file://localhost/Users/m/Cola.aiff"), "/Users/m/Cola.aiff");
  const lib = parseRekordboxXml(XML);
  const m3u = buildM3u(lib);
  assert.match(m3u, /^#EXTM3U\r\n#EXTINF:402,Armand Van Helden - I Want Your Soul \(Original Mix\)\r\nC:\/Music\/Armand Van Helden - I Want Your Soul.mp3/);
  assert.ok(!m3u.includes("spotify:"));
});

test("tapBpm und shopLinks", () => {
  assert.equal(tapBpm([0, 500, 1000]), null);
  assert.equal(tapBpm([0, 469, 938, 1407, 1876]), 128);
  const l = shopLinks({ name: "Cola - Extended Mix", artist: "CamelPhat, Elderbrook" });
  assert.equal(l.beatport, "https://www.beatport.com/search?q=CamelPhat%20Cola");
});

console.log(`\n${n} Tests bestanden.`);

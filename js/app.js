import * as auth from "./auth.js";
import * as sp from "./spotify.js";
import * as store from "./store.js";
import { CONFIG } from "./config.js";
import { getBpm } from "./deezer.js";
import { loadFeatures, toCamelot, keyName, camelotRank } from "./reccobeats.js";
import { buildSet, rateTransition, bpmGap, keyCost } from "./setplan.js";
import { findDuplicates, planReorder, planRemoval, spreadShuffle, normalize } from "./match.js";
import { $, $$, esc, fmtDuration, fmtDate, status, progress, modal, alertBox, confirmBox, promptBox, saveFile, safeFileName } from "./ui.js";
import { initImport, refreshImportTargets } from "./importer.js";
import * as community from "./community.js";
import { estimateBpm, analysisEnabled, setAnalysisEnabled } from "./analysis.js";
import { parseRekordboxXml, matchAll, isFile, shopLinks, buildRekordboxXml, buildM3u, tapBpm, CAMELOT_KEYS, camelotLabel } from "./library.js";

// ---------------- Zustand ----------------
export const S = {
  user: null,
  playlists: [],
  pl: null,          // Metadaten der aktuellen Playlist
  canEdit: false,
  original: [],      // Reihenfolge wie in Spotify
  ordered: [],       // aktuelle (evtl. sortierte) Reihenfolge aller Titel
  view: [],          // ordered nach Filter
  sel: new Set(),    // ausgewählte Track-Objekte
  dups: new Set(),
  sortKey: null,
  tab: "manage",
  sortAsc: {},
  enrichGen: 0,
  rowOf: new Map(),
  lastClicked: null,
  overrides: new Map(), // Spotify-ID -> { bpm, camelot } von Hand
  lib: null,            // rekordbox-Sammlung { ts, filename, entries }
  libMatch: new Map(),  // Track-Objekt -> Bibliothekseintrag
  community: new Map(), // ISRC -> Werte aus der gemeinsamen Datenbank
};

// ---------------- Allgemein ----------------
let busyDepth = 0;
export async function withBusy(fn) {
  busyDepth++;
  document.body.classList.add("busy");
  try {
    return await fn();
  } catch (e) {
    handleError(e);
  } finally {
    busyDepth--;
    if (!busyDepth) document.body.classList.remove("busy");
    progress(0, null);
  }
}

export function handleError(e) {
  console.error(e);
  if (e instanceof auth.AuthRequiredError) {
    showLogin();
    status("Bitte neu anmelden.", "err");
    return;
  }
  status(`Fehler: ${e.message || e}`, "err");
  alertBox("Fehler", e.message || String(e));
}

function showLogin() {
  $("#viewApp").hidden = true;
  $("#selBar").hidden = true;
  $("#btnBackups").hidden = true;
  $(".bottom-nav").hidden = true;
  $$(".topbar .tabs").forEach((n) => (n.hidden = true));
  $("#viewLogin").hidden = false;
  $("#userName").textContent = "";
  $("#userName").hidden = true;
  $("#loginRedirect").textContent = auth.getRedirectUri();
}

function showApp() {
  $("#viewLogin").hidden = true;
  $("#viewApp").hidden = false;
  $("#btnBackups").hidden = false;
  $(".bottom-nav").hidden = false;
  $$(".topbar .tabs").forEach((n) => (n.hidden = false));
}

// ---------------- Themes ----------------
const THEMES = { kontrast: "Kontrast", midnight: "Midnight", studio: "Studio", vinyl: "Vinyl" };
const THEME_COLOR = { kontrast: "#000000", midnight: "#0B0D12", studio: "#F5F6F8", vinyl: "#16110D" };
function currentTheme() { const t = document.documentElement.dataset.theme; return THEMES[t] ? t : "kontrast"; }
function setTheme(t) {
  if (!THEMES[t]) t = "kontrast";
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("cc_theme", t); } catch {}
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = THEME_COLOR[t];
  $$("[data-theme-btn]").forEach((b) => { b.classList.toggle("on", b.dataset.themeBtn === t); b.setAttribute("aria-pressed", String(b.dataset.themeBtn === t)); });
}
function camelotHue(c) { const n = parseInt(c, 10); return Number.isFinite(n) ? ((n - 1) * 30 + 150) % 360 : 0; }

const isOwnerOf = (p) => !!(S.user && p && p.ownerId === S.user.id);
const canEditPl = (p) => isOwnerOf(p) || !!(p && p.collaborative);

// ---------------- Playlists ----------------
async function loadPlaylists(selectId) {
  status("Lade Playlists…", "info");
  S.playlists = await sp.myPlaylists();
  renderPlaylistSelect(selectId);
  refreshImportTargets();
  status(`${S.playlists.length} Playlists geladen.`, "ok");
}

function plLabel(p) {
  const tag = isOwnerOf(p) ? "" : p.collaborative ? " [kollaborativ]" : ` [von ${p.ownerName}]`;
  const cnt = p.total != null ? ` (${p.total})` : "";
  const dupName = S.playlists.filter((x) => x.name === p.name && x.id !== p.id).length > 0 ? ` · ${p.id.slice(0, 4)}` : "";
  return `${p.name}${cnt}${tag}${dupName}`;
}

function renderPlaylistSelect(selectId) {
  const sel = $("#selPlaylist");
  const own = S.playlists.filter((p) => canEditPl(p));
  const other = S.playlists.filter((p) => !canEditPl(p));
  const opt = (p) => `<option value="${esc(p.id)}">${esc(plLabel(p))}</option>`;
  sel.innerHTML =
    `<option value="">– Playlist wählen –</option>` +
    (own.length ? `<optgroup label="Eigene & kollaborative">${own.map(opt).join("")}</optgroup>` : "") +
    (other.length ? `<optgroup label="Gespeichert (nur lesbar, falls Spotify es erlaubt)">${other.map(opt).join("")}</optgroup>` : "");
  if (selectId) sel.value = selectId;
  renderSidebar();
}

function renderSidebar() {
  const q = normalize($("#plSearch").value || "");
  const match = (p) => !q || normalize(p.name).includes(q);
  const item = (p) => `<button class="pl-item${S.pl && S.pl.id === p.id ? " on" : ""}" data-id="${esc(p.id)}" title="${esc(plLabel(p))}"><span class="n">${esc(p.name)}</span><span class="c">${p.total ?? ""}</span></button>`;
  const own = S.playlists.filter((p) => canEditPl(p) && match(p));
  const other = S.playlists.filter((p) => !canEditPl(p) && match(p));
  $("#plList").innerHTML =
    (own.length ? `<p class="label pl-group">Eigene</p>${own.map(item).join("")}` : "") +
    (other.length ? `<p class="label pl-group">Gespeichert · nur lesen</p>${other.map(item).join("")}` : "") +
    (!own.length && !other.length ? `<p class="muted small" style="padding:8px">Keine Treffer.</p>` : "");
}

function hasUnsavedOrder() {
  return S.canEdit && orderChanged();
}

async function openPlaylist(id) {
  if (hasUnsavedOrder()) {
    const ok = await confirmBox("Ungespeicherte Sortierung", "Die neue Reihenfolge wurde noch nicht in Spotify gespeichert. Verwerfen?", "Verwerfen", "danger");
    if (!ok) { $("#selPlaylist").value = S.pl ? S.pl.id : ""; renderHead(); return; }
  }
  await withBusy(() => loadTracks(id));
}

async function loadTracks(id) {
  S.enrichGen++;
  S.sel.clear();
  S.dups.clear();
  S.sortKey = null;
  S.original = S.ordered = S.view = [];
  renderTable();
  if (!id) { S.pl = null; updateUi(); return; }

  status("Lade Playlist…", "info");
  let meta;
  try {
    meta = await sp.playlistMeta(id);
  } catch (e) {
    if (e.status === 404) throw new Error("Playlist nicht gefunden (falsche ID oder privat).");
    throw e;
  }
  S.pl = meta;
  S.canEdit = canEditPl(meta);

  let items;
  try {
    items = await sp.playlistItems(id, (n, total) => { status(`Lade Titel… ${n}/${total ?? "?"}`, "info"); progress(n, total); });
  } catch (e) {
    if (e.status === 403 || e.status === 404) {
      updateUi();
      $("#plInfo").textContent = `„${meta.name}“ von ${meta.ownerName}`;
      await alertBox(
        "Titel nicht lesbar",
        "Spotify erlaubt Apps im Development Mode seit Februar 2026 nur noch, Titel aus eigenen oder kollaborativen Playlists zu lesen.\n\n" +
          "Workaround: Playlist in der Spotify-App öffnen, alle Titel markieren (Desktop: Strg+A) und per „Zu Playlist hinzufügen“ in eine eigene Playlist kopieren. Diese kannst du hier dann bearbeiten."
      );
      status("Fremde Playlist – Titel von Spotify gesperrt.", "err");
      return;
    }
    throw e;
  }
  S.original = items;
  S.ordered = items.slice();
  matchLibrary();
  items.forEach((t) => { if (t.id && !t.local && t.type === "track" && t.bpm == null) t.bpmState = "pending"; });
  applyFilter();
  updateUi();
  status(`${items.length} Titel geladen${S.canEdit ? "" : " (nur lesen)"}.`, "ok");
  enrich();
}

// ---------------- Eigene Werte und rekordbox ----------------
const roundBpm = (b) => (b == null ? null : Math.abs(b - Math.round(b)) < 0.05 ? Math.round(b) : Math.round(b * 10) / 10);

// Reihenfolge der Quellen: von Hand > rekordbox-Analyse > ReccoBeats/Deezer
function applyKnownValues(t) {
  const ov = t.id ? S.overrides.get(t.id) : null;
  const le = S.libMatch.get(t) || null;
  t.owned = le && isFile(le) ? le : null;
  if (ov && ov.bpm != null) { t.bpm = roundBpm(ov.bpm); t.bpmSource = "manual"; t.bpmState = "done"; }
  else if (le && le.bpm != null) { t.bpm = roundBpm(le.bpm); t.bpmSource = "rekordbox"; t.bpmState = "done"; }
  if (ov && ov.camelot) { t.camelot = ov.camelot; t.keySource = "manual"; t.keyLocked = true; }
  else if (le && le.camelot) { t.camelot = le.camelot; t.keySource = "rekordbox"; t.keyLocked = true; }
  // Gemeinsame Datenbank: bestätigte Werte gehen vor ReccoBeats, einzelne füllen nur Lücken (siehe enrich)
  const cv = t.isrc ? S.community.get(t.isrc.toUpperCase()) : null;
  if (cv) {
    if (!(ov && ov.bpm != null) && !(le && le.bpm != null) && cv.bpm != null && cv.bpmConf === "bestätigt") { t.bpm = cv.bpm; t.bpmSource = "community"; t.bpmState = "done"; }
    if (!t.keyLocked && cv.key && cv.keyConf === "bestätigt") { t.camelot = cv.key; t.key = null; t.keySource = "community"; t.keyLocked = true; }
  }
}

function fillFromCommunitySingles(t) {
  const cv = t.isrc ? S.community.get(t.isrc.toUpperCase()) : null;
  if (!cv) return;
  if (t.bpm == null && cv.bpm != null && cv.bpmConf === "einzeln") { t.bpm = cv.bpm; t.bpmSource = "community1"; t.bpmState = "done"; }
  if (!t.camelot && cv.key && cv.keyConf === "einzeln") { t.camelot = cv.key; t.keySource = "community1"; }
}

// rekordbox-Werte der erkannten Titel anonym in die gemeinsame Datenbank geben
function shareLibraryValues() {
  const items = [];
  for (const [t, e] of S.libMatch) if (t.isrc && (e.bpm != null || e.camelot)) items.push({ isrc: t.isrc, bpm: e.bpm, camelot: e.camelot, src: "rekordbox" });
  if (items.length) community.contribute(items).then((n) => { if (n) console.info(`setlane-Datenbank: ${n} Werte aus rekordbox geteilt`); });
}

function matchLibrary() {
  S.libMatch = S.lib && S.lib.entries ? matchAll(S.original.filter((t) => t.type === "track"), S.lib.entries) : new Map();
  S.original.forEach(applyKnownValues);
  shareLibraryValues();
}

const isMissing = (t) => t.id && !t.local && t.type === "track" && (t.bpm == null || !t.camelot);

async function loadLibraryFile(file) {
  const entries = parseRekordboxXml(await file.text());
  if (!entries.length) throw new Error("In der Datei stehen keine Titel.");
  S.lib = { ts: Date.now(), filename: file.name, entries };
  await store.saveLibrary(S.lib);
  matchLibrary();
  applyFilter();
  if (S.tab === "set") renderSetForm();
  const files = entries.filter(isFile).length;
  status(`rekordbox-Sammlung geladen: ${entries.length} Titel (${files} Dateien)${S.pl ? `, ${S.libMatch.size} davon in dieser Playlist erkannt` : ""}.`, "ok");
}

function keyOptions(cur) {
  return `<option value="">unbekannt</option>` + CAMELOT_KEYS.map(([c, k]) => `<option value="${c}"${c === cur ? " selected" : ""}>${c} · ${k}</option>`).join("");
}

const SRC_TEXT = { getsongbpm: "GetSongBPM", reccobeats: "ReccoBeats", community: "setlane-Datenbank, bestätigt", community1: "setlane-Datenbank, ein Beitrag", isrc: "Deezer", search: "Deezer", analysis: "geschätzt aus der Hörprobe", manual: "von Hand", rekordbox: "aus rekordbox", deezer: "Deezer", version: "andere Fassung (Deezer)" };

// Dialog zum Nachtragen. queue: { pos, total } für den Durchlauf durch fehlende Werte.
function editValues(t, queue = null) {
  const links = shopLinks(t);
  const hasOv = S.overrides.has(t.id);
  const src = [t.bpm != null ? `BPM ${SRC_TEXT[t.bpmSource] || t.bpmSource || ""}` : "", t.camelot ? `Tonart ${SRC_TEXT[t.keySource] || "ReccoBeats"}` : ""].filter(Boolean).join(" · ");
  let taps = [];
  const collect = (root, act) => {
    const raw = root.querySelector("#evBpm").value.replace(",", ".").trim();
    const bpm = raw === "" ? null : parseFloat(raw);
    if (bpm != null && !(bpm >= 40 && bpm <= 250)) { root.querySelector("#evErr").textContent = "BPM bitte zwischen 40 und 250."; return undefined; }
    return { act, bpm, camelot: root.querySelector("#evKey").value || null };
  };
  const buttons = queue
    ? [{ label: "Fertig", value: { act: "done" } }, { label: "Überspringen", value: { act: "skip" } }, { label: "Speichern & weiter", kind: "primary", value: (r) => collect(r, "save") }]
    : [{ label: "Abbrechen", value: null }, ...(hasOv ? [{ label: "Zurücksetzen", value: { act: "reset" } }] : []), { label: "Speichern", kind: "primary", value: (r) => collect(r, "save") }];
  return modal({
    title: queue ? `Werte nachtragen · ${queue.pos} von ${queue.total}` : "BPM und Tonart",
    html: `<p><b>${esc(t.artist)} – ${esc(t.name)}</b>${t.owned ? ` <span class="badge ok">Datei</span>` : ""}</p>
      <div class="row wrap"><a class="btn small" href="https://open.spotify.com/track/${esc(t.id)}" target="_blank" rel="noopener">In Spotify anhören</a>
      <a class="btn small" href="${links.beatport}" target="_blank" rel="noopener">Auf Beatport nachsehen</a></div>
      <label class="muted small" for="evBpm">BPM</label>
      <div class="row wrap"><input id="evBpm" class="input num" type="text" inputmode="decimal" value="${t.bpm ?? ""}" style="width:90px" />
        <button type="button" class="btn" id="evTap">Tippen</button>
        <button type="button" class="btn small ghost" id="evHalf" title="Halbes Tempo">÷2</button>
        <button type="button" class="btn small ghost" id="evDouble" title="Doppeltes Tempo">×2</button>
        <span id="evTapInfo" class="muted small"></span></div>
      <p class="muted small" style="margin:4px 0 10px">Titel abspielen und im Takt der Bassdrum auf „Tippen“ drücken. Ab vier Schlägen steht der Wert im Feld.</p>
      <label class="muted small" for="evKey">Tonart (Camelot)</label>
      <select id="evKey" class="input">${keyOptions(t.camelot)}</select>
      <p id="evErr" class="small" style="color:var(--danger);margin:6px 0 0"></p>
      ${src ? `<p class="muted small" style="margin:6px 0 0">Bisher: ${esc(src)}</p>` : ""}`,
    buttons,
    onOpen: (root) => {
      const inp = root.querySelector("#evBpm");
      root.querySelector("#evTap").onclick = () => {
        const now = performance.now();
        if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
        taps.push(now);
        const b = tapBpm(taps);
        root.querySelector("#evTapInfo").textContent = b ? `${b} BPM (${taps.length} Schläge)` : `${taps.length} …`;
        if (b) inp.value = b;
      };
      const scale = (f) => { const v = parseFloat(inp.value.replace(",", ".")); if (v) inp.value = roundBpm(v * f); };
      root.querySelector("#evHalf").onclick = () => scale(0.5);
      root.querySelector("#evDouble").onclick = () => scale(2);
    },
  });
}

async function saveValues(t, r) {
  if (r.act === "reset") {
    S.overrides.delete(t.id);
    await store.setOverride(t.id, null);
    if (t.bpmSource === "manual") { t.bpm = null; t.bpmSource = null; t.bpmState = "error"; }
    if (t.keySource === "manual") { t.camelot = null; t.keySource = null; t.keyLocked = false; }
    applyKnownValues(t);
    return;
  }
  const prev = S.overrides.get(t.id) || {};
  const bpm = r.bpm != null && (r.bpm !== t.bpm || prev.bpm != null) ? r.bpm : null;
  const camelot = r.camelot && (r.camelot !== t.camelot || prev.camelot) ? r.camelot : null;
  const v = bpm != null || camelot ? { bpm, camelot, ts: Date.now() } : null;
  if (v) S.overrides.set(t.id, v); else S.overrides.delete(t.id);
  await store.setOverride(t.id, v);
  applyKnownValues(t);
  if (v && t.isrc) community.contribute([{ isrc: t.isrc, bpm: v.bpm, camelot: v.camelot, src: "manual" }]);
}

async function actEditSelected() {
  const t = S.view.find((x) => S.sel.has(x));
  if (!t) return;
  if (!t.id || t.local) return alertBox("Nicht möglich", "Für lokale Dateien und Podcasts können keine Werte gespeichert werden.");
  const r = await editValues(t);
  if (!r) return;
  await saveValues(t, r);
  refreshRow(t);
  updateUi();
  status(r.act === "reset" ? "Eigene Werte entfernt. Fehlende Werte werden beim nächsten Laden neu abgefragt." : `Gespeichert: ${t.artist} – ${t.name}${t.bpm != null ? ` · ${t.bpm} BPM` : ""}${t.camelot ? ` · ${t.camelot}` : ""}.`, "ok");
}

async function actFillMissing() {
  const queue = S.view.filter(isMissing);
  if (!queue.length) return status("Alle Titel haben BPM und Tonart.", "ok");
  let saved = 0;
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    const r = await editValues(t, { pos: i + 1, total: queue.length });
    if (!r || r.act === "done") break;
    if (r.act === "save") { await saveValues(t, r); saved++; refreshRow(t); }
  }
  updateUi();
  if (S.tab === "set") renderSetForm();
  status(saved ? `${saved} Titel ergänzt. Die Werte gelten auch in anderen Playlists mit demselben Titel.` : "Nichts geändert.", saved ? "ok" : "info");
}

// ---------------- Gig-Export ----------------
async function actGigExport(tracks, name) {
  const list = tracks.filter((t) => t.type === "track" || t.local);
  if (!list.length) return alertBox("Keine Titel", "Es sind keine Titel geladen.");
  const owned = list.filter((t) => t.owned);
  const missing = list.filter((t) => !t.owned);
  const base = safeFileName(name);
  const shopRow = (t) => { const l = shopLinks(t); return `<li><span>${esc(t.artist)} – ${esc(t.name)}</span> <span class="shop-links"><a href="${l.beatport}" target="_blank" rel="noopener">Beatport</a> <a href="${l.bandcamp}" target="_blank" rel="noopener">Bandcamp</a> <a href="${l.traxsource}" target="_blank" rel="noopener">Traxsource</a></span></li>`; };
  const libInfo = S.lib
    ? `<div class="chips" style="margin:6px 0 10px"><span class="chip">${owned.length} von ${list.length} als Datei vorhanden</span>${missing.length ? `<span class="chip warn">${missing.length} fehlen</span>` : ""}</div>
       <p class="muted small">Abgleich mit „${esc(S.lib.filename)}“ vom ${fmtDate(S.lib.ts)} (${S.lib.entries.length} Titel). <label class="link-btn file-btn">Neu laden<input type="file" id="gigLib" accept=".xml,text/xml,application/xml" hidden></label></p>`
    : `<p class="muted small">Lade deine rekordbox-Sammlung, dann zeigt setlane, welche Titel du schon als Datei hast, und baut daraus eine Playlist für USB und CDJ. In rekordbox: <b>Datei › Sammlung im xml-Format exportieren</b>. Die Datei bleibt auf diesem Gerät.</p>
       <label class="btn small file-btn">rekordbox-Sammlung laden (XML)<input type="file" id="gigLib" accept=".xml,text/xml,application/xml" hidden></label>`;
  const buttons = [{ label: "Schließen", value: null }, { label: "Kaufliste (CSV)", value: "csv" }];
  if (owned.length) buttons.push({ label: "M3U", value: "m3u" }, { label: "rekordbox-Playlist (XML)", value: "xml", kind: "primary" });
  const r = await modal({
    title: "Gig-Export",
    html: `<p>„${esc(name)}“ · ${list.length} Titel in Set-Reihenfolge</p>${libInfo}
      ${missing.length ? `<p class="label" style="margin-top:12px">${S.lib ? "Fehlt noch · Kaufliste" : "Kaufliste"}</p><ol class="shop">${missing.map(shopRow).join("")}</ol>` : `<p class="muted small">Alle Titel sind als Datei vorhanden.</p>`}
      <p class="muted small">Die Links öffnen die Suche im jeweiligen Shop. Spotify-Titel selbst lassen sich nicht als Datei exportieren.</p>`,
    buttons,
    onOpen: (root) => {
      root.querySelector("#gigLib").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        root.remove();
        await withBusy(() => loadLibraryFile(f));
        actGigExport(tracks, name);
      });
    },
  });
  if (r === "csv") {
    const head = ["Position", "Kuenstler", "Titel", "ISRC", "BPM", "Camelot", "Status", "Beatport", "Bandcamp", "Traxsource"];
    const rows = list.map((t, i) => { const l = shopLinks(t); return [i + 1, t.artist, t.name, t.isrc, t.bpm ?? "", t.camelot ?? "", t.owned ? "vorhanden" : S.lib ? "fehlt" : "", l.beatport, l.bandcamp, l.traxsource]; });
    await saveFile(`${base}_kaufliste.csv`, "text/csv;charset=utf-8", "\uFEFF" + [head, ...rows].map((x) => x.map(csvCell).join(";")).join("\r\n"));
  } else if (r === "m3u") {
    await saveFile(`${base}.m3u8`, "audio/x-mpegurl", buildM3u(owned.map((t) => t.owned)));
  } else if (r === "xml") {
    await saveFile(`${base}_rekordbox.xml`, "application/xml", buildRekordboxXml(`setlane – ${name}`, owned.map((t) => t.owned), CONFIG.APP_VERSION));
  }
  if (r) status(r === "xml" ? `rekordbox-Playlist mit ${owned.length} Titeln erstellt. Import in rekordbox: Einstellungen › Erweitert › rekordbox xml, dann links unter „rekordbox xml“.` : "Export erstellt.", "ok");
}

// ---------------- Ansicht ----------------
function getFilter() {
  const num = (id) => { const v = parseInt($(id).value, 10); return Number.isFinite(v) ? v : null; };
  return { text: normalize($("#fText").value), bpmMin: num("#fBpmMin"), bpmMax: num("#fBpmMax"), yMin: num("#fYearMin"), yMax: num("#fYearMax") };
}

function filterActive() {
  const f = getFilter();
  return !!(f.text || f.bpmMin != null || f.bpmMax != null || f.yMin != null || f.yMax != null);
}

function applyFilter() {
  const f = getFilter();
  S.view = S.ordered.filter((t) => {
    if (f.text && !normalize(`${t.name} ${t.artist} ${t.album || ""}`).includes(f.text)) return false;
    if ((f.bpmMin != null || f.bpmMax != null) && t.bpm == null) return false;
    if (f.bpmMin != null && t.bpm < f.bpmMin) return false;
    if (f.bpmMax != null && t.bpm > f.bpmMax) return false;
    if ((f.yMin != null || f.yMax != null) && t.year == null) return false;
    if (f.yMin != null && t.year < f.yMin) return false;
    if (f.yMax != null && t.year > f.yMax) return false;
    return true;
  });
  for (const t of [...S.sel]) if (!S.view.includes(t)) S.sel.delete(t);
  renderTable();
  updateUi();
}

function orderChanged() {
  if (S.ordered.length !== S.original.length) return false;
  for (let i = 0; i < S.ordered.length; i++) if (S.ordered[i] !== S.original[i]) return true;
  return false;
}

function rowHtml(t, i) {
  const badges =
    (t.explicit ? `<span class="badge e">E</span>` : "") +
    (t.local ? `<span class="badge">lokal</span>` : "") +
    (t.owned ? `<span class="badge ok" title="In deiner rekordbox-Sammlung als Datei vorhanden">Datei</span>` : "") +
    (t.type === "episode" ? `<span class="badge">Podcast</span>` : "") +
    (!t.playable && !t.local ? `<span class="badge w" title="In deinem Land nicht abspielbar">nicht verfügbar</span>` : "");
  const bpm = t.bpm != null ? (t.bpmSource === "version" ? `<span title="BPM einer anderen Fassung desselben Titels">≈${t.bpm}</span>` : t.bpmSource === "analysis" ? `<span class="bpm-est" title="geschätzt aus der 30-Sekunden-Hörprobe">≈${t.bpm}</span>` : t.bpmSource === "manual" || t.bpmSource === "rekordbox" || t.bpmSource === "community" ? `<span class="bpm-own" title="${SRC_TEXT[t.bpmSource]}">${t.bpm}</span>` : t.bpmSource ? `<span title="Quelle: ${esc(SRC_TEXT[t.bpmSource] || t.bpmSource)}">${t.bpm}</span>` : t.bpm) : t.bpmState === "pending" ? `<span class="bpm-pending">…</span>` : "–";
  const cls = [S.sel.has(t) ? "sel" : "", S.dups.has(t) ? "dup" : "", !t.playable && !t.local ? "na" : ""].join(" ");
  return `<tr data-i="${i}" class="${cls}">
    <td class="c-num">${i + 1}</td>
    <td><div class="t-name">${esc(t.name)}${badges}</div><div class="t-artist">${esc(t.artist)}${spLink(t)}</div></td>
    <td class="c-bpm">${bpm}</td>
    <td class="c-key">${t.camelot ? `<span class="key" style="--h:${camelotHue(t.camelot)}" title="${esc((keyName(t.key, t.mode) || camelotLabel(t.camelot)) + " · Quelle: " + (SRC_TEXT[t.keySource] || "ReccoBeats"))}">${t.camelot}</span>` : `<span class="muted">–</span>`}</td>
    <td class="c-energy">${t.energy != null ? `<span class="energy" title="Energie ${Math.round(t.energy * 100)} %"><span style="width:${Math.round(t.energy * 100)}%"></span></span>` : ""}</td>
    <td class="c-year">${t.year ?? "–"}</td><td class="c-dur">${fmtDuration(t.durationMs)}</td></tr>`;
}

function renderTable() {
  const tb = $("#tbody");
  tb.innerHTML = S.view.map(rowHtml).join("");
  S.rowOf = new Map();
  [...tb.children].forEach((tr, i) => S.rowOf.set(S.view[i], tr));
  $("#emptyHint").hidden = S.view.length > 0;
  $("#emptyHint").textContent = S.pl ? (S.ordered.length ? "Keine Titel passen zum Filter." : "Keine Titel.") : "Wähle eine Playlist.";
}

function refreshRow(t) {
  const tr = S.rowOf.get(t);
  if (!tr) return;
  const i = +tr.dataset.i;
  const tmp = document.createElement("tbody");
  tmp.innerHTML = rowHtml(t, i);
  const nr = tmp.firstElementChild;
  tr.replaceWith(nr);
  S.rowOf.set(t, nr);
}

function updateUi() {
  const has = !!S.pl;
  $$(".needs-edit").forEach((b) => (b.disabled = !has || !S.canEdit));
  $("#btnSaveOrder").disabled = !has || !S.canEdit || !orderChanged();
  for (const id of ["#btnClone", "#btnOpen", "#btnExport", "#btnUnfollow", "#btnViewAsPlaylist", "#btnDuplicates", "#btnGig"]) $(id).disabled = !has;
  $$("[data-sort]").forEach((b) => b.classList.toggle("active", b.dataset.sort === S.sortKey));
  if (has) {
    const owner = isOwnerOf(S.pl) ? "eigene Playlist" : S.pl.collaborative ? "kollaborativ" : `von ${S.pl.ownerName} – nur lesen`;
    $("#plInfo").textContent = S.canEdit ? "" : `${owner}: Sortieren und Filtern geht, Speichern nicht.`;
  } else $("#plInfo").textContent = "";
  renderHead();

  const n = S.sel.size;
  $("#selBar").hidden = n === 0 || S.tab !== "manage";
  document.body.classList.toggle("has-selbar", n > 0);
  $("#selCount").textContent = `${n} ausgewählt`;
  $("#selUp").disabled = $("#selDown").disabled = !S.canEdit || n !== 1;
  $("#selRemove").disabled = !S.canEdit || n === 0;
  $("#selEdit").disabled = n !== 1;
}

function renderHead() {
  const has = !!S.pl;
  $("#plTitle").textContent = has ? S.pl.name : "Wähle eine Playlist";
  $("#plEyebrow").textContent = has ? (isOwnerOf(S.pl) ? "Eigene Playlist" : S.pl.collaborative ? "Kollaborative Playlist" : `Von ${S.pl.ownerName} · nur lesen`) : "Bibliothek";
  $$(".pl-item").forEach((b) => b.classList.toggle("on", has && b.dataset.id === S.pl.id));
  if (!has || !S.original.length) { $("#plChips").innerHTML = ""; $("#curveCard").hidden = true; return; }
  const bpms = S.original.map((t) => t.bpm).filter((x) => x != null);
  const totalMs = S.original.reduce((a, t) => a + (t.durationMs || 0), 0);
  const h = Math.floor(totalMs / 3600000), m = Math.round((totalMs % 3600000) / 60000);
  const chips = [`${S.original.length} Titel`, h ? `${h} Std ${m} Min` : `${m} Min`];
  if (bpms.length) chips.push(`Ø ${Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length)} BPM`);
  const est = S.original.filter((t) => t.bpm != null && (t.bpmSource === "analysis" || t.bpmSource === "version")).length;
  if (bpms.length < S.original.length || est) chips.push(`BPM ${bpms.length}/${S.original.length}${est ? ` · ${est} geschätzt` : ""}`);
  const keyKnown = S.original.filter((t) => t.camelot).length;
  if (keyKnown) chips.push(`Tonart ${keyKnown}/${S.original.length}`);
  let html = chips.map((c) => `<span class="chip">${esc(c)}</span>`).join("");
  if (orderChanged()) html += `<span class="chip warn">Reihenfolge nicht gespeichert</span>`;
  const miss = S.original.some((t) => t.bpmState === "pending") ? 0 : S.original.filter(isMissing).length;
  if (miss) html += `<button type="button" class="chip act" id="chipFill">${miss} Titel ergänzen</button>`;
  $("#plChips").innerHTML = html;

  // BPM-Verlauf der aktuellen Ansicht, auf max. 48 Balken verdichtet
  const seq = S.view.map((t) => t.bpm).filter((x) => x != null);
  if (seq.length < 3) { $("#curveCard").hidden = true; return; }
  const lo = Math.min(...seq), hi = Math.max(...seq);
  const N = Math.min(48, seq.length), bars = [];
  for (let i = 0; i < N; i++) {
    const part = seq.slice(Math.floor((i * seq.length) / N), Math.floor(((i + 1) * seq.length) / N));
    bars.push(part.reduce((a, b) => a + b, 0) / part.length);
  }
  $("#bpmCurve").innerHTML = bars.map((b) => `<span style="height:${hi === lo ? 50 : Math.round(15 + ((b - lo) / (hi - lo)) * 85)}%"></span>`).join("");
  $("#curveRange").textContent = `${Math.round(lo)}–${Math.round(hi)} BPM`;
  $("#curveCard").hidden = false;
}

// ---------------- Sortieren ----------------
const sorters = {
  bpm: (t) => t.bpm,
  year: (t) => t.year,
  name: (t) => (t.name || "").toLocaleLowerCase("de"),
  artist: (t) => (t.artist || "").toLocaleLowerCase("de"),
  added: (t) => (t.addedAt ? Date.parse(t.addedAt) : null),
  key: (t) => camelotRank(t.camelot),
  energy: (t) => t.energy,
};
const defaultAsc = { bpm: true, year: true, name: true, artist: true, added: false, key: true, energy: true };

function sortBy(key) {
  if (!S.pl) return;
  if (key === "original") {
    S.ordered = S.original.slice();
    S.sortKey = null;
    status("Original-Reihenfolge.", "ok");
  } else if (key === "shuffle") {
    S.ordered = spreadShuffle(S.original);
    S.sortKey = "shuffle";
    status("Gemischt (kein Interpret direkt hintereinander, soweit möglich).", "ok");
  } else {
    const asc = S.sortKey === key ? !S.sortAsc[key] : defaultAsc[key];
    S.sortAsc[key] = asc;
    S.sortKey = key;
    const f = sorters[key];
    const known = S.original.filter((t) => f(t) != null);
    const missing = S.original.filter((t) => f(t) == null);
    known.sort((a, b) => {
      const x = f(a), y = f(b);
      const c = typeof x === "string" ? x.localeCompare(y, "de") : x - y;
      return asc ? c : -c;
    });
    S.ordered = known.concat(missing);
    status(`Sortiert nach ${key} ${asc ? "↑" : "↓"} (fehlende Werte am Ende).`, "ok");
  }
  applyFilter();
}

// ---------------- BPM-Anreicherung ----------------
async function enrich() {
  const gen = ++S.enrichGen;
  const t0 = Date.now();
  const cand = S.original.filter((t) => t.id && !t.local && t.type === "track");
  cand.forEach((t) => { if (t.bpm == null) t.bpmState = "pending"; });
  renderTable();

  // 0) Gemeinsame setlane-Datenbank (Analysen ganzer Titel aus rekordbox, bestätigte Eingaben)
  try {
    const got = await community.lookup(cand);
    if (gen !== S.enrichGen) return;
    for (const [k, v] of got) S.community.set(k, v);
    if (got.size) { cand.forEach(applyKnownValues); renderTable(); }
  } catch (e) { console.warn("setlane-Datenbank", e); }

  // 1) ReccoBeats: BPM, Tonart, Energie in Paketen zu 40 Titeln
  let rbDone = 0;
  await loadFeatures(cand, (t, f) => {
    if (gen !== S.enrichGen) return;
    rbDone++;
    if (f) {
      if (f.bpm != null && t.bpm == null) { t.bpm = f.bpm; t.bpmSource = "reccobeats"; t.bpmState = "done"; }
      if (!t.keyLocked) { t.key = f.key; t.mode = f.mode; t.camelot = toCamelot(f.key, f.mode); t.keySource = "reccobeats"; }
      t.energy = f.energy; t.danceability = f.danceability;
    }
    refreshRow(t);
    if (rbDone % 20 === 0) { status(`Lade BPM und Tonart… ${rbDone}/${cand.length}`, "info"); progress(rbDone, cand.length); }
  }, () => gen !== S.enrichGen);
  if (gen !== S.enrichGen) return;
  cand.forEach((t) => { fillFromCommunitySingles(t); });

  // 1b) GetSongBPM für Titel, denen noch Tempo oder Tonart fehlt
  try {
    const need = cand.filter((t) => t.isrc && (t.bpm == null || !t.camelot));
    if (need.length) {
      status(`Frage GetSongBPM für ${need.length} Titel…`, "info");
      const got = await community.songbpm(need);
      if (gen !== S.enrichGen) return;
      for (const t of need) {
        const v = got.get(t.isrc.toUpperCase());
        if (!v) continue;
        if (t.bpm == null && v.bpm != null) { t.bpm = v.bpm; t.bpmSource = "getsongbpm"; t.bpmState = "done"; }
        if (!t.camelot && v.camelot) { t.camelot = v.camelot; t.key = null; t.keySource = "getsongbpm"; }
        refreshRow(t);
      }
    }
  } catch (e) { console.warn("GetSongBPM", e); }

  // 2) Deezer für alles, was noch kein BPM hat
  const todo = S.original.filter((t) => t.bpm == null && !t.local && t.type === "track");
  let done = 0, errors = 0;
  for (const t of todo) {
    if (gen !== S.enrichGen) return;
    try {
      const r = await getBpm(t);
      t.bpm = r.bpm;
      t.bpmSource = r.source;
      t.bpmState = "done";
    } catch (e) {
      errors++;
      t.bpmState = "error";
      if (errors === 5) console.warn("Deezer-Fehler", e);
    }
    if (gen !== S.enrichGen) return;
    done++;
    refreshRow(t);
    if (done % 10 === 0 || done === todo.length) {
      status(`BPM-Analyse ${done}/${todo.length}${errors ? ` · ${errors} Fehler` : ""}`, "info");
      progress(done, todo.length);
      updateUi();
    }
  }
  if (gen !== S.enrichGen) return;

  // 3) Was dann noch fehlt: Tempo aus der 30-Sekunden-Hörprobe schätzen (im Browser)
  const todo3 = analysisEnabled() ? S.original.filter((t) => t.bpm == null && t.id && !t.local && t.type === "track") : [];
  let an = 0, anFound = 0;
  for (const t of todo3) {
    if (gen !== S.enrichGen) return;
    t.bpmState = "pending"; refreshRow(t);
    try {
      const r = await estimateBpm(t);
      if (r.bpm != null && t.bpm == null) { t.bpm = r.bpm; t.bpmSource = "analysis"; anFound++; }
    } catch (e) { errors++; console.warn("Hörprobe", e); }
    t.bpmState = "done";
    if (gen !== S.enrichGen) return;
    an++;
    refreshRow(t);
    status(`Schätze Tempo aus Hörproben ${an}/${todo3.length}…`, "info");
    progress(an, todo3.length);
    if (an % 5 === 0) updateUi();
  }
  if (gen !== S.enrichGen) return;
  progress(0, null);
  updateUi();
  if (todo3.length) status(`Tempo aus Hörproben: ${anFound} von ${todo3.length} Titeln geschätzt (mit ≈ markiert).`, "ok");
  cand.forEach((t) => { if (t.bpmState === "pending") { t.bpmState = "done"; refreshRow(t); } });
  if (todo3.length) { /* Status steht schon */ }
  else if (cand.length && (Date.now() - t0 > 1500 || errors)) {
    status(errors ? `BPM fertig – ${errors} Abfragen fehlgeschlagen (werden beim nächsten Laden erneut versucht).` : "BPM-Analyse fertig.", errors ? "err" : "ok");
  }
  else if (cand.length) status(`${S.original.length} Titel geladen${S.canEdit ? "" : " (nur lesen)"}.`, "ok");
  if (cand.length && ["bpm", "key", "energy"].includes(S.sortKey)) { S.sortAsc[S.sortKey] = !S.sortAsc[S.sortKey]; sortBy(S.sortKey); }
}

// ---------------- Auswahl ----------------
// Link zurück zu Spotify je Titel (Pflicht laut Spotify-Entwicklerrichtlinie für angezeigte Metadaten)
function spLink(t) {
  if (!t.id || t.local) return "";
  return ` <a class="sp-link" href="https://open.spotify.com/track/${esc(t.id)}" target="_blank" rel="noopener" title="In Spotify öffnen" aria-label="${esc(t.name)} in Spotify öffnen">Spotify ↗</a>`;
}

function onRowClick(e) {
  if (e.target.closest("a")) return;
  const tr = e.target.closest("tr[data-i]");
  if (!tr) return;
  const i = +tr.dataset.i;
  const t = S.view[i];
  if (e.shiftKey && S.lastClicked != null) {
    const [a, b] = [Math.min(S.lastClicked, i), Math.max(S.lastClicked, i)];
    for (let k = a; k <= b; k++) S.sel.add(S.view[k]);
    renderTable();
  } else {
    if (S.sel.has(t)) S.sel.delete(t); else S.sel.add(t);
    tr.classList.toggle("sel", S.sel.has(t));
  }
  S.lastClicked = i;
  updateUi();
}

const selectedInOriginalOrder = () => S.original.filter((t) => S.sel.has(t));

// ---------------- Aktionen ----------------
async function backup(reason) {
  if (!S.pl || !S.original.length) return;
  await store.addBackup(S.pl, S.original, reason);
}

async function actPlay() {
  const t = S.view.find((x) => S.sel.has(x));
  if (!t || !t.uri) return;
  try {
    await sp.playInContext(S.pl.id, t.uri);
    status(`▶ ${t.artist} – ${t.name}`, "ok");
  } catch (e) {
    if (e instanceof auth.AuthRequiredError) return handleError(e);
    status(e.status === 404 ? "Kein aktives Spotify-Gerät – öffne Spotify…" : "Wiedergabe über API nicht möglich – öffne Spotify…", "info");
    window.open(t.id ? `https://open.spotify.com/track/${t.id}?context=spotify:playlist:${S.pl.id}` : `https://open.spotify.com/playlist/${S.pl.id}`, "_blank", "noopener");
  }
}

async function actMove(delta) {
  if (S.sel.size !== 1) return;
  if (orderChanged() || filterActive()) {
    return alertBox("Nicht möglich", "Verschieben geht nur in der Original-Reihenfolge ohne Filter. Bitte „⏪ Original“ wählen und Filter löschen – oder die Sortierung zuerst speichern.");
  }
  const t = [...S.sel][0];
  const idx = S.original.indexOf(t);
  const to = idx + delta;
  if (to < 0 || to >= S.original.length) return;
  await withBusy(async () => {
    const snap = await sp.reorder(S.pl.id, idx, delta < 0 ? to : to + 1, S.pl.snapshot);
    if (snap) S.pl.snapshot = snap;
    S.original.splice(idx, 1);
    S.original.splice(to, 0, t);
    S.ordered = S.original.slice();
    applyFilter();
    S.rowOf.get(t)?.scrollIntoView({ block: "nearest" });
    status(`Verschoben auf Position ${to + 1}.`, "ok");
  });
}

async function actRemove() {
  const sel = selectedInOriginalOrder();
  if (!sel.length) return;
  if (sel.some((t) => t.local || !t.uri)) return alertBox("Nicht möglich", "Lokale Dateien und nicht verfügbare Einträge können über die Spotify-API nicht entfernt werden. Bitte abwählen.");
  const preview = sel.slice(0, 8).map((t) => `• ${t.artist} – ${t.name}`).join("\n") + (sel.length > 8 ? `\n… und ${sel.length - 8} weitere` : "");
  if (!(await confirmBox("Titel entfernen", `${sel.length} Titel aus „${S.pl.name}“ entfernen?\n\n${preview}\n\nVorher wird automatisch ein Backup angelegt.`, "Entfernen", "danger"))) return;

  await withBusy(async () => {
    await backup(`Vor dem Entfernen von ${sel.length} Titel(n)`);
    const idx = sel.map((t) => S.original.indexOf(t));
    const plan = planRemoval(S.original, idx);
    status("Entferne Titel…", "info");
    let snap = await sp.removeAllOccurrences(S.pl.id, plan.uris, S.pl.snapshot);
    // Doppelte Vorkommen, die nicht markiert waren, wieder an ihre Position setzen
    for (let k = 0; k < plan.reinserts.length; k++) {
      const r = plan.reinserts[k];
      status(`Stelle nicht markierte Duplikate wieder her… ${k + 1}/${plan.reinserts.length}`, "info");
      snap = await sp.insertItemAt(S.pl.id, r.uri, r.position);
    }
    await loadTracks(S.pl.id);
    status(`${sel.length} Titel entfernt.` + (plan.reinserts.length ? ` ${plan.reinserts.length} nicht markierte Duplikate wurden neu eingefügt (Datum „hinzugefügt“ ist dort neu).` : ""), "ok");
  });
}

async function actSaveOrder() {
  if (!orderChanged()) return;
  let ops;
  try { ops = planReorder(S.original, S.ordered); } catch (e) { return handleError(e); }
  const hasLocal = S.original.some((t) => t.local || !t.uri);
  const minutes = Math.max(1, Math.round((ops.length * 0.35) / 60));
  const filterNote = filterActive() ? "\n\nHinweis: Der Filter blendet nur aus – gespeichert wird die Reihenfolge ALLER Titel." : "";

  let mode = "lossless";
  if (ops.length > CONFIG.REORDER_FAST_THRESHOLD && !hasLocal) {
    mode = await modal({
      title: "Reihenfolge speichern",
      html: `<p>Für „${esc(S.pl.name)}“ sind <b>${ops.length}</b> Verschiebungen nötig.</p>
        <p><b>Verlustfrei</b>: Datum „hinzugefügt“ bleibt erhalten, dauert ca. ${minutes} Min.</p>
        <p><b>Schnell</b>: Playlist wird neu geschrieben – Datum „hinzugefügt“ geht verloren.</p>${esc(filterNote)}<p class="muted small">Vorher wird ein Backup angelegt.</p>`,
      buttons: [{ label: "Abbrechen", value: null }, { label: "Schnell", value: "fast" }, { label: "Verlustfrei", value: "lossless", kind: "primary" }],
    });
    if (!mode) return;
  } else if (!(await confirmBox("Reihenfolge speichern", `Neue Reihenfolge dauerhaft in „${S.pl.name}“ übernehmen? (${ops.length} Verschiebungen, verlustfrei)${filterNote}\n\nVorher wird ein Backup angelegt.`, "Speichern"))) return;

  await withBusy(async () => {
    await backup("Vor dem Speichern einer neuen Reihenfolge");
    if (mode === "fast") {
      await sp.replaceAll(S.pl.id, S.ordered.map((t) => t.uri), (d, n) => { progress(d, n); status(`Schreibe Playlist… ${d}/${n}`, "info"); });
    } else {
      let snap = S.pl.snapshot;
      for (let k = 0; k < ops.length; k++) {
        snap = (await sp.reorder(S.pl.id, ops[k].rangeStart, ops[k].insertBefore, snap)) || snap;
        if (k % 5 === 0 || k === ops.length - 1) { progress(k + 1, ops.length); status(`Speichere Reihenfolge… ${k + 1}/${ops.length}`, "info"); }
      }
      S.pl.snapshot = snap;
    }
    S.original = S.ordered.slice();
    S.sortKey = null;
    applyFilter();
    status("Reihenfolge in Spotify gespeichert.", "ok");
  });
}

async function createFromTracks(name, tracks, description) {
  const uris = tracks.filter((t) => t.uri && !t.local && t.uri.startsWith("spotify:")).map((t) => t.uri);
  if (!uris.length) throw new Error("Keine übertragbaren Titel (lokale Dateien können nicht kopiert werden).");
  status(`Erstelle „${name}“…`, "info");
  const pl = await sp.createPlaylist(name, description, false);
  await sp.addItems(pl.id, uris, (d, n) => { progress(d, n); status(`Füge Titel hinzu… ${d}/${n}`, "info"); });
  return { pl, count: uris.length, skipped: tracks.length - uris.length };
}

async function actClone(useView = false) {
  const tracks = useView ? S.view : S.original;
  if (!tracks.length) return alertBox("Keine Titel", "Es sind keine Titel geladen.");
  const name = await promptBox(useView ? "Ansicht als neue Playlist" : "Playlist klonen", `Name der neuen Playlist (${tracks.length} Titel):`, useView ? `${S.pl.name} (Auswahl)` : `${S.pl.name} (Kopie)`);
  if (!name) return;
  await withBusy(async () => {
    const r = await createFromTracks(name, tracks, `Erstellt mit setlane aus „${S.pl.name}“.`);
    await loadPlaylists(r.pl.id);
    await loadTracks(r.pl.id);
    status(`„${name}“ mit ${r.count} Titeln erstellt${r.skipped ? ` (${r.skipped} lokale übersprungen)` : ""}.`, "ok");
  });
}

async function actEmpty() {
  if (!(await confirmBox("Playlist leeren", `ALLE ${S.original.length} Titel aus „${S.pl.name}“ entfernen?\n\nVorher wird ein Backup angelegt.`, "Leeren", "danger"))) return;
  await withBusy(async () => {
    await backup("Vor dem Leeren");
    await sp.replaceAll(S.pl.id, []);
    await loadTracks(S.pl.id);
    await loadPlaylists(S.pl.id);
    status("Playlist geleert. Wiederherstellen über Backups (oben rechts).", "ok");
  });
}

async function actUnfollow() {
  const own = isOwnerOf(S.pl);
  const text = own
    ? `„${S.pl.name}“ aus deiner Bibliothek löschen?\n\nBei Spotify bedeutet das „Entfolgen“; die Playlist lässt sich ~90 Tage über spotify.com/account/recover-playlists wiederherstellen. Zusätzlich wird hier ein Backup angelegt.`
    : `„${S.pl.name}“ aus deiner Bibliothek entfernen (entfolgen)?`;
  if (!(await confirmBox(own ? "Playlist löschen" : "Entfolgen", text, own ? "Löschen" : "Entfolgen", "danger"))) return;
  await withBusy(async () => {
    if (S.original.length) await backup("Vor dem Löschen der Playlist");
    await sp.unfollowPlaylist(S.pl.id);
    S.pl = null;
    await loadTracks(null);
    await loadPlaylists();
    status("Playlist entfernt.", "ok");
  });
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function actExport() {
  const fmt = await modal({
    title: "Exportieren",
    html: `<p>„${esc(S.pl.name)}“ – ${S.view.length} Titel (aktuelle Ansicht inkl. Sortierung/Filter).</p>`,
    buttons: [{ label: "Abbrechen", value: null }, { label: "TXT", value: "txt" }, { label: "JSON-Backup", value: "json" }, { label: "CSV (Excel)", value: "csv", kind: "primary" }],
  });
  if (!fmt) return;
  const base = safeFileName(S.pl.name);
  if (fmt === "csv") {
    const head = ["Position", "Titel", "Kuenstler", "Album", "BPM", "Camelot", "Tonart", "Energie", "Jahr", "Dauer", "ISRC", "Hinzugefuegt", "Spotify_URI"];
    const rows = S.view.map((t, i) => [i + 1, t.name, t.artist, t.album, t.bpm ?? "", t.camelot ?? "", keyName(t.key, t.mode), t.energy != null ? Math.round(t.energy * 100) : "", t.year ?? "", fmtDuration(t.durationMs), t.isrc, t.addedAt ? t.addedAt.slice(0, 10) : "", t.uri]);
    const csv = "﻿" + [head, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n");
    await saveFile(`${base}.csv`, "text/csv;charset=utf-8", csv);
  } else if (fmt === "txt") {
    await saveFile(`${base}.txt`, "text/plain;charset=utf-8", S.view.map((t) => `${t.artist} - ${t.name}`).join("\n"));
  } else {
    const data = { app: "playlist-manager", version: 1, exportedAt: new Date().toISOString(), playlist: { id: S.pl.id, name: S.pl.name }, items: S.view.map((t) => ({ uri: t.uri, name: t.name, artist: t.artist, isrc: t.isrc, bpm: t.bpm, camelot: t.camelot, energy: t.energy, year: t.year, local: t.local })) };
    await saveFile(`${base}.json`, "application/json", JSON.stringify(data, null, 1));
  }
  status("Export erstellt.", "ok");
}

function actDuplicates() {
  const idx = findDuplicates(S.original);
  S.dups = new Set(idx.map((i) => S.original[i]));
  S.sel = new Set([...S.dups].filter((t) => S.view.includes(t)));
  renderTable();
  updateUi();
  status(idx.length ? `${idx.length} Duplikate gefunden und markiert (das jeweils erste Vorkommen bleibt). „Entfernen“ löscht nur die markierten.` : "Keine Duplikate gefunden.", idx.length ? "info" : "ok");
}

// ---------------- Backups ----------------
async function showBackups() {
  const list = await store.listBackups();
  const html = list.length
    ? list.map((b) => `<div class="backup-item"><b>${esc(b.playlistName)}</b> · ${b.items.length} Titel<br><span class="muted small">${fmtDate(b.ts)} – ${esc(b.reason || "")}</span>
        <div class="row wrap"><button class="btn small" data-act="new" data-id="${b.id}">Als neue Playlist</button>
        <button class="btn small" data-act="dl" data-id="${b.id}">⬇ JSON</button>
        <button class="btn small danger" data-act="del" data-id="${b.id}">Löschen</button></div></div>`).join("")
    : `<p class="muted">Noch keine Backups. Sie entstehen automatisch vor jeder Änderung (Sortieren, Entfernen, Leeren, Löschen).</p>`;
  const result = await modal({
    title: "Backups (nur auf diesem Gerät)",
    html: `<p class="muted small">Gespeichert im Browser dieses Geräts. Für dauerhafte Sicherung zusätzlich als JSON herunterladen.</p>${html}
      <div class="row"><label class="btn small file-btn">⬆ JSON-Backup importieren<input type="file" id="bkImport" accept=".json,application/json" hidden></label></div>`,
    buttons: [{ label: "Schließen", value: null }],
    onOpen: (root) => {
      root.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-act]");
        if (!b) return;
        root.dispatchEvent(new CustomEvent("pick", { detail: { act: b.dataset.act, id: +b.dataset.id } }));
      });
      root.addEventListener("pick", (e) => { root.remove(); backupAction(e.detail); });
      root.querySelector("#bkImport").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        root.remove();
        try {
          const j = JSON.parse(await f.text());
          const items = (j.items || []).filter((x) => x && x.uri);
          if (!items.length) throw new Error("Keine Titel in der Datei gefunden.");
          await restoreAsNew((j.playlist && j.playlist.name) || f.name.replace(/\.json$/i, ""), items);
        } catch (err) { handleError(err); }
      });
    },
  });
  return result;
}

async function backupAction({ act, id }) {
  const b = await store.getBackup(id);
  if (!b) return;
  if (act === "dl") {
    await saveFile(`${safeFileName(b.playlistName)}_backup_${new Date(b.ts).toISOString().slice(0, 10)}.json`, "application/json",
      JSON.stringify({ app: "playlist-manager", version: 1, exportedAt: new Date(b.ts).toISOString(), playlist: { id: b.playlistId, name: b.playlistName }, items: b.items }, null, 1));
  } else if (act === "del") {
    if (await confirmBox("Backup löschen", `Backup von „${b.playlistName}“ (${fmtDate(b.ts)}) löschen?`, "Löschen", "danger")) await store.deleteBackup(id);
    showBackups();
  } else if (act === "new") {
    await restoreAsNew(b.playlistName, b.items, b.ts);
  }
}

async function restoreAsNew(name, items, ts = Date.now()) {
  const n = await promptBox("Backup wiederherstellen", "Name der neuen Playlist:", `${name} (Backup ${new Date(ts).toLocaleDateString("de-DE")})`);
  if (!n) return;
  await withBusy(async () => {
    const r = await createFromTracks(n, items, `Wiederhergestellt aus Backup vom ${fmtDate(ts)}.`);
    await loadPlaylists(r.pl.id);
    await loadTracks(r.pl.id);
    status(`Backup als „${n}“ wiederhergestellt (${r.count} Titel${r.skipped ? `, ${r.skipped} lokale übersprungen` : ""}).`, "ok");
  });
}

// ---------------- Einstellungen ----------------
async function showSettings() {
  const metaCount = await store.countMeta().catch(() => 0);
  await modal({
    title: "Einstellungen",
    html: `<label class="muted small" for="setTheme">Theme</label><select id="setTheme">${Object.entries(THEMES).map(([k, v]) => `<option value="${k}"${k === currentTheme() ? " selected" : ""}>${v}</option>`).join("")}</select>
      <label class="muted small">Spotify Client-ID</label><input id="setClientId" value="${esc(auth.getClientId())}" />
      <p class="muted small">Redirect URI für das Spotify Dashboard (exakt so eintragen):<br><code>${esc(auth.getRedirectUri())}</code></p>
      <label class="row" style="gap:8px;margin:8px 0"><input type="checkbox" id="setShare" ${community.shareEnabled() ? "checked" : ""}/> Werte aus rekordbox und eigene Eingaben anonym mit der setlane-Datenbank teilen (nur ISRC, BPM, Tonart)</label>
      <label class="row" style="gap:8px;margin:8px 0"><input type="checkbox" id="setAnalysis" ${analysisEnabled() ? "checked" : ""}/> Fehlendes Tempo aus Hörproben schätzen (Deezer bzw. Apple, Analyse im Browser)</label>
      <p class="muted small">BPM-Cache: ${metaCount} Einträge · eigene Werte: ${S.overrides.size} Titel (bleiben beim Leeren erhalten)</p>
      <p class="muted small">rekordbox-Sammlung: ${S.lib ? `${S.lib.entries.length} Titel aus „${esc(S.lib.filename)}“, ${fmtDate(S.lib.ts)}` : "nicht geladen"}</p>
      <div class="row wrap"><label class="btn small file-btn">rekordbox-XML laden<input type="file" id="setLib" accept=".xml,text/xml,application/xml" hidden></label>
      ${S.lib ? `<button class="btn small" id="setLibClear">Sammlung entfernen</button>` : ""}</div>
      <div class="row wrap"><button class="btn small" id="setClearCache">BPM-Cache leeren</button>
      <button class="btn small danger" id="setLogout">Abmelden</button></div>
      <p class="muted small">Version ${CONFIG.APP_VERSION} · Daten: ReccoBeats, Deezer · <a href="https://setlane.machbar-digital.de/datenschutz" target="_blank" rel="noopener">Datenschutz</a> · <a href="https://machbar-digital.de/impressum" target="_blank" rel="noopener">Impressum</a></p>`,
    buttons: [
      { label: "Abbrechen", value: null },
      { label: "Speichern", kind: "primary", value: (root) => { auth.setClientId(root.querySelector("#setClientId").value); return true; } },
    ],
    onOpen: (root) => {
      root.querySelector("#setTheme").onchange = (e) => setTheme(e.target.value);
      root.querySelector("#setClearCache").onclick = async () => { await store.clearMeta(); status("BPM-Cache geleert.", "ok"); root.remove(); };
      root.querySelector("#setLogout").onclick = () => { auth.logout(); root.remove(); location.reload(); };
      root.querySelector("#setShare").onchange = (e) => community.setShareEnabled(e.target.checked);
      root.querySelector("#setAnalysis").onchange = (e) => setAnalysisEnabled(e.target.checked);
      root.querySelector("#setLib").addEventListener("change", async (e) => { const f = e.target.files[0]; if (!f) return; root.remove(); await withBusy(() => loadLibraryFile(f)); });
      const lc = root.querySelector("#setLibClear");
      if (lc) lc.onclick = async () => { await store.clearLibrary(); S.lib = null; S.original.forEach((t) => { if (t.bpmSource === "rekordbox") { t.bpm = null; t.bpmState = "error"; } if (t.keySource === "rekordbox") { t.camelot = null; t.keyLocked = false; } }); matchLibrary(); applyFilter(); root.remove(); status("rekordbox-Sammlung entfernt.", "ok"); };
    },
  });
}

// ---------------- DJ-Set ----------------
const SHAPE_HINT = {
  rising: "Vom ruhigsten zum schnellsten Titel, ideal für ein Warm-up.",
  wave: "Steigt bis zum Höhepunkt nach etwa zwei Dritteln und fällt dann wieder ab, wie ein ganzer Abend.",
  steady: "Bleibt im mittleren Tempo und reiht harmonisch passende Titel aneinander, gut für ein Essen mit Freunden oder einen ruhigen Abend.",
};
const TRANS_TEXT = { good: "passt", ok: "geht", hard: "harter Wechsel", unknown: "unbekannt" };
const TRANS_SYM = { good: "✓", ok: "≈", hard: "!", unknown: "?" };
S.setShape = "rising";

function renderSetForm() {
  const has = !!(S.pl && S.original.length);
  $("#setNoPl").hidden = has;
  $("#setForm").hidden = !has;
  if (!has || !S.setResult || S.setResult.plId !== S.pl.id) $("#setResult").hidden = true;
  if (!has) return;
  $("#setTitle").textContent = `Set aus „${S.pl.name}“ bauen`;
  const known = S.original.filter((t) => t.bpm != null).length;
  const sel = $("#setStart");
  const prev = sel.value;
  sel.innerHTML = `<option value="">Automatisch (${S.setShape === "steady" ? "mittleres Tempo" : "ruhigster Titel"})</option>` +
    S.original.map((t, i) => (t.bpm != null ? `<option value="${i}">${esc(t.artist)} – ${esc(t.name)} · ${t.bpm} BPM${t.camelot ? " · " + t.camelot : ""}</option>` : "")).join("");
  if (prev && sel.querySelector(`option[value="${prev}"]`)) sel.value = prev;
  $("#setBuild").textContent = known < S.original.length ? `Set bauen (${known} von ${S.original.length} Titeln mit BPM)` : "Set bauen";
  const miss = S.original.filter(isMissing).length;
  $("#setFill").hidden = !miss;
  $("#setFill").textContent = `${miss} Titel ohne BPM oder Tonart ergänzen`;
  $$("[data-shape]").forEach((b) => b.classList.toggle("active", b.dataset.shape === S.setShape));
  $("#setShapeHint").textContent = SHAPE_HINT[S.setShape];
}

function transCell(a, b, maxJump) {
  if (!a) return `<span class="trans unknown" title="Erster Titel"><b aria-hidden="true">▸</b><span>Start</span></span>`;
  const r = rateTransition(a, b, maxJump);
  const g = bpmGap(a.bpm, b.bpm);
  const k = keyCost(a.camelot, b.camelot);
  const keyTxt = !a.camelot || !b.camelot ? "Tonart unbekannt" : k === 0 ? "gleiche Tonart" : k === 1 ? "Nachbar-Tonart" : k === 2.5 ? "Energiesprung (+2)" : "Tonarten passen nicht";
  const tip = `${keyTxt}${g != null ? `, ${Math.round(g)} BPM Unterschied` : ""}`;
  return `<span class="trans ${r}" title="${esc(tip)}" aria-label="${TRANS_TEXT[r]}: ${esc(tip)}"><b aria-hidden="true">${TRANS_SYM[r]}</b><span>${TRANS_TEXT[r]}</span></span>`;
}

function actBuildSet() {
  if (!S.pl || !S.original.length) return;
  const maxJump = Math.max(1, Math.min(30, parseInt($("#setJump").value, 10) || 6));
  const startVal = $("#setStart").value;
  const r = buildSet(S.original, { shape: S.setShape, maxJump, harmonic: $("#setHarmonic").checked, startIndex: startVal === "" ? null : +startVal });
  S.setResult = { ...r, maxJump, plId: S.pl.id };
  const total = Math.max(1, r.order.length - 1);
  const chips = [
    `${r.stats.good} von ${total} Übergängen passen`,
    r.stats.ok ? `${r.stats.ok} gehen` : "",
    r.stats.hard ? `${r.stats.hard} harte Wechsel` : "",
    r.stats.missing ? `${r.stats.missing} ohne BPM am Ende` : "",
  ].filter(Boolean);
  $("#setChips").innerHTML = chips.map((c, i) => `<span class="chip${i === 0 ? "" : c.includes("hart") ? " warn" : ""}">${esc(c)}</span>`).join("");
  $("#setBody").innerHTML = r.order.map((t, i) => `<tr>
    <td class="c-num">${i + 1}</td>
    <td><div class="t-name">${esc(t.name)}${t.owned ? `<span class="badge ok">Datei</span>` : ""}</div><div class="t-artist">${esc(t.artist)}${spLink(t)}</div></td>
    <td class="c-bpm">${t.bpm ?? "–"}</td>
    <td class="c-key">${t.camelot ? `<span class="key" style="--h:${camelotHue(t.camelot)}" title="${esc((keyName(t.key, t.mode) || camelotLabel(t.camelot)) + " · Quelle: " + (SRC_TEXT[t.keySource] || "ReccoBeats"))}">${t.camelot}</span>` : `<span class="muted">–</span>`}</td>
    <td class="c-trans">${transCell(r.order[i - 1], t, maxJump)}</td></tr>`).join("");
  $("#setResult").hidden = false;
  $("#setResult").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  status(`Set vorgeschlagen: ${r.stats.good} von ${total} Übergängen passen harmonisch und im Tempo.`, "ok");
}

function actApplySet() {
  if (!S.setResult) return;
  S.ordered = S.setResult.order.slice();
  S.sortKey = "set";
  for (const id of ["#fText", "#fBpmMin", "#fBpmMax", "#fYearMin", "#fYearMax"]) $(id).value = "";
  applyFilter();
  $$('.tab[data-tab="manage"]')[0].click();
  status(S.canEdit ? "Set übernommen. Mit „Reihenfolge speichern“ sicherst du es in Spotify." : "Set übernommen. Diese Playlist ist nur lesbar: speichere das Set als neue Playlist.", "info");
}

async function actSetAsPlaylist() {
  if (!S.setResult) return;
  const tracks = S.setResult.order;
  const name = await promptBox("Set als neue Playlist", `Name der neuen Playlist (${tracks.length} Titel):`, `${S.pl.name} (Set)`);
  if (!name) return;
  await withBusy(async () => {
    const r = await createFromTracks(name, tracks, `DJ-Set erstellt mit setlane aus „${S.pl.name}“.`);
    await loadPlaylists(r.pl.id);
    await loadTracks(r.pl.id);
    status(`„${name}“ mit ${r.count} Titeln erstellt.`, "ok");
  });
}

// ---------------- Verdrahtung ----------------
function wire() {
  $("#btnLogin").onclick = () => auth.startLogin().catch(handleError);
  $("#btnSettings").onclick = showSettings;
  $("#btnBackups").onclick = showBackups;

  $$(".tab[data-tab]").forEach((b) => (b.onclick = () => {
    S.tab = b.dataset.tab;
    $$(".tab[data-tab]").forEach((x) => x.classList.toggle("active", x.dataset.tab === S.tab));
    $("#tabManage").hidden = S.tab !== "manage";
    $("#tabImport").hidden = S.tab !== "import";
    $("#tabSet").hidden = S.tab !== "set";
    if (S.tab === "set") renderSetForm();
    $("#selBar").hidden = S.tab !== "manage" || S.sel.size === 0;
    document.body.classList.toggle("has-selbar", S.tab === "manage" && S.sel.size > 0);
    window.scrollTo(0, 0);
  }));
  $$("[data-theme-btn]").forEach((b) => (b.onclick = () => setTheme(b.dataset.themeBtn)));
  $$("[data-shape]").forEach((b) => (b.onclick = () => { S.setShape = b.dataset.shape; renderSetForm(); }));
  $("#setBuild").onclick = actBuildSet;
  $("#setApply").onclick = actApplySet;
  $("#setAsPlaylist").onclick = () => actSetAsPlaylist().catch(handleError);
  $("#setGig").onclick = () => S.setResult && actGigExport(S.setResult.order, `${S.pl.name} (Set)`).catch(handleError);
  $("#setFill").onclick = () => actFillMissing().catch(handleError);
  $("#btnGig").onclick = () => S.pl && actGigExport(S.view, S.pl.name).catch(handleError);
  $("#selEdit").onclick = () => actEditSelected().catch(handleError);
  $("#plChips").addEventListener("click", (e) => { if (e.target.closest("#chipFill")) actFillMissing().catch(handleError); });
  $("#plSearch").addEventListener("input", renderSidebar);
  $("#plList").addEventListener("click", (e) => {
    const b = e.target.closest(".pl-item");
    if (b && (!S.pl || S.pl.id !== b.dataset.id)) { $("#selPlaylist").value = b.dataset.id; openPlaylist(b.dataset.id); }
  });

  $("#selPlaylist").onchange = (e) => openPlaylist(e.target.value);
  $("#btnReloadPlaylists").onclick = () => withBusy(() => loadPlaylists(S.pl && S.pl.id));
  $("#btnLoadUrl").onclick = async () => {
    const raw = $("#inpUrl").value.trim();
    const m = /playlist[/:]([A-Za-z0-9]{22})/.exec(raw) || /^([A-Za-z0-9]{22})$/.exec(raw);
    if (!m) return alertBox("Ungültig", "Bitte einen Spotify-Playlist-Link oder eine 22-stellige Playlist-ID einfügen.");
    $("#inpUrl").value = "";
    await openPlaylist(m[1]);
    if (S.pl && !S.playlists.some((p) => p.id === S.pl.id)) {
      S.playlists.unshift({ ...S.pl, total: S.original.length });
      renderPlaylistSelect(S.pl.id);
    } else if (S.pl) $("#selPlaylist").value = S.pl.id;
  };
  $("#btnClone").onclick = () => actClone(false);
  $("#btnViewAsPlaylist").onclick = () => actClone(true);
  $("#btnOpen").onclick = () => S.pl && window.open(`https://open.spotify.com/playlist/${S.pl.id}`, "_blank", "noopener");
  $("#btnExport").onclick = actExport;
  $("#btnEmpty").onclick = actEmpty;
  $("#btnUnfollow").onclick = actUnfollow;
  $("#btnSaveOrder").onclick = actSaveOrder;
  $("#btnDuplicates").onclick = actDuplicates;

  $$("[data-sort]").forEach((b) => (b.onclick = () => sortBy(b.dataset.sort)));
  let ft;
  for (const id of ["#fText", "#fBpmMin", "#fBpmMax", "#fYearMin", "#fYearMax"]) $(id).addEventListener("input", () => { clearTimeout(ft); ft = setTimeout(applyFilter, 200); });
  $("#btnClearFilter").onclick = () => { for (const id of ["#fText", "#fBpmMin", "#fBpmMax", "#fYearMin", "#fYearMax"]) $(id).value = ""; applyFilter(); };

  $("#tbody").addEventListener("click", onRowClick);
  $("#tbody").addEventListener("dblclick", (e) => {
    const tr = e.target.closest("tr[data-i]");
    if (!tr) return;
    S.sel = new Set([S.view[+tr.dataset.i]]);
    renderTable(); updateUi(); actPlay();
  });
  $("#selPlay").onclick = actPlay;
  $("#selUp").onclick = () => actMove(-1);
  $("#selDown").onclick = () => actMove(1);
  $("#selRemove").onclick = actRemove;
  $("#selAll").onclick = () => { S.sel = new Set(S.view); renderTable(); updateUi(); };
  $("#selNone").onclick = () => { S.sel.clear(); S.dups.clear(); renderTable(); updateUi(); };
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input,textarea,select") || $("#modalRoot").children.length) return;
    if (e.key === "Delete" && S.sel.size && S.canEdit) actRemove();
  });
  window.addEventListener("beforeunload", (e) => { if (hasUnsavedOrder()) { e.preventDefault(); e.returnValue = ""; } });
}

async function boot() {
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  setTheme(currentTheme());
  wire();
  initImport({ S, withBusy, loadPlaylists, handleError, isOwnerOf, canEditPl });
  $("#loginRedirect").textContent = auth.getRedirectUri();

  try {
    await auth.handleRedirectCallback();
  } catch (e) {
    showLogin();
    return alertBox("Anmeldung fehlgeschlagen", e.message);
  }
  if (!auth.isLoggedIn()) return showLogin();

  showApp();
  await withBusy(async () => {
    let dbErr = null;
    try { S.overrides = await store.getAllOverrides(); S.lib = await store.loadLibrary(); } catch (e) { dbErr = e; console.warn("Lokale Daten nicht lesbar", e); }
    S.user = await sp.me();
    const nm = S.user.display_name || S.user.id;
    $("#userName").textContent = nm.slice(0, 1).toUpperCase();
    $("#userName").title = nm;
    $("#userName").hidden = false;
    await loadPlaylists();
    if (dbErr) alertBox("Lokaler Speicher blockiert", dbErr.code === "blocked" ? dbErr.message : "Eigene Werte, Backups und die rekordbox-Sammlung sind gerade nicht lesbar. Die App läuft trotzdem; bitte später neu laden.");
  });
}

boot();

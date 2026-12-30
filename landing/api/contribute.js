// POST /api/contribute – Beiträge zur gemeinsamen BPM-/Tonart-Datenbank von setlane.
// Body: { cid: "<zufällige Installations-ID>", items: [{ isrc, bpm?, camelot?, src: "rekordbox"|"manual" }] }
// Gespeichert wird pro ISRC eine öffentliche JSON-Datei (Vercel Blob). Die Installations-ID wird
// pro Titel mit einem geheimen Salz gehasht, damit sich Beiträge nicht über Titel hinweg verknüpfen lassen.
import { put } from "@vercel/blob";
import { createHash } from "node:crypto";
import { cleanItem, merge } from "../lib/community.js";

const ORIGINS = ["https://machbardigital.github.io", "https://setlane.machbar-digital.de", "http://localhost:8771", "http://localhost:8773"];
const MAX_ITEMS = 200;
export const BLOB_BASE = process.env.COMMUNITY_BLOB_BASE || "https://e3wrts6iqjyb4hiv.public.blob.vercel-storage.com";

function cors(req, res) {
  const o = req.headers.origin;
  if (ORIGINS.includes(o)) res.setHeader("Access-Control-Allow-Origin", o);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Max-Age", "86400");
  return ORIGINS.includes(o);
}

async function readRecord(isrc) {
  const r = await fetch(`${BLOB_BASE}/v1/${isrc}.json?fresh=${Date.now()}`, { cache: "no-store" });
  if (r.status === 404 || r.status === 403) return null;
  if (!r.ok) throw new Error(`Blob ${r.status}`);
  return r.json();
}

export default async function handler(req, res) {
  const allowed = cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Nur POST" });
  if (!allowed) return res.status(403).json({ error: "Herkunft nicht erlaubt" });
  const salt = process.env.COMMUNITY_SALT;
  if (!salt) return res.status(500).json({ error: "Server nicht eingerichtet" });

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const cid = String(body.cid || "");
  if (!/^[a-z0-9-]{16,64}$/i.test(cid)) return res.status(400).json({ error: "cid fehlt" });
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS).map(cleanItem).filter(Boolean);
  if (!items.length) return res.status(200).json({ saved: 0 });

  // Pro ISRC nur der letzte Eintrag dieses Aufrufs
  const byIsrc = new Map(items.map((it) => [it.isrc, it]));
  let saved = 0, failed = 0;
  const list = [...byIsrc.values()];
  const work = async (it) => {
    try {
      const hid = createHash("sha256").update(`${salt}|${it.isrc}|${cid}`).digest("hex").slice(0, 16);
      const rec = merge(await readRecord(it.isrc), it.isrc, hid, it);
      await put(`v1/${it.isrc}.json`, JSON.stringify(rec), {
        access: "public", addRandomSuffix: false, allowOverwrite: true,
        contentType: "application/json", cacheControlMaxAge: 60,
      });
      saved++;
    } catch (e) {
      failed++;
      console.error("contribute", it.isrc, e.message);
    }
  };
  for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(work));
  return res.status(200).json({ saved, failed });
}

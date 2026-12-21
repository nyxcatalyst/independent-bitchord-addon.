import express from "express";
import { httpServerHandler } from "cloudflare:node";

const app = express();
const NAME = "Independent Music Gateway";

const manifest = {
  id: "org.example.independent-music-gateway",
  name: NAME,
  version: "1.0.1",
  description: "Searches openly licensed Internet Archive audio and resolves original file URLs.",
  resources: ["search", "stream"],
  allowDownloads: 1,
  checkValidLossless: 1,
  settings: [{
    key: "quality",
    type: "select",
    default: "auto",
    options: [
      { label: "Best available (FLAC first)", value: "auto" },
      { label: "Lossless (FLAC only)", value: "lossless" },
      { label: "High (MP3/AAC fallback)", value: "high" }
    ]
  }]
};

const cache = new Map();
const LICENSE_OK = /(publicdomain|creativecommons\.org\/licenses\/(by|by-sa|by-nc|by-nd)(\/|$)|creativecommons\.org\/publicdomain\/zero)/i;

function safeText(value) {
  return String(value || "").replace(/[^\p{L}\p{N}\s'".,&()-]/gu, " ").trim().slice(0, 100);
}
async function iaJson(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": "IndependentBitChordAddon/1.0 (metadata lookup)" },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Internet Archive HTTP ${response.status}`);
  return response.json();
}
async function getItem(identifier) {
  const hit = cache.get(identifier);
  if (hit && hit.expires > Date.now()) return hit.value;
  const data = await iaJson(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
  cache.set(identifier, { value: data, expires: Date.now() + 600000 });
  return data;
}
function chooseAudioFile(metadata, quality) {
  const license = metadata?.metadata?.licenseurl || "";
  if (!LICENSE_OK.test(license)) return null;
  const files = (metadata.files || []).filter(f => {
    const name = String(f.name || "");
    const format = String(f.format || "").toLowerCase();
    return !f.private && !f.source && !f.encrypted &&
      (format.includes("flac") || /\.(flac|mp3|m4a|ogg)$/i.test(name));
  });
  const flac = files.filter(f => /\.flac$/i.test(String(f.name || "")) || String(f.format).toLowerCase().includes("flac"));
  const lossy = files.filter(f => /\.(mp3|m4a|ogg)$/i.test(String(f.name || "")));
  if (quality === "lossless") return flac.sort((a,b) => Number(b.size || 0) - Number(a.size || 0))[0] || null;
  return flac.sort((a,b) => Number(b.size || 0) - Number(a.size || 0))[0] ||
    lossy.sort((a,b) => Number(b.size || 0) - Number(a.size || 0))[0] || null;
}
function trackFrom(identifier, metadata, file) {
  const m = metadata.metadata || {};
  const title = String(file.title || m.title || identifier);
  const creator = Array.isArray(m.creator) ? m.creator.join(", ") : String(m.creator || "Unknown artist");
  const format = /\.flac$/i.test(String(file.name || "")) ? "flac" :
    /\.mp3$/i.test(String(file.name || "")) ? "mp3" :
    /\.m4a$/i.test(String(file.name || "")) ? "m4a" : "ogg";
  const id = btoa(unescape(encodeURIComponent(JSON.stringify({ identifier, filename: file.name }))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return {
    id, title, artist: creator, album: String(m.album || ""),
    duration: Number(file.length || m.runtime || 0) || undefined,
    artworkURL: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
    format, audioQuality: format === "flac" ? "LOSSLESS" : "HIGH",
    attribution: String(m.licenseurl || "")
  };
}

app.get("/", (_req, res) => res.redirect("/manifest.json"));
app.get("/health", (_req, res) => res.json({ ok: true, service: NAME }));
app.get("/manifest.json", (_req, res) => res.json(manifest));

app.get("/search", async (req, res) => {
  const q = safeText(req.query.q || req.query.title || "");
  if (!q) return res.json({ tracks: [] });
  const quality = String(req.query.quality || "auto").toLowerCase();
  const search = `mediatype:audio AND (title:("${q.replace(/"/g, " ")}") OR creator:("${q.replace(/"/g, " ")}"))`;
  const params = new URLSearchParams({
    q: search, fl: "identifier,title,creator,year,licenseurl",
    rows: "30", page: "1", output: "json", sort: "downloads desc"
  });
  try {
    const result = await iaJson(`https://archive.org/advancedsearch.php?${params}`);
    const tracks = [];
    for (const doc of (result.response?.docs || []).slice(0, 18)) {
      try {
        const metadata = await getItem(doc.identifier);
        const file = chooseAudioFile(metadata, quality);
        if (file) tracks.push(trackFrom(doc.identifier, metadata, file));
      } catch {}
      if (tracks.length >= 12) break;
    }
    return res.json({ tracks });
  } catch {
    return res.status(502).json({ tracks: [], error: "The catalogue is temporarily unavailable." });
  }
});

app.get("/stream/:id", async (req, res) => {
  try {
    const raw = req.params.id.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = JSON.parse(decodeURIComponent(escape(atob(raw))));
    if (!decoded.identifier || !decoded.filename) return res.status(400).json({ error: "Invalid track ID" });
    const metadata = await getItem(decoded.identifier);
    const file = (metadata.files || []).find(f => f.name === decoded.filename);
    const license = metadata?.metadata?.licenseurl || "";
    if (!file || !LICENSE_OK.test(license)) return res.status(404).json({ error: "Track unavailable or licence unverified." });
    const url = `https://archive.org/download/${encodeURIComponent(decoded.identifier)}/${encodeURIComponent(decoded.filename)}`;
    const isFlac = /\.flac$/i.test(decoded.filename);
    return res.json({
      url, format: isFlac ? "flac" : decoded.filename.split(".").pop().toLowerCase(),
      quality: isFlac ? "Lossless (source FLAC)" : "High (source file)",
      codec: isFlac ? "flac" : undefined, container: isFlac ? "flac" : undefined,
      mimeType: isFlac ? "audio/flac" : "audio/mpeg",
      manifest: "none", encrypted: false, attribution: license
    });
  } catch {
    return res.status(400).json({ error: "Could not resolve this track." });
  }
});

app.listen(3000);
export default httpServerHandler({ port: 3000 });

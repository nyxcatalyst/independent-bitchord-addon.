const NAME = "Independent Music Gateway";
const SEARCH_URL = "https://archive.org/advancedsearch.php";
const METADATA_URL = "https://archive.org/metadata";
const DOWNLOAD_URL = "https://archive.org/download";
const IMAGE_URL = "https://archive.org/services/img";

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_CANDIDATES = 16;
const MAX_TRACKS = 12;

const LICENSE_OK = /(publicdomain|creativecommons\.org\/publicdomain\/(zero|mark)(\/|$)|creativecommons\.org\/licenses\/(by|by-sa|by-nc|by-nd|by-nc-sa|by-nc-nd)(\/|$))/i;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range, If-Range, X-BitChord-Token, X-BitChord-Proof",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
  "Access-Control-Max-Age": "86400"
};

const manifest = {
  id: "independent-bitchord-gateway",
  name: NAME,
  version: "1.0.1",
  description: "Searches openly licensed Internet Archive audio and resolves original file URLs.",
  resources: ["search", "stream"],
  types: ["track"],
  contentType: "music",
  allowDownloads: 1,
  checkValidLossless: 0,
  settings: [
    {
      key: "quality",
      type: "select",
      default: "auto",
      options: [
        { label: "Best available (FLAC first)", value: "auto" },
        { label: "Lossless (FLAC only)", value: "lossless" },
        { label: "High (MP3/M4A/OGG preferred)", value: "high" }
      ]
    }
  ]
};

const cache = new Map();
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: CORS_HEADERS
  });
}

function firstString(value) {
  if (Array.isArray(value)) return String(value[0] || "");
  return value == null ? "" : String(value);
}

function joinStrings(value, fallback = "") {
  if (Array.isArray(value)) {
    const joined = value.map(v => String(v || "").trim()).filter(Boolean).join(", ");
    return joined || fallback;
  }
  const str = String(value || "").trim();
  return str || fallback;
}

function safeText(value) {
  return String(value || "")
    .replace(/[^\p{L}\p{N}\s'.,&-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

function queryTerms(text) {
  return text
    .split(/\s+/)
    .filter(term => term && !/^(AND|OR|NOT)$/i.test(term))
    .slice(0, 8);
}

function encodeBase64Url(obj) {
  const bytes = textEncoder.encode(JSON.stringify(obj));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(encoded) {
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return JSON.parse(textDecoder.decode(bytes));
}

function encodePath(filePath) {
  return String(filePath)
    .split("/")
    .map(segment => encodeURIComponent(segment))
    .join("/");
}

function getLicenseUrl(item) {
  const url = firstString(item?.licenseurl).trim();
  return url;
}

function isLicenseOk(licenseUrl) {
  return Boolean(licenseUrl) && LICENSE_OK.test(licenseUrl);
}

function parseDuration(value) {
  if (value == null || value === "") return undefined;
  const raw = firstString(value).trim();
  if (!raw) return undefined;

  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.round(numeric);
  }

  const parts = raw.split(":").map(Number);
  if (parts.length >= 2 && parts.length <= 3 && parts.every(n => Number.isFinite(n) && n >= 0)) {
    const seconds = parts.reduce((acc, part) => acc * 60 + part, 0);
    return seconds > 0 ? Math.round(seconds) : undefined;
  }

  return undefined;
}

function detectFormat(file) {
  const name = String(file?.name || "");
  if (/\.flac$/i.test(name)) return "flac";
  if (/\.mp3$/i.test(name)) return "mp3";
  if (/\.m4a$/i.test(name)) return "m4a";
  if (/\.ogg$/i.test(name)) return "ogg";

  const format = String(file?.format || "").toLowerCase();
  if (format.includes("flac")) return "flac";
  if (format.includes("mp3")) return "mp3";
  if (format.includes("m4a") || format.includes("aac")) return "m4a";
  if (format.includes("ogg")) return "ogg";
  return "";
}

function mimeTypeForFormat(format) {
  switch (format) {
    case "flac":
      return "audio/flac";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    case "ogg":
      return "audio/ogg";
    default:
      return "application/octet-stream";
  }
}

function bySizeDesc(a, b) {
  return Number(b.size || 0) - Number(a.size || 0);
}

function isOriginalFile(file) {
  const source = String(file?.source || "").toLowerCase();
  return source === "original" || source === "";
}

function isSupportedAudioFile(file) {
  if (!file || file.private || file.encrypted) return false;
  return Boolean(detectFormat(file));
}

function chooseAudioFile(metadata, quality = "auto") {
  const license = getLicenseUrl(metadata?.metadata);
  if (!isLicenseOk(license)) return null;

  const files = (metadata.files || []).filter(isSupportedAudioFile);
  if (files.length === 0) return null;

  // Report FLAC only when the original archive file is FLAC.
  const originalFlac = files
    .filter(f => isOriginalFile(f) && detectFormat(f) === "flac")
    .sort(bySizeDesc);

  const originalLossy = files
    .filter(f => isOriginalFile(f) && detectFormat(f) !== "flac")
    .sort(bySizeDesc);

  if (quality === "lossless") {
    return originalFlac[0] || null;
  }

  if (quality === "high") {
    return originalLossy[0] || originalFlac[0] || null;
  }

  return originalFlac[0] || originalLossy[0] || null;
}

function trackFrom(identifier, metadata, file) {
  const m = metadata.metadata || {};
  const title = firstString(file.title || m.title || identifier).trim() || identifier;
  const artist = joinStrings(m.creator, "Unknown artist");
  const album = firstString(m.album).trim();
  const format = detectFormat(file);
  const duration = parseDuration(file.length || m.runtime);
  const license = getLicenseUrl(m);
  const id = encodeBase64Url({ identifier, filename: file.name });

  return {
    id,
    title,
    artist,
    album,
    ...(duration ? { duration } : {}),
    artworkURL: `${IMAGE_URL}/${encodeURIComponent(identifier)}`,
    format,
    audioQuality: format === "flac" ? "LOSSLESS" : "HIGH",
    attribution: license
  };
}

function buildSearchQuery(q, title, artist, quality = "auto") {
  const clauses = ["mediatype:audio", "licenseurl:*"];
  if (quality === "lossless") {
    clauses.push("format:Flac");
  }
  const titleTerms = queryTerms(title);
  const artistTerms = queryTerms(artist);
  const qTerms = queryTerms(q);

  if (titleTerms.length > 0 && artistTerms.length > 0) {
    clauses.push(`title:(${titleTerms.join(" AND ")}) AND creator:(${artistTerms.join(" AND ")})`);
  } else if (titleTerms.length > 0) {
    clauses.push(`title:(${titleTerms.join(" AND ")})`);
  } else if (qTerms.length > 0) {
    clauses.push(`(${qTerms.join(" AND ")})`);
  } else {
    return "";
  }

  return clauses.join(" AND ");
}

async function iaJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "IndependentBitChordAddon/1.0.1 (metadata lookup)"
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });

  if (!response.ok) {
    throw new Error(`Internet Archive HTTP ${response.status}`);
  }
  return response.json();
}

async function getItem(identifier) {
  const now = Date.now();
  const hit = cache.get(identifier);
  if (hit && hit.expires > now) {
    return hit.value;
  }

  const data = await iaJson(`${METADATA_URL}/${encodeURIComponent(identifier)}`);
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(identifier, { value: data, expires: now + CACHE_TTL_MS });
  return data;
}

async function searchDocs(searchQuery) {
  const params = new URLSearchParams({
    q: searchQuery,
    fl: "identifier,title,creator,year,licenseurl",
    rows: "30",
    page: "1",
    output: "json",
    sort: "downloads desc"
  });
  const result = await iaJson(`${SEARCH_URL}?${params}`);
  return (result.response?.docs || [])
    .filter(doc => doc.identifier && isLicenseOk(getLicenseUrl(doc)))
    .slice(0, MAX_CANDIDATES);
}

async function handleSearch(url) {
  const rawQ = safeText(url.searchParams.get("q") || "");
  const rawTitle = safeText(url.searchParams.get("title") || "");
  const rawArtist = safeText(url.searchParams.get("artist") || "");
  const quality = String(url.searchParams.get("quality") || "auto").toLowerCase();

  const primaryQuery = buildSearchQuery(rawQ, rawTitle, rawArtist, quality);
  if (!primaryQuery) {
    return jsonResponse({ tracks: [] });
  }

  try {
    let candidates = await searchDocs(primaryQuery);
    if (candidates.length === 0 && rawTitle && rawArtist) {
      const fallbackQuery = buildSearchQuery(rawQ, rawTitle, "", quality);
      if (fallbackQuery && fallbackQuery !== primaryQuery) {
        candidates = await searchDocs(fallbackQuery);
      }
      if (candidates.length === 0 && rawQ) {
        const qOnlyQuery = buildSearchQuery(rawQ, "", "", quality);
        if (qOnlyQuery && qOnlyQuery !== primaryQuery && qOnlyQuery !== fallbackQuery) {
          candidates = await searchDocs(qOnlyQuery);
        }
      }
    }

    const settled = await Promise.allSettled(
      candidates.map(async doc => {
        const metadata = await getItem(doc.identifier);
        const file = chooseAudioFile(metadata, quality);
        return file ? trackFrom(doc.identifier, metadata, file) : null;
      })
    );

    const tracks = [];
    for (const entry of settled) {
      if (entry.status === "fulfilled" && entry.value) {
        tracks.push(entry.value);
        if (tracks.length >= MAX_TRACKS) break;
      }
    }

    return jsonResponse({ tracks });
  } catch {
    return jsonResponse(
      { tracks: [], error: "The catalogue is temporarily unavailable." },
      502
    );
  }
}

async function handleStream(encodedId, url) {
  let decoded;
  try {
    decoded = decodeBase64Url(decodeURIComponent(encodedId));
  } catch {
    return jsonResponse({ error: "Invalid track ID." }, 400);
  }

  if (
    !decoded ||
    typeof decoded.identifier !== "string" ||
    !decoded.identifier ||
    typeof decoded.filename !== "string" ||
    !decoded.filename
  ) {
    return jsonResponse({ error: "Invalid track ID." }, 400);
  }

  const quality = String(url.searchParams.get("quality") || "auto").toLowerCase();

  try {
    const metadata = await getItem(decoded.identifier);
    const license = getLicenseUrl(metadata?.metadata);
    const file = (metadata.files || []).find(f => f.name === decoded.filename);

    if (!isSupportedAudioFile(file) || !isLicenseOk(license)) {
      return jsonResponse({ error: "Track unavailable or licence unverified." }, 404);
    }

    const format = detectFormat(file);
    const isFlac = format === "flac" && isOriginalFile(file);
    if (quality === "lossless" && !isFlac) {
      return jsonResponse({ error: "Lossless source unavailable for this track." }, 404);
    }

    const streamUrl = `${DOWNLOAD_URL}/${encodeURIComponent(decoded.identifier)}/${encodePath(decoded.filename)}`;

    return jsonResponse({
      url: streamUrl,
      format,
      quality: isFlac ? "Lossless (source FLAC)" : "High (source file)",
      ...(isFlac ? { codec: "flac", container: "flac" } : {}),
      mimeType: mimeTypeForFormat(format),
      manifest: "none",
      encrypted: false,
      attribution: license
    });
  } catch {
    return jsonResponse({ error: "Could not resolve this track." }, 502);
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (method !== "GET" && method !== "HEAD") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    if (url.pathname === "/") {
      return new Response(null, {
        status: 302,
        headers: {
          ...CORS_HEADERS,
          Location: `${url.origin}/manifest.json`
        }
      });
    }

    if (url.pathname === "/health") {
      return jsonResponse({ ok: true, status: "ok", service: NAME });
    }

    if (url.pathname === "/manifest.json") {
      return jsonResponse(manifest);
    }

    if (url.pathname === "/search") {
      return handleSearch(url);
    }

    if (url.pathname.startsWith("/stream/")) {
      const encodedId = url.pathname.slice("/stream/".length);
      if (!encodedId || encodedId.includes("/")) {
        return jsonResponse({ error: "Invalid track ID." }, 400);
      }
      return handleStream(encodedId, url);
    }

    return jsonResponse({ error: "Not found" }, 404);
  }
};

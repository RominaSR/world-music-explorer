// Shared logic for the Cloudflare Pages Functions.
//
// Security notes (see docs/security-case-study.md):
// - no secrets at all: every upstream API used here is public (MusicBrainz, Deezer, Radio Browser);
// - user input is checked against an allow-list (real ISO 3166 country codes);
// - every outbound call has a timeout;
// - responses never contain stack traces or upstream payloads.
import { COUNTRIES } from "./countries.js";

export const HTTP_TIMEOUT_MS = 8000;
export const CACHE_TTL_S = 6 * 3600;

const BY_ALPHA2 = new Map(COUNTRIES.map(c => [c.code, c]));
const BY_NUMERIC = new Map(COUNTRIES.map(c => [c.numeric, c]));

/** Accept an ISO 3166-1 numeric code (from the map) or alpha-2 code (from the list). Anything else -> null. */
export function resolveCountry(code) {
  if (typeof code !== "string") return null;
  if (/^\d{1,3}$/.test(code)) return BY_NUMERIC.get(code.padStart(3, "0")) ?? null;
  if (/^[A-Za-z]{2}$/.test(code)) return BY_ALPHA2.get(code.toUpperCase()) ?? null;
  return null;
}

export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", ...extra },
  });
}

function withTimeout(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
}

// --- Deezer (public catalogue API: no key, no secret) ----------------------------
export async function deezerPlaylists(countryName, limit = 6) {
  const url = new URL("https://api.deezer.com/search/playlist");
  url.search = new URLSearchParams({ q: countryName, limit: "50" });
  const r = await withTimeout(url);
  if (!r.ok) throw new Error(`deezer ${r.status}`);
  const body = await r.json();
  if (body?.error) throw new Error("deezer error");     // Deezer reports some errors with HTTP 200
  return pickPlaylists(body?.data ?? [], countryName, limit);
}

/**
 * Many user playlists are just called "Argentina". To show varied, useful ones:
 * keep valid ids and playlists with at least 10 tracks, drop repeated titles,
 * then put Deezer's own editors first and titles that say more than the country name.
 */
export function pickPlaylists(items, countryName, limit = 6) {
  const bare = countryName.trim().toLowerCase();
  const seen = new Set();
  const kept = [];
  items.forEach((p, i) => {
    if (!p || !/^\d+$/.test(String(p.id))) return;      // numeric ids only: they go into an embed URL
    if ((Number(p.nb_tracks) || 0) < 10) return;
    const title = String(p.title ?? "").trim();
    const key = title.toLowerCase().replace(/\s+/g, " ");
    if (!title || seen.has(key)) return;
    seen.add(key);
    const owner = String(p.user?.name ?? "");
    const score = (/deezer/i.test(owner) ? 2 : 0) + (key.replace(/\s/g, "") !== bare.replace(/\s/g, "") ? 1 : 0);
    kept.push({ score, i, item: {
      id: String(p.id), name: title, owner, tracks: Number(p.nb_tracks),
      url: `https://www.deezer.com/playlist/${p.id}`,
    } });
  });
  kept.sort((a, b) => b.score - a.score || a.i - b.i);
  return kept.slice(0, limit).map(k => k.item);
}

// Deezer's official charts ("Top Argentina", "Top USA"…) are playlists owned by the "Deezer Charts" account.
// A few countries are named differently there than in ISO 3166.
const CHART_NAMES = { US: "USA", GB: "UK", CZ: "Czech Republic", TR: "Turkey", CI: "Ivory Coast", RU: "Russia" };
const plain = t => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function chartTitle(alpha2, countryName) {
  return `Top ${CHART_NAMES[alpha2] ?? countryName}`;
}

export async function deezerTopChart(alpha2, countryName) {
  const wanted = plain(chartTitle(alpha2, countryName));
  const url = new URL("https://api.deezer.com/search/playlist");
  url.search = new URLSearchParams({ q: wanted, limit: "25" });
  const r = await withTimeout(url);
  if (!r.ok) throw new Error(`deezer ${r.status}`);
  const body = await r.json();
  if (body?.error) throw new Error("deezer error");
  const p = (body?.data ?? []).find(x =>
    x && /^\d+$/.test(String(x.id)) &&
    plain(String(x.user?.name ?? "")) === "deezer charts" &&     // the official account only
    plain(String(x.title ?? "")) === wanted);                    // exact title: "Top UK" must not match "Top Ukraine"
  return p ? { id: String(p.id), name: String(p.title), tracks: Number(p.nb_tracks) || 0, url: `https://www.deezer.com/playlist/${p.id}` } : null;
}

// --- Radio Browser (community directory of internet radios: no key) -----------------
const RADIO_MIRRORS = ["de1", "nl1", "at1"];

/** Keep only https URLs: http would be blocked in an https page, and other schemes are never allowed. */
export function safeHttpsUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "https:" ? u.href : "";
  } catch { return ""; }
}

export async function radioStations(env, alpha2, limit = 6) {
  const params = new URLSearchParams({
    countrycode: alpha2, hidebroken: "true", order: "clickcount", reverse: "true", limit: "40",
  });
  let lastError;
  for (const m of RADIO_MIRRORS) {                     // the directory runs on several mirrors
    try {
      const r = await withTimeout(`https://${m}.api.radio-browser.info/json/stations/search?${params}`, {
        headers: { "user-agent": userAgent(env) },
      });
      if (!r.ok) throw new Error(`radio-browser ${r.status}`);
      const list = await r.json();
      const seen = new Set();
      const out = [];
      for (const s of Array.isArray(list) ? list : []) {
        const stream = safeHttpsUrl(s?.url_resolved || s?.url);
        const name = String(s?.name ?? "").trim();
        if (!stream || !name || seen.has(name.toLowerCase())) continue;   // https only, no duplicates
        seen.add(name.toLowerCase());
        out.push({
          name,
          stream,
          homepage: safeHttpsUrl(s.homepage),
          tags: String(s.tags ?? "").split(",").map(t => t.trim()).filter(Boolean).slice(0, 3),
        });
        if (out.length === limit) break;
      }
      return out;
    } catch (e) { lastError = e; }
  }
  throw lastError;
}

function userAgent(env) {
  const contact = env.CONTACT_URL || "https://github.com/RominaSR/world-music-explorer";
  return `WorldMusicExplorer/4.0 ( ${contact} )`;
}

// --- MusicBrainz -------------------------------------------------------------
export async function musicbrainzArtists(env, alpha2, limit = 12) {
  // One request for up to 100 artists, then a random pick among the best documented ones.
  // (A random offset would return nothing for countries with few artists, such as Aruba.)
  const url = new URL("https://musicbrainz.org/ws/2/artist");
  url.search = new URLSearchParams({ query: `country:${alpha2}`, fmt: "json", limit: "100" });
  const headers = { "user-agent": userAgent(env) };
  let r = await withTimeout(url, { headers });
  for (const wait of [1000, 2500]) {                  // MusicBrainz rate limit (503): wait, then retry
    if (r.status !== 503) break;
    await new Promise(ok => setTimeout(ok, wait));
    r = await withTimeout(url, { headers });
  }
  if (!r.ok) throw new Error(`musicbrainz ${r.status}`);
  const artists = (await r.json())?.artists ?? [];
  artists.sort((a, b) => (b.tags?.length ?? 0) - (a.tags?.length ?? 0));   // better documented first
  const pool = artists.slice(0, limit * 3);
  for (let i = pool.length - 1; i > 0; i--) {          // shuffle (Fisher-Yates) for a new selection each time
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, limit)
    .sort((a, b) => (b.tags?.length ?? 0) - (a.tags?.length ?? 0))
    .map(a => ({
      name: String(a.name ?? ""),
      type: String(a.type ?? ""),
      since: String(a["life-span"]?.begin ?? "").slice(0, 4),
      tags: [...(a.tags ?? [])].sort((x, y) => (y.count ?? 0) - (x.count ?? 0)).slice(0, 3).map(t => String(t.name ?? "")),
      musicbrainz: `https://musicbrainz.org/artist/${encodeURIComponent(String(a.id ?? ""))}`,
    }));
}

// --- The endpoint logic, independent of Cloudflare so it can be tested with Node ---------------
export async function countryResult(env, code) {
  const c = resolveCountry(code);
  if (!c) return { status: 400, body: { error: "Unknown country code." } };
  const body = { code: c.code, name: c.name, top: null, artists: [], playlists: [], radios: [], warnings: [] };
  const [mb, dz, rb, top] = await Promise.allSettled([
    musicbrainzArtists(env, c.code), deezerPlaylists(c.name), radioStations(env, c.code), deezerTopChart(c.code, c.name),
  ]);
  if (top.status === "fulfilled") body.top = top.value;    // optional: no warning if missing
  if (mb.status === "fulfilled") body.artists = mb.value;
  else body.warnings.push("Musician data is temporarily unavailable.");
  if (dz.status === "fulfilled") body.playlists = dz.value.filter(p => p.id !== body.top?.id);
  else body.warnings.push("Playlists are temporarily unavailable.");
  if (rb.status === "fulfilled") body.radios = rb.value;
  else body.warnings.push("Radio stations are temporarily unavailable.");
  return { status: 200, body };
}

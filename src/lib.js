// Shared logic for the Cloudflare Pages Functions.
//
// Security notes (see docs/security-case-study.md):
// - secrets come only from the environment (Cloudflare "Variables and Secrets", or .dev.vars locally);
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

// --- Spotify (Client Credentials flow) -------------------------------------
// The token is kept in memory for the life of the worker instance, until shortly before it expires.
let token = { value: null, expires: 0 };

export async function spotifyToken(env) {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) return null;
  if (token.value && token.expires > Date.now() + 30_000) return token.value;
  const r = await withTimeout("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`),
    },
    body: "grant_type=client_credentials",
  });
  if (!r.ok) throw new Error(`spotify token ${r.status}`);
  const body = await r.json();
  token = { value: body.access_token, expires: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return token.value;
}

export async function spotifyPlaylists(env, countryName, limit = 6) {
  const t = await spotifyToken(env);
  if (!t) return [];
  const url = new URL("https://api.spotify.com/v1/search");
  url.search = new URLSearchParams({ q: `${countryName} music`, type: "playlist", limit: String(limit) });
  const r = await withTimeout(url, { headers: { authorization: `Bearer ${t}` } });
  if (!r.ok) throw new Error(`spotify search ${r.status}`);
  const items = (await r.json())?.playlists?.items ?? [];
  return items
    .filter(p => p && typeof p.id === "string" && /^[A-Za-z0-9]+$/.test(p.id))   // the API can return null items
    .map(p => ({
      id: p.id,
      name: String(p.name ?? ""),
      owner: String(p.owner?.display_name ?? ""),
      url: String(p.external_urls?.spotify ?? ""),
    }));
}

// --- MusicBrainz -------------------------------------------------------------
export async function musicbrainzArtists(env, alpha2, limit = 12) {
  const offsets = [0, 0, 50, 100, 150];               // a different selection on each visit
  const url = new URL("https://musicbrainz.org/ws/2/artist");
  url.search = new URLSearchParams({
    query: `country:${alpha2}`, fmt: "json", limit: "50",
    offset: String(offsets[Math.floor(Math.random() * offsets.length)]),
  });
  const contact = env.CONTACT_URL || "https://github.com/RominaSR/world-spotify-playlists";
  const r = await withTimeout(url, { headers: { "user-agent": `WorldMusicExplorer/3.0 ( ${contact} )` } });
  if (!r.ok) throw new Error(`musicbrainz ${r.status}`);
  const artists = (await r.json())?.artists ?? [];
  artists.sort((a, b) => (b.tags?.length ?? 0) - (a.tags?.length ?? 0));   // better documented first
  return artists.slice(0, limit).map(a => ({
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
  const body = { code: c.code, name: c.name, artists: [], playlists: [], warnings: [] };
  const [mb, sp] = await Promise.allSettled([musicbrainzArtists(env, c.code), spotifyPlaylists(env, c.name)]);
  if (mb.status === "fulfilled") body.artists = mb.value;
  else body.warnings.push("Musician data is temporarily unavailable.");
  if (sp.status === "fulfilled") body.playlists = sp.value;
  else body.warnings.push("Spotify playlists are temporarily unavailable.");
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) body.warnings.push("Spotify is not configured on this server.");
  return { status: 200, body };
}

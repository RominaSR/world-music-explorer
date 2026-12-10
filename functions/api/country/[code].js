// GET /api/country/:code  ->  musicians and playlists for one country.
import { CACHE_TTL_S, countryResult, json, resolveCountry } from "../../../src/lib.js";

export async function onRequestGet({ params, env, request, waitUntil }) {
  // 1. Validate first: anything that is not a real country code is rejected before any API call.
  const country = resolveCountry(String(params.code ?? ""));
  if (!country) return json({ error: "Unknown country code." }, 400);

  // 2. Edge cache, keyed by the normalised code (so "250" and "FR" share one entry).
  //    Note: the Cache API only works on a custom domain, not on *.pages.dev.
  const cache = caches.default;
  const key = new Request(new URL(`/__cache/country/${country.code}`, request.url));
  const hit = await cache.match(key);
  if (hit) return hit;

  // 3. Call MusicBrainz, Deezer and Radio Browser. Only cache complete answers (no warnings).
  const { status, body } = await countryResult(env, country.code);
  const res = json(body, status, { "cache-control": `public, max-age=${CACHE_TTL_S}` });
  if (status === 200 && !body.warnings.length) waitUntil(cache.put(key, res.clone()));
  return res;
}

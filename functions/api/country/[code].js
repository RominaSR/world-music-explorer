// GET /api/country/:code  ->  musicians and playlists for one country.
import { CACHE_TTL_S, countryResult, json, resolveCountry } from "../../../src/lib.js";

export async function onRequestGet({ params, env, request, waitUntil }) {
  // 1. Validate first: anything that is not a real country code is rejected before any API call.
  const country = resolveCountry(String(params.code ?? ""));
  if (!country) return json({ error: "Unknown country code." }, 400);

  // 2. Edge cache, keyed by the normalised code (so "250" and "FR" share one entry).
  //    The "v5" in the key changes whenever the logic changes, so old cached answers are ignored.
  //    Note: the Cache API only works on a custom domain, not on *.pages.dev.
  const cache = caches.default;
  const key = new Request(new URL(`/__cache/v5/country/${country.code}`, request.url));
  const hit = await cache.match(key);
  if (hit) return json(await hit.json(), 200, { "cache-control": "public, max-age=600" });

  // 3. Call MusicBrainz, Deezer and Radio Browser. Only cache complete answers (no warnings).
  const { status, body } = await countryResult(env, country.code);
  // Two lifetimes: Cloudflare's edge keeps a complete answer 6 h; browsers only 10 min,
  // so a new version of the app is never hidden behind an old answer for long.
  if (status === 200 && !body.warnings.length) {
    waitUntil(cache.put(key, json(body, 200, { "cache-control": `public, max-age=${CACHE_TTL_S}` })));
  }
  return json(body, status, { "cache-control": "public, max-age=600" });
}

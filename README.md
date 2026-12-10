# World Music Explorer

**Pick a country on a world map and discover its musicians, playlists and live radio stations, all playable right in the page.**

**Live:** https://world-music-explorer.pages.dev

Runs on **Cloudflare Pages** (static front end + serverless Pages Functions in JavaScript), with three public data sources: the open [MusicBrainz](https://musicbrainz.org) database, the [Deezer](https://developers.deezer.com) catalogue and the [Radio Browser](https://www.radio-browser.info) community directory. It was **rebuilt after a real security incident** in this repository: see the [security case study](docs/security-case-study.md).

![World Music Explorer: Argentina selected on the map, with six musicians listed](docs/screenshot.png)

## What it does

- **Click a country** on the map (or pick it from the list, or press *Surprise me*).
- **Musicians:** a selection of artists from that country, taken from MusicBrainz, with their type, start year and genre tags. Each visit (or *New selection*) shows a different set, so it is an exploration tool rather than a chart.
- **Most played:** Deezer's official chart for that country (the 100 most played songs on Deezer there), when Deezer publishes one.
- **Playlists:** more Deezer playlists about that country, Deezer's editors first, playable in the page through Deezer's official widget.
- **Live radio:** stations broadcasting from that country, playable in the page.
- Links to search each artist on Deezer or to read more on MusicBrainz.

## Security, in one table

| Risk | Control | Where |
|---|---|---|
| Leaked secrets | **No secrets at all**: every API used is public. Secret scanning still runs on every commit (pre-commit) and in CI (full history) | `.pre-commit-config.yaml`, `.github/workflows/ci.yml` |
| Malicious input | Allow-list validation: only real ISO 3166 country codes, checked before any upstream call | `resolveCountry()` in `src/lib.js` |
| Cross-site scripting | Data rendered with `textContent`, never `innerHTML`; playlist ids must be numeric; tested with an XSS payload | `public/app.js`, `tests/` |
| Untrusted URLs from a community directory | Radio streams and websites accepted only as `https:` URLs (`javascript:`, `data:`, `http:` rejected) | `safeHttpsUrl()` |
| Clickjacking, content injection | Strict Content-Security-Policy, `frame-ancestors 'none'`, `nosniff`, Referrer/Permissions policies, HSTS | `public/_headers` |
| Abuse of the API | 6-hour edge cache (Cache API) | `functions/api/country/[code].js` |
| Information disclosure | Generic errors, upstream failures turned into warnings, timeouts on every outbound call | `countryResult()` |
| Vulnerable dependencies | **Zero** runtime dependencies (only built-in Web/Node APIs) | `package.json` |

Full story (what leaked, how it was contained, and what changed): **[docs/security-case-study.md](docs/security-case-study.md)**.

## How it is built

```
public/                           static site (HTML, CSS, JS) served by Cloudflare's CDN
functions/api/countries.js        GET /api/countries      -> allow-list of countries
functions/api/country/[code].js   GET /api/country/:code  -> musicians, playlists, radios
src/lib.js                        validation + MusicBrainz, Deezer, Radio Browser calls (testable)
src/countries.js                  ISO 3166 countries (alpha-2, numeric, name)
public/_headers                   security headers for every response
```

Cloudflare Pages turns each file in `functions/` into a route automatically (`[code]` is a URL parameter).

## Run it locally

Requires [Node.js](https://nodejs.org) 20 or later. No account or key is needed.

```bash
git clone https://github.com/RominaSR/world-music-explorer.git
cd world-music-explorer
npm run dev          # Cloudflare's local server (wrangler) on http://localhost:8788
```

## Tests

```bash
npm test
```

The tests use Node's built-in test runner, run offline (upstream APIs are replaced by fakes) and cover input validation, XSS payloads, unsafe URLs, malformed upstream data and error handling.

## Notes and limits

- MusicBrainz and Radio Browser ask clients to send an identifying `User-Agent`; MusicBrainz also asks for about one request per second. The cache keeps the app well under that.
- Radio streams come from a community directory: some stations may be offline, and stations that only stream over plain `http` are left out.
- The Cache API is not available on `*.pages.dev` addresses, only on a custom domain; without one the app simply calls the APIs on each request.

## License

[MIT](LICENSE) · Made by [Romina Soledad Romay](https://rominasr.github.io/I-am-Romina/)

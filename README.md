# World Music Explorer

**Pick a country on a world map and discover its musicians and playlists, playable right in the page.**

Runs on **Cloudflare Pages** (static front end + serverless Pages Functions in JavaScript), with the open [MusicBrainz](https://musicbrainz.org) database and the Spotify Web API, and **hardened after a real security incident** in this repository: see the [security case study](docs/security-case-study.md).

![World Music Explorer: Argentina selected on the map, with six musicians listed](docs/screenshot.png)
<sub>Screenshot taken with sample data; in the live app, Spotify players appear under "Playlists".</sub>

## What it does

- **Click a country** on the map (or pick it from the list, or press *Surprise me*).
- **Musicians:** a selection of artists from that country, taken from MusicBrainz, with their type, start year and genre tags. Each visit (or *New selection*) shows a different set, so it is an exploration tool rather than a chart.
- **Playlists:** Spotify playlists about that country, playable in the page through Spotify's official embed.
- Links to search each artist on Spotify or to read more on MusicBrainz.

## Security, in one table

| Risk | Control | Where |
|---|---|---|
| Secrets in the code | Encrypted Cloudflare secrets (`.dev.vars` locally, git-ignored); secret scanning on every commit (pre-commit) and in CI (full history) | `.pre-commit-config.yaml`, `.github/workflows/ci.yml` |
| Malicious input | Allow-list validation: only real ISO 3166 country codes, checked before any upstream call | `resolveCountry()` in `src/lib.js` |
| Cross-site scripting | Data rendered with `textContent`, never `innerHTML`; Spotify ids checked against `^[A-Za-z0-9]+$`; tested with an XSS payload | `public/app.js`, `tests/` |
| Clickjacking, content injection | Strict Content-Security-Policy, `frame-ancestors 'none'`, `nosniff`, Referrer/Permissions policies, HSTS | `public/_headers` |
| Abuse of the API | 6-hour edge cache (Cache API) + Cloudflare rate-limiting rule | `functions/api/country/[code].js`, Cloudflare dashboard |
| Information disclosure | Generic errors, upstream failures turned into warnings, timeouts on every outbound call | `countryResult()` |
| Vulnerable dependencies | **Zero** runtime dependencies (only built-in Web/Node APIs) | `package.json` |

Full story (what leaked, how it was contained, and what changed): **[docs/security-case-study.md](docs/security-case-study.md)**.

## How it is built

```
public/                    static site (HTML, CSS, JS) served by Cloudflare's CDN
functions/api/countries.js        GET /api/countries        -> allow-list of countries
functions/api/country/[code].js   GET /api/country/:code    -> musicians + playlists
src/lib.js                 validation, MusicBrainz + Spotify calls (shared, testable)
src/countries.js           ISO 3166 countries (alpha-2, numeric, name)
public/_headers            security headers for every response
```

Cloudflare Pages turns each file in `functions/` into a route automatically (`[code]` is a URL parameter).

## Run it locally

Requires [Node.js](https://nodejs.org) 20 or later.

```bash
git clone https://github.com/RominaSR/world-spotify-playlists.git
cd world-spotify-playlists
cp .dev.vars.example .dev.vars      # then paste your Spotify Client ID and Secret into .dev.vars
npm run dev                          # starts Cloudflare's local server (wrangler) on http://localhost:8788
```

`.dev.vars` is git-ignored: the credentials never reach GitHub. Without them the app still works: it shows the musicians and a notice instead of playlists.

## Tests

```bash
npm test
```

The tests use Node's built-in test runner, run offline (upstream APIs are replaced by fakes) and cover input validation, XSS payloads, malformed upstream data and error handling.

## Deploy on Cloudflare Pages

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → choose this repository.
2. Build settings: framework preset *None*, **no build command**, build output directory **`public`**.
3. After the first deploy: **Settings → Variables and Secrets** → add `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` as **Secret** (encrypted) → redeploy.
4. Optional, recommended: attach a custom domain, which enables the edge cache and lets you add a **rate-limiting rule** (Security → WAF) on `/api/*`.

Every push to `main` redeploys automatically.

## Notes and limits

- MusicBrainz asks clients to send an identifying `User-Agent` and to stay around one request per second; the cache keeps the app well under that.
- Since late 2024, Spotify restricts what new apps can read from editorial playlists; search results may therefore favour user-created playlists.
- The Cache API is not available on `*.pages.dev` addresses, only on a custom domain; without one the app simply calls the APIs on each request.

## License

[MIT](LICENSE) · Made by [Romina Soledad Romay](https://rominasr.github.io/I-am-Romina/)

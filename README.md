# World Music Explorer

**Pick a country on a world map and discover its musicians and playlists, playable right in the page.**

Built with Python/Flask, the open [MusicBrainz](https://musicbrainz.org) database and the Spotify Web API, and **hardened after a real security incident** in this repository: see the [security case study](docs/security-case-study.md).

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
| Secrets in the code | Environment variables only; secret scanning on every commit (pre-commit) and in CI (full history) | `app.py`, `.pre-commit-config.yaml`, `.github/workflows/ci.yml` |
| Malicious input | Allow-list validation: only real ISO 3166 country codes | `resolve_country()` |
| Cross-site scripting | Data rendered with `textContent`, never `innerHTML`; tested with a `<script>` payload | `static/app.js`, `tests/` |
| Clickjacking, content injection | Strict Content-Security-Policy, `frame-ancestors 'none'`, `nosniff`, Referrer/Permissions policies, HSTS | `security_headers()` |
| Abuse of the API | Per-client rate limit + 6-hour cache | `rate_limited`, `TTLCache` |
| Information disclosure | Generic errors, no debug mode, upstream failures turned into warnings | error handlers |
| Vulnerable dependencies | 4 pinned dependencies, `pip-audit` in CI | `requirements.txt` |

Full story (what leaked, how it was contained, and what changed): **[docs/security-case-study.md](docs/security-case-study.md)**.

## Run it locally

```bash
git clone https://github.com/RominaSR/world-spotify-playlists.git
cd world-spotify-playlists
python -m venv venv
source venv/bin/activate            # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and export its credentials (never commit them; `.env` is git-ignored and `.env.example` is a template):

```bash
export SPOTIFY_CLIENT_ID="your-client-id"
export SPOTIFY_CLIENT_SECRET="your-client-secret"
# Windows PowerShell: $env:SPOTIFY_CLIENT_ID="..." ; $env:SPOTIFY_CLIENT_SECRET="..."
python app.py
```

Open http://127.0.0.1:5000. Without Spotify credentials the app still works: it shows the musicians and a notice instead of playlists.

## Tests

```bash
pip install -r requirements-dev.txt
pytest -q
```

The tests run offline (upstream APIs are replaced by fakes) and cover input validation, the rate limit, security headers, XSS payloads and error handling.

## Deploy

The `Procfile` runs the app with gunicorn (`web: gunicorn app:app`). On Render or a similar host, set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` as **environment variables in the host's settings**, never in the code.

## Notes and limits

- MusicBrainz asks clients to send an identifying `User-Agent` and to stay around one request per second; the cache keeps the app well under that.
- Since late 2024, Spotify restricts what new apps can read from editorial playlists; search results may therefore favour user-created playlists.
- The rate limiter and cache live in memory: fine for one process, but a multi-instance deployment would need a shared store such as Redis.

## License

[MIT](LICENSE) · Made by [Romina Soledad Romay](https://rominasr.github.io/I-am-Romina/)

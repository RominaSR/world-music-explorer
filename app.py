"""World Music Explorer.

Pick a country on a world map and discover its musicians (MusicBrainz) and
playlists (Spotify), with Spotify players embedded in the page.

Security notes (see docs/security-case-study.md):
- secrets only come from environment variables;
- every user input is validated against an allow-list (ISO 3166 codes);
- outbound calls have timeouts and results are cached;
- a per-client rate limit protects the upstream APIs and the app;
- strict security headers (CSP, no framing, no sniffing) on every response;
- errors never leak stack traces or upstream responses.
"""
from __future__ import annotations

import os
import random
import re
import threading
import time
from collections import defaultdict, deque
from functools import wraps

import pycountry
import requests
from flask import Flask, jsonify, render_template, request

# --------------------------------------------------------------------------
# Configuration
# --------------------------------------------------------------------------
SPOTIFY_CLIENT_ID = os.environ.get("SPOTIFY_CLIENT_ID", "")
SPOTIFY_CLIENT_SECRET = os.environ.get("SPOTIFY_CLIENT_SECRET", "")
CONTACT = os.environ.get("CONTACT_URL", "https://github.com/RominaSR/world-spotify-playlists")
USER_AGENT = f"WorldMusicExplorer/2.0 ( {CONTACT} )"  # required by MusicBrainz
HTTP_TIMEOUT = 8          # seconds, for every outbound call
CACHE_TTL = 6 * 3600      # seconds
RATE_LIMIT = (30, 60)     # 30 requests per 60 seconds per client

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False


# --------------------------------------------------------------------------
# Small building blocks: cache and rate limiter (in memory, per process)
# --------------------------------------------------------------------------
class TTLCache:
    def __init__(self, ttl: int):
        self.ttl, self._data, self._lock = ttl, {}, threading.Lock()

    def get(self, key):
        with self._lock:
            item = self._data.get(key)
            if item and item[0] > time.time():
                return item[1]
            self._data.pop(key, None)
            return None

    def set(self, key, value):
        with self._lock:
            self._data[key] = (time.time() + self.ttl, value)


cache = TTLCache(CACHE_TTL)
_hits: dict[str, deque] = defaultdict(deque)
_hits_lock = threading.Lock()


def rate_limited(view):
    """Sliding-window limiter: RATE_LIMIT[0] calls per RATE_LIMIT[1] seconds per IP."""
    max_calls, window = RATE_LIMIT

    @wraps(view)
    def wrapper(*args, **kwargs):
        client = request.headers.get("X-Forwarded-For", request.remote_addr or "?").split(",")[0].strip()
        now = time.time()
        with _hits_lock:
            q = _hits[client]
            while q and q[0] <= now - window:
                q.popleft()
            if len(q) >= max_calls:
                return jsonify(error="Too many requests, please slow down."), 429
            q.append(now)
        return view(*args, **kwargs)

    return wrapper


# --------------------------------------------------------------------------
# Input validation: only real ISO 3166 countries are accepted
# --------------------------------------------------------------------------
NUMERIC_RE = re.compile(r"^\d{1,3}$")
ALPHA2_RE = re.compile(r"^[A-Za-z]{2}$")


def resolve_country(code: str):
    """Accept an ISO 3166-1 numeric code (map) or alpha-2 code (list). Anything else -> None."""
    if NUMERIC_RE.match(code or ""):
        return pycountry.countries.get(numeric=code.zfill(3))
    if ALPHA2_RE.match(code or ""):
        return pycountry.countries.get(alpha_2=code.upper())
    return None


# --------------------------------------------------------------------------
# Upstream APIs
# --------------------------------------------------------------------------
_token = {"value": None, "expires": 0.0}
_token_lock = threading.Lock()


def spotify_token() -> str | None:
    """Client Credentials flow; the token is cached until shortly before it expires."""
    if not (SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET):
        return None
    with _token_lock:
        if _token["value"] and _token["expires"] > time.time() + 30:
            return _token["value"]
        r = requests.post(
            "https://accounts.spotify.com/api/token",
            data={"grant_type": "client_credentials"},
            auth=(SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET),
            timeout=HTTP_TIMEOUT,
        )
        r.raise_for_status()
        body = r.json()
        _token["value"] = body["access_token"]
        _token["expires"] = time.time() + int(body.get("expires_in", 3600))
        return _token["value"]


def spotify_playlists(country_name: str, limit: int = 6) -> list[dict]:
    token = spotify_token()
    if not token:
        return []
    r = requests.get(
        "https://api.spotify.com/v1/search",
        params={"q": f"{country_name} music", "type": "playlist", "limit": limit},
        headers={"Authorization": f"Bearer {token}"},
        timeout=HTTP_TIMEOUT,
    )
    r.raise_for_status()
    items = (r.json().get("playlists") or {}).get("items") or []
    out = []
    for p in items:
        if not p or not p.get("id"):
            continue  # the API sometimes returns null items
        out.append({
            "id": str(p["id"]),
            "name": str(p.get("name", "")),
            "owner": str((p.get("owner") or {}).get("display_name", "")),
            "url": str((p.get("external_urls") or {}).get("spotify", "")),
        })
    return out


def musicbrainz_artists(alpha2: str, limit: int = 12) -> list[dict]:
    """Artists from a country. A random offset makes every visit a new discovery."""
    params = {"query": f"country:{alpha2}", "fmt": "json", "limit": 50,
              "offset": random.choice([0, 0, 50, 100, 150])}
    r = requests.get("https://musicbrainz.org/ws/2/artist", params=params,
                     headers={"User-Agent": USER_AGENT}, timeout=HTTP_TIMEOUT)
    r.raise_for_status()
    artists = r.json().get("artists") or []
    # Prefer artists that carry genre tags: they are usually better documented.
    artists.sort(key=lambda a: -len(a.get("tags") or []))
    out = []
    for a in artists[:limit]:
        tags = sorted(a.get("tags") or [], key=lambda t: -int(t.get("count", 0)))
        out.append({
            "name": str(a.get("name", "")),
            "type": str(a.get("type") or ""),
            "since": str(((a.get("life-span") or {}).get("begin") or "")[:4]),
            "tags": [str(t.get("name", "")) for t in tags[:3]],
            "musicbrainz": f"https://musicbrainz.org/artist/{a.get('id', '')}",
        })
    return out


# --------------------------------------------------------------------------
# Routes
# --------------------------------------------------------------------------
@app.route("/")
def home():
    return render_template("index.html")


@app.route("/api/countries")
def countries():
    data = sorted(({"code": c.alpha_2, "numeric": c.numeric, "name": c.name}
                   for c in pycountry.countries), key=lambda c: c["name"])
    return jsonify(data)


@app.route("/api/country/<code>")
@rate_limited
def country(code: str):
    c = resolve_country(code)
    if c is None:
        return jsonify(error="Unknown country code."), 400
    name = getattr(c, "common_name", None) or c.name
    cached = cache.get(c.alpha_2)
    if cached is not None:
        return jsonify(cached)

    result = {"code": c.alpha_2, "name": name, "artists": [], "playlists": [], "warnings": []}
    try:
        result["artists"] = musicbrainz_artists(c.alpha_2)
    except requests.RequestException:
        result["warnings"].append("Musician data is temporarily unavailable.")
    try:
        result["playlists"] = spotify_playlists(name)
    except requests.RequestException:
        result["warnings"].append("Spotify playlists are temporarily unavailable.")
    if not (SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET):
        result["warnings"].append("Spotify is not configured on this server.")

    if not result["warnings"]:
        cache.set(c.alpha_2, result)
    return jsonify(result)


# --------------------------------------------------------------------------
# Hardening
# --------------------------------------------------------------------------
CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self' https://cdn.jsdelivr.net",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self' https://cdn.jsdelivr.net",
    "frame-src https://open.spotify.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
])


@app.after_request
def security_headers(resp):
    resp.headers["Content-Security-Policy"] = CSP
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    resp.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    if request.is_secure:
        resp.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return resp


@app.errorhandler(404)
def not_found(_):
    return jsonify(error="Not found."), 404


@app.errorhandler(500)
def server_error(_):
    # Never expose stack traces or upstream payloads to the client.
    return jsonify(error="Internal error."), 500


if __name__ == "__main__":
    # Local development only: production runs behind gunicorn (see Procfile).
    app.run(host="127.0.0.1", port=5000, debug=False)

"""Tests run fully offline: the upstream APIs are replaced by fakes."""
import importlib

import pytest
import requests


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setenv("SPOTIFY_CLIENT_ID", "test-id")
    monkeypatch.setenv("SPOTIFY_CLIENT_SECRET", "test-secret")
    import app as app_module
    importlib.reload(app_module)
    monkeypatch.setattr(app_module, "musicbrainz_artists", lambda code: [
        {"name": "<script>alert(1)</script>", "type": "Group", "since": "1990",
         "tags": ["rock"], "musicbrainz": "https://musicbrainz.org/artist/x"}])
    monkeypatch.setattr(app_module, "spotify_playlists", lambda name: [
        {"id": "37i9dQZF1DX0", "name": "Test", "owner": "me", "url": "https://open.spotify.com/x"}])
    app_module.app.config["TESTING"] = True
    yield app_module.app.test_client(), app_module


def test_home_has_security_headers(client):
    c, _ = client
    r = c.get("/")
    assert r.status_code == 200
    assert "frame-ancestors 'none'" in r.headers["Content-Security-Policy"]
    assert r.headers["X-Content-Type-Options"] == "nosniff"


@pytest.mark.parametrize("code", ["FR", "fr", "250"])
def test_valid_country_codes(client, code):
    c, _ = client
    r = c.get(f"/api/country/{code}")
    assert r.status_code == 200
    body = r.get_json()
    assert body["code"] == "FR"
    assert body["artists"][0]["name"] == "<script>alert(1)</script>"  # returned as data, escaped by the client


@pytest.mark.parametrize("code", ["XX", "1234", "-iL", "../etc", "' OR 1=1", "F"])
def test_invalid_country_codes_are_rejected(client, code):
    c, _ = client
    r = c.get(f"/api/country/{requests.utils.quote(code, safe='')}")
    assert r.status_code in (400, 404)


def test_rate_limit(client):
    c, mod = client
    mod._hits.clear()
    max_calls, _ = mod.RATE_LIMIT
    codes = [c.get("/api/country/FR").status_code for _ in range(max_calls + 5)]
    assert 429 in codes


def test_upstream_failure_is_reported_not_leaked(client, monkeypatch):
    c, mod = client
    def boom(*a, **k):
        raise requests.ConnectionError("secret internal detail")
    monkeypatch.setattr(mod, "musicbrainz_artists", boom)
    mod.cache._data.clear()
    r = c.get("/api/country/DE")
    body = r.get_json()
    assert r.status_code == 200
    assert "secret internal detail" not in r.get_data(as_text=True)
    assert body["warnings"]


def test_no_secret_in_source():
    src = open("app.py", encoding="utf-8").read()
    assert "test-secret" not in src

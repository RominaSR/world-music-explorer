// Tests for the API logic. Run with: npm test  (or: node --test)
// fetch is replaced by a fake, so no network access and no real secrets are needed.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resolveCountry, countryResult } from "../src/lib.js";
import { onRequestGet as countries } from "../functions/api/countries.js";

const ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "secret" };
const XSS = '<img src=x onerror=alert(1)>';

function fakeFetch({ mbFails = false, spFails = false } = {}) {
  return async (url) => {
    const u = String(url);
    if (u.includes("musicbrainz.org")) {
      if (mbFails) return new Response("Internal stack trace: secret path /srv/x", { status: 503 });
      return Response.json({ artists: [
        { id: "a1", name: XSS, type: "Person", "life-span": { begin: "1970-01-01" }, tags: [{ name: "tango", count: 5 }] },
        { id: "a2", name: "Plain", tags: [] },
      ] });
    }
    if (u.includes("accounts.spotify.com")) return Response.json({ access_token: "tok", expires_in: 3600 });
    if (u.includes("api.spotify.com")) {
      if (spFails) return new Response("boom", { status: 500 });
      return Response.json({ playlists: { items: [
        null,
        { id: "abc123", name: "Tango", owner: { display_name: "x" }, external_urls: { spotify: "https://open.spotify.com/playlist/abc123" } },
        { id: "bad id\"><script>", name: "evil" },
      ] } });
    }
    throw new Error("unexpected URL " + u);
  };
}

beforeEach(() => { globalThis.fetch = fakeFetch(); });

test("accepts numeric and alpha-2 codes", () => {
  assert.equal(resolveCountry("32").code, "AR");     // numeric 032 = Argentina
  assert.equal(resolveCountry("032").code, "AR");
  assert.equal(resolveCountry("fr").code, "FR");
});

test("rejects anything outside the allow-list", () => {
  for (const bad of ["", "XX", "999", "FRA", "../etc", "1 OR 1=1", "FR;", null, undefined, 42]) {
    assert.equal(resolveCountry(bad), null, `should reject ${bad}`);
  }
});

test("invalid code -> 400, no upstream call", async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; };
  const r = await countryResult(ENV, "ZZ");
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: "Unknown country code." });
  assert.equal(called, false);
});

test("returns the expected shape; text stays raw data (escaped by the front end)", async () => {
  const { status, body } = await countryResult(ENV, "AR");
  assert.equal(status, 200);
  assert.equal(body.name, "Argentina");
  assert.equal(body.artists[0].name, XSS);          // passed through as data, never as HTML
  assert.deepEqual(body.artists[0].tags, ["tango"]);
  assert.equal(body.artists[0].since, "1970");
  assert.deepEqual(body.playlists.map(p => p.id), ["abc123"]);   // null and malformed ids dropped
  assert.deepEqual(body.warnings, []);
});

test("upstream failures become generic warnings, never leaked details", async () => {
  globalThis.fetch = fakeFetch({ mbFails: true, spFails: true });
  const { status, body } = await countryResult(ENV, "AR");
  assert.equal(status, 200);
  assert.deepEqual(body.warnings, [
    "Musician data is temporarily unavailable.",
    "Spotify playlists are temporarily unavailable.",
  ]);
  assert.ok(!JSON.stringify(body).includes("stack trace"));
});

test("without Spotify secrets the app still works and says so", async () => {
  const { body } = await countryResult({}, "AR");
  assert.equal(body.playlists.length, 0);
  assert.ok(body.warnings.includes("Spotify is not configured on this server."));
});

test("/api/countries returns the allow-list as JSON", async () => {
  const res = countries();
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  const list = await res.json();
  assert.ok(list.length > 240);
  assert.ok(list.every(c => /^[A-Z]{2}$/.test(c.code) && /^\d{3}$/.test(c.numeric)));
});

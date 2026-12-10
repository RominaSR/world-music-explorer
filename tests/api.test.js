// Tests for the API logic. Run with: npm test  (or: node --test)
// fetch is replaced by a fake, so the tests need no network access.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resolveCountry, countryResult, safeHttpsUrl, pickPlaylists, chartTitle } from "../src/lib.js";
import { onRequestGet as countries } from "../functions/api/countries.js";

const ENV = {};
const XSS = '<img src=x onerror=alert(1)>';

function fakeFetch({ mbFails = false, dzFails = false, radioFails = false, dzErrorBody = false } = {}) {
  return async (url) => {
    const u = String(url);
    if (u.includes("musicbrainz.org")) {
      if (mbFails) return new Response("Internal stack trace: secret path /srv/x", { status: 503 });
      return Response.json({ artists: [
        { id: "a1", name: XSS, type: "Person", "life-span": { begin: "1970-01-01" }, tags: [{ name: "tango", count: 5 }] },
        { id: "a2", name: "Plain", tags: [] },
      ] });
    }
    if (u.includes("api.deezer.com")) {
      if (dzFails) return new Response("boom", { status: 500 });
      if (dzErrorBody) return Response.json({ error: { type: "Exception", message: "Quota limit exceeded" } });
      if (u.includes("q=top")) return Response.json({ data: [
        { id: 111, title: "Top Argentina 2025", user: { name: "Deezer Charts" } },
        { id: 222, title: "Top Argentina", user: { name: "Someone" } },
        { id: 333, title: "Top Argentina", user: { name: "Deezer Charts" }, nb_tracks: 100 },
      ] });
      return Response.json({ data: [
        null,
        { id: 1234567, title: "Tango", user: { name: "x" }, nb_tracks: 50 },
        { id: "9\"><script>", title: "evil" },
      ] });
    }
    if (u.includes("api.radio-browser.info")) {
      if (radioFails) return new Response("down", { status: 502 });
      return Response.json([
        { name: "Radio Uno", url_resolved: "https://stream.example/uno", homepage: "https://uno.example", tags: "rock,pop,news,talk" },
        { name: "Radio Uno", url_resolved: "https://stream.example/uno-dup" },                 // duplicate name
        { name: "Plain HTTP", url_resolved: "http://stream.example/insecure" },                // not https
        { name: "Script", url_resolved: "javascript:alert(1)" },                               // never allowed
        { name: "Radio Dos", url_resolved: "https://stream.example/dos", homepage: "javascript:alert(1)" },
      ]);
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
  assert.deepEqual(body.playlists.map(p => p.id), ["1234567"]);   // null and malformed ids dropped
  assert.deepEqual(body.warnings, []);
});

test("radios: https streams only, no duplicates, unsafe homepages dropped", async () => {
  const { body } = await countryResult(ENV, "AR");
  assert.deepEqual(body.radios.map(r => r.name), ["Radio Uno", "Radio Dos"]);
  assert.deepEqual(body.radios[0].tags, ["rock", "pop", "news"]);
  assert.equal(body.radios[1].homepage, "");
});

test("safeHttpsUrl only lets https through", () => {
  assert.equal(safeHttpsUrl("https://a.example/x"), "https://a.example/x");
  for (const bad of ["http://a.example", "javascript:alert(1)", "data:text/html,x", "//a.example", "", null]) {
    assert.equal(safeHttpsUrl(bad), "", `should reject ${bad}`);
  }
});

test("upstream failures become generic warnings, never leaked details", async () => {
  globalThis.fetch = fakeFetch({ mbFails: true, dzFails: true, radioFails: true });
  const { status, body } = await countryResult(ENV, "AR");
  assert.equal(status, 200);
  assert.deepEqual(body.warnings, [
    "Musician data is temporarily unavailable.",
    "Playlists are temporarily unavailable.",
    "Radio stations are temporarily unavailable.",
  ]);
  assert.ok(!JSON.stringify(body).includes("stack trace"));
});

test("a Deezer error reported with HTTP 200 is still treated as an error", async () => {
  globalThis.fetch = fakeFetch({ dzErrorBody: true });
  const { body } = await countryResult(ENV, "AR");
  assert.ok(body.warnings.includes("Playlists are temporarily unavailable."));
  assert.ok(!JSON.stringify(body).includes("Quota"));
});

test("/api/countries returns the allow-list as JSON", async () => {
  const res = countries();
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  const list = await res.json();
  assert.ok(list.length > 240);
  assert.ok(list.every(c => /^[A-Z]{2}$/.test(c.code) && /^\d{3}$/.test(c.numeric)));
});

test("playlists: varied titles, Deezer editors first, tiny playlists dropped", () => {
  const items = [
    { id: 1, title: "Argentina", user: { name: "a" }, nb_tracks: 300 },
    { id: 2, title: "argentina ", user: { name: "b" }, nb_tracks: 80 },          // same title
    { id: 3, title: "Rock argentino", user: { name: "c" }, nb_tracks: 90 },
    { id: 4, title: "Mini", user: { name: "d" }, nb_tracks: 3 },                 // too short
    { id: 5, title: "City Sounds Buenos Aires", user: { name: "Rudy - Deezer Moods Editor" }, nb_tracks: 50 },
  ];
  assert.deepEqual(pickPlaylists(items, "Argentina").map(p => p.id), ["5", "3", "1"]);
});

test("top chart: official account and exact title only", async () => {
  const { body } = await countryResult(ENV, "AR");
  assert.equal(body.top.id, "333");
  assert.equal(chartTitle("GB", "United Kingdom"), "Top UK");
  assert.equal(chartTitle("AR", "Argentina"), "Top Argentina");
});

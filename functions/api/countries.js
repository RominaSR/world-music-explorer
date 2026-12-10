// GET /api/countries  ->  the allow-list of countries the front end can ask for.
import { COUNTRIES } from "../../src/countries.js";
import { json } from "../../src/lib.js";

export function onRequestGet() {
  return json(COUNTRIES, 200, { "cache-control": "public, max-age=86400" });
}

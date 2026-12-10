// World Music Explorer front end.
// Everything coming from the API is inserted with textContent (never innerHTML),
// so a malicious artist or playlist name cannot inject markup.
(() => {
  "use strict";
  // Bump when the API answer changes shape: browsers then ignore answers cached by older versions.
  const API_VERSION = 4;
  const ATLAS = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json";
  const svg = d3.select("#map");
  const tip = document.getElementById("tip");
  const status = document.getElementById("map-status");
  const select = document.getElementById("country-select");
  const results = document.getElementById("results");
  let countries = [];          // [{code, numeric, name}]
  let paths = null;            // d3 selection of country shapes
  let current = null;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // ---------- Country list (works without the map, e.g. keyboard / screen reader) ----------
  fetch("/api/countries").then(r => r.json()).then(list => {
    countries = list;
    for (const c of list) {
      const o = el("option", null, c.name);
      o.value = c.code;
      select.appendChild(o);
    }
  });
  select.addEventListener("change", () => select.value && load(select.value));
  document.getElementById("surprise").addEventListener("click", () => {
    if (!countries.length) return;
    load(countries[Math.floor(Math.random() * countries.length)].code);
  });

  // ---------- Map ----------
  const projection = d3.geoNaturalEarth1();
  const path = d3.geoPath(projection);
  let features = [];

  function draw() {
    const w = svg.node().clientWidth, h = svg.node().clientHeight;
    if (!features.length || !w) return;
    projection.fitExtent([[8, 8], [w - 8, h - 8]], { type: "FeatureCollection", features });
    svg.attr("viewBox", `0 0 ${w} ${h}`);
    paths.attr("d", path);
  }

  fetch(ATLAS).then(r => r.json()).then(world => {
    features = topojson.feature(world, world.objects.countries).features.filter(f => f.id);
    paths = svg.append("g").selectAll("path").data(features).join("path")
      .attr("class", "land")
      .attr("tabindex", -1)
      .on("mousemove", (ev, d) => {
        tip.hidden = false;
        tip.textContent = d.properties.name;
        const box = svg.node().getBoundingClientRect();
        tip.style.left = `${ev.clientX - box.left + 12}px`;
        tip.style.top = `${ev.clientY - box.top + 12}px`;
      })
      .on("mouseleave", () => { tip.hidden = true; })
      .on("click", (_, d) => load(String(d.id)));
    status.hidden = true;
    draw();
    new ResizeObserver(draw).observe(svg.node());
  }).catch(() => { status.textContent = "The map could not load. Use the country list above."; });

  function highlight(numeric) {
    if (!paths) return;
    paths.classed("on", d => String(d.id).padStart(3, "0") === String(numeric).padStart(3, "0"));
  }

  // ---------- Results ----------
  async function load(code) {
    current = code;
    results.replaceChildren(el("p", "loading", "Listening around…"));
    let data;
    try {
      const r = await fetch(`/api/country/${encodeURIComponent(code)}?v=${API_VERSION}`);
      data = await r.json();
      if (!r.ok) throw new Error(data.error || "Request failed");
    } catch (e) {
      if (current !== code) return;
      results.replaceChildren(el("p", "warn", String(e.message || e)));
      return;
    }
    if (current !== code) return;   // a newer click won the race
    const c = countries.find(x => x.code === data.code);
    if (c) { select.value = c.code; highlight(c.numeric); }
    render(data);
  }

  function render(d) {
    // Tolerate older or partial answers (e.g. one still in the browser cache): missing lists = empty.
    const list = v => (Array.isArray(v) ? v : []);
    d = { ...d, artists: list(d.artists), playlists: list(d.playlists), radios: list(d.radios) };
    const frag = document.createDocumentFragment();
    const head = el("div", "rhead");
    head.append(el("h2", null, d.name));
    const again = el("button", "ghost", "New selection");
    again.type = "button";
    again.addEventListener("click", () => load(d.code));
    head.append(again);
    frag.append(head);
    for (const w of d.warnings || []) frag.append(el("p", "warn", w));

    // Musicians
    const sec1 = el("section", "block");
    sec1.append(el("h3", null, "Musicians"));
    if (!d.artists.length) sec1.append(el("p", "muted", "No musicians found for this country."));
    const grid = el("div", "artists");
    for (const a of d.artists) {
      const card = el("article", "artist");
      card.append(el("h4", null, a.name));
      const meta = [a.type, a.since && `since ${a.since}`].filter(Boolean).join(" · ");
      if (meta) card.append(el("p", "meta", meta));
      if (list(a.tags).length) {
        const t = el("p", "tags");
        for (const tag of list(a.tags)) t.append(el("span", null, tag));
        card.append(t);
      }
      const links = el("p", "links");
      const sp = el("a", null, "Search on Deezer");
      sp.href = `https://www.deezer.com/search/${encodeURIComponent(a.name)}`;
      sp.rel = "noopener"; sp.target = "_blank";
      const mb = el("a", null, "MusicBrainz");
      mb.href = a.musicbrainz; mb.rel = "noopener"; mb.target = "_blank";
      links.append(sp, mb);
      card.append(links);
      grid.append(card);
    }
    sec1.append(grid);
    frag.append(sec1);

    // Playlists, playable in the page through Deezer's official widget
    const sec2 = el("section", "block");
    sec2.append(el("h3", null, "Playlists"));
    if (!d.playlists.length) sec2.append(el("p", "muted", "No playlists to show."));
    const pl = el("div", "playlists");
    for (const p of d.playlists) {
      if (!/^\d+$/.test(String(p.id))) continue;            // defence in depth on the embed URL
      const f = document.createElement("iframe");
      f.src = `https://widget.deezer.com/widget/auto/playlist/${p.id}?tracklist=false`;
      f.loading = "lazy";
      f.title = `Deezer playlist: ${p.name}`;
      f.allow = "encrypted-media; clipboard-write";
      f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-presentation");
      pl.append(f);
    }
    sec2.append(pl);
    frag.append(sec2);

    // Live radio stations from the country (Radio Browser directory)
    const sec3 = el("section", "block");
    sec3.append(el("h3", null, "Live radio"));
    if (!d.radios.length) sec3.append(el("p", "muted", "No radio stations to show."));
    const rl = el("div", "radios");
    for (const s of d.radios) {
      if (typeof s.stream !== "string" || !s.stream.startsWith("https://")) continue;   // the server already filters; checked again here
      const card = el("article", "radio");
      card.append(el("h4", null, s.name));
      if (list(s.tags).length) {
        const t = el("p", "tags");
        for (const tag of list(s.tags)) t.append(el("span", null, tag));
        card.append(t);
      }
      const audio = document.createElement("audio");
      audio.controls = true;
      audio.preload = "none";                          // nothing is downloaded until play is pressed
      audio.src = s.stream;
      audio.addEventListener("play", () => {            // one station at a time
        for (const other of results.querySelectorAll("audio")) if (other !== audio) other.pause();
      });
      card.append(audio);
      if (s.homepage) {
        const links = el("p", "links");
        const h = el("a", null, "Station website");
        h.href = s.homepage; h.rel = "noopener noreferrer"; h.target = "_blank";
        links.append(h);
        card.append(links);
      }
      rl.append(card);
    }
    sec3.append(rl);
    frag.append(sec3);
    results.replaceChildren(frag);
    results.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }
})();

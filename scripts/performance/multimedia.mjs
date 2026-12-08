/* global process, console, performance, structuredClone, setImmediate, Buffer */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, unlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { JSDOM } from "jsdom";

const sizes = [[124, 500], [250, 1000], [500, 2500], [1000, 5000]];
const migrations = readdirSync("src-tauri/migrations").filter((file) => /^\d+.*\.sql$/.test(file)).sort();
const repository = readFileSync("src-tauri/src/repositories/media_links.rs", "utf8");
const globalSql = repository.match(/"SELECT l.id, a.id,[\s\S]*?ORDER BY l.global_order, l.id"/)?.[0].slice(1, -1);
assert.ok(globalSql);
const projection = ["id", "categoryId", "categoryName", "name", "url", "favorite", "seriesId", "seriesTitle", "seriesCoverKey",
  "contentId", "contentTitle", "contentCoverKey", "globalOrder", "createdAt", "updatedAt", "contentCategoryName", "contentOrder", "linkOrder"];
const recencySql = "SELECT media_link_id AS id,last_opened_at_ms AS openedAt FROM media_link_recency ORDER BY openedAt DESC,id";
const preferences = {
  query: "", genreIds: [], genreMode: "all", status: null, favoriteOnly: false, sortBy: "title", direction: "asc",
  contentFilters: {}, theme: "dark", coverSize: "medium", language: "es",
  links: { categoryIds: [], sortBy: "manual", direction: "asc", favoriteOnly: false },
  linkViews: {
    favorites: { categoryIds: [], sortBy: "name", direction: "asc" },
    recent: { categoryIds: [] }, series: { categoryIds: [], sortBy: "title_asc" },
  },
};

function seed(path, seriesCount, linkCount) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys=ON; BEGIN;");
  for (const file of migrations) db.exec(readFileSync(join("src-tauri/migrations", file), "utf8"));
  db.exec("PRAGMA user_version=10; INSERT INTO settings VALUES ('backup.automatic.enabled', 'false');");
  db.prepare("INSERT INTO settings VALUES ('catalog.preferences.v1', ?)").run(JSON.stringify(preferences));
  const contents = ["Temporada", "Película", "Especial"];
  const categories = ["Apertura", "Cierre", "Tráiler", "Resumen de los mejores momentos de la temporada"];
  const name = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const put = (table, values) => values.forEach((title, i) => db.prepare("INSERT INTO " + table + " VALUES (?,?,?)").run(i + 1, title, name(title)));
  put("categories", contents);
  put("media_link_categories", categories);
  const key = (id, kind) => id.toString(16).padStart(8, "0") + "-0000-4000-8000-00000000000" + kind;
  const series = db.prepare("INSERT INTO series(id,title,normalized_title,cover_key,banner_key,banner_width,banner_height) VALUES (?,?,?,?,?,?,?)");
  const content = db.prepare("INSERT INTO contents(id,series_id,category_id,title,sort_order,cover_key) VALUES (?,?,?,?,?,?)");
  const link = db.prepare("INSERT INTO media_links(id,content_id,category_id,name,url,favorite,sort_order,global_order) VALUES (?,?,?,?,?,?,?,?)");
  const history = db.prepare("INSERT INTO media_link_recency VALUES (?,?)");
  const catalog = { series: [], genres: [] };
  const assets = [];
  for (let id = 1; id <= seriesCount; id++) {
    const title = "Serie " + String(id).padStart(4, "0") + (id % 5 === 0 ? " · El viaje hacia la ciudad y todos sus habitantes" : "");
    const coverKey = id % 5 !== 0 ? key(id, 1) : null;
    const bannerKey = id % 7 === 1 ? key(id, 2) : null;
    const banner = bannerKey ? { key: bannerKey, x: 50, y: 50, width: 800, height: 350 } : null;
    series.run(id, title, name(title), coverKey, bannerKey, banner?.width ?? null, banner?.height ?? null);
    if (coverKey) assets.push([coverKey, "original", id % 3]);
    if (bannerKey) assets.push([bannerKey, "banner", 3]);
    const entries = contents.map((label, index) => {
      const title = label + " " + (index + 1);
      const contentId = (id - 1) * 3 + index + 1;
      const cover = contentId % 8 === 0 ? key(contentId, 3) : null;
      content.run(contentId, id, index + 1, title, index, cover);
      if (cover) assets.push([cover, "original", contentId % 3]);
      return { title, status: "to_watch", categoryId: index + 1, ratingTenths: null };
    });
    catalog.series.push({ id, title, coverKey, banner, description: "", panoramaKey: null, favorite: false,
      genreIds: [], ratingAverage: null, createdAt: "", updatedAt: "", contents: entries });
  }
  const active = seriesCount - Math.floor(seriesCount / 20);
  for (let i = 0; i < linkCount; i++) {
    const series = i % active;
    const slot = Math.floor(i / active) % 3;
    const title = (i % 50 === 0 ? "Canción especial " : "Recurso audiovisual ") + String(i + 1).padStart(5, "0");
    link.run(i + 1, series * 3 + slot + 1, i % 4 + 1, title, "https://example.invalid/qa/" + i % (linkCount - 1),
      Number(i % 5 === 0), Math.floor(i / active / 3), i);
    if (i % 7 === 0) history.run(i + 1, 1700000000000 + Math.floor(i / 14) * 60000);
  }
  db.exec("COMMIT;");
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.close();
  return { catalog, assets };
}

function readLibrary(path, connection) {
  const start = performance.now();
  const db = connection ?? new DatabaseSync(path, { readOnly: true });
  try {
    const query = db.prepare(globalSql);
    query.setReturnArrays(true);
    const links = query.all().map((values) => Object.fromEntries(projection.map((field, index) =>
      [field, field === "favorite" ? Boolean(values[index]) : values[index]])));
    const categories = db.prepare("SELECT id,name FROM media_link_categories ORDER BY id").all();
    const recency = db.prepare(recencySql).all();
    return { library: { links, categories, recency }, sqlMs: performance.now() - start };
  } finally {
    if (!connection) db.close();
  }
}

async function trial(bundle, path, catalog, count, warm) {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://mylist.test", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  const connection = new DatabaseSync(path);
  let prefs = structuredClone(preferences);
  let scrollY = 0;
  let snapshots = 0;
  let reads = 0;
  let mutations = 0;
  let historyReads = 0;
  let previousOpening;
  let imageUrls = 0;
  const durations = [];
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.scrollTo = (_x, y) => { scrollY = y; };
  Object.defineProperty(window, "scrollY", { get: () => scrollY });
  window.__TAURI_INTERNALS__ = {
    convertFileSrc: (key, protocol) => {
      imageUrls++;
      return "http://" + protocol + ".localhost/" + key;
    },
    invoke: async (command, args) => {
      if (command === "catalog_list") return catalog;
      if (command === "catalog_preferences") {
        if (args.value) prefs = args.value;
        return prefs;
      }
      if (command === "storage_health") return { schemaVersion: 10 };
      if (command === "backup_access") return { kind: "status", status: { automatic: false, lastSuccess: null } };
      if (command === "media_link_library") {
        reads++;
        const { library, sqlMs } = readLibrary(path, warm ? connection : null);
        durations.push(sqlMs);
        snapshots = Buffer.byteLength(JSON.stringify(library));
        return library;
      }
      if (command === "media_link_change") {
        assert.equal(args.change.kind, "favorite");
        mutations++;
        connection.prepare("UPDATE media_links SET favorite=? WHERE id=?").run(Number(args.change.favorite), args.change.id);
        return { updatedAt: "", ratingAverage: null, items: [] };
      }
      if (command === "media_link_open") {
        previousOpening = connection.prepare("SELECT last_opened_at_ms AS openedAt FROM media_link_recency WHERE media_link_id=?").get(args.id);
        connection.prepare("REPLACE INTO media_link_recency VALUES (?,?)").run(args.id, Date.now());
        return "recorded";
      }
      if (command === "media_link_recency" && args.change === null) {
        historyReads++;
        return connection.prepare(recencySql).all();
      }
      throw new Error("Unexpected IPC " + command);
    },
  };
  const settle = () => new Promise((done) => setImmediate(done));
  const waitFor = async (predicate, step) => {
    const until = performance.now() + 30000;
    while (!predicate()) {
      if (performance.now() > until) throw Error("Timed out: " + step);
      await settle();
    }
    await settle();
  };
  const countCards = () => document.querySelectorAll(".link-card").length;
  const byText = (selector, text) => [...document.querySelectorAll(selector)].find((item) => item.textContent.trim().endsWith(text));
  const clickTab = (text) => byText(".links-tabs button", text).click();
  const ms = {};
  async function measure(step, action, complete) {
    const start = performance.now();
    action();
    await waitFor(complete, step);
    ms[step] = performance.now() - start;
  }
  let openedId;
  try {
    window.eval(bundle);
    await waitFor(() => document.querySelector(".catalog-grid .series-card"), "biblioteca");
    if (warm) {
      byText(".sidebar button", "Enlaces").click();
      await waitFor(() => countCards() > 0, "precalentar");
      clickTab("Todos");
      await waitFor(() => countCards() === count, "precalentar Todos");
      byText(".sidebar button", "Biblioteca").click();
      await waitFor(() => !document.querySelector(".links-view"), "salir");
      durations.length = 0;
      reads = 0;
      imageUrls = 0;
    }
    globalThis.gc?.();
    const heap = process.memoryUsage().heapUsed;
    await measure("entry", () => byText(".sidebar button", "Enlaces").click(), () => countCards() > 0);
    await measure("all", () => clickTab("Todos"), () => countCards() === count);
    const grid = document.querySelector(".links-grid");
    const nodes = grid.querySelectorAll("*").length;
    const imageTags = grid.querySelectorAll('img[loading="lazy"][decoding="async"]').length;
    const uniqueImages = new Set([...grid.querySelectorAll("img")].map((image) => image.src)).size;
    const lookupCount = imageUrls;
    globalThis.gc?.();
    const heapMiB = (process.memoryUsage().heapUsed - heap) / 1048576;
    const search = document.querySelector(".links-view input[type=search]");
    const input = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    await measure("search", () => {
      input.call(search, "cancion");
      search.dispatchEvent(new window.Event("input", { bubbles: true }));
    }, () => countCards() === Math.ceil(count / 50));
    await measure("filter", () => {
      const categories = document.querySelector(".links-view details.filter-bar__genres");
      categories.open = true;
      categories.querySelector("input").click();
    }, () => countCards() === Math.ceil(count / 100));
    const heart = document.querySelector(".links-grid .media-link-heart");
    const pressed = heart.getAttribute("aria-pressed");
    await measure("favorite", () => heart.click(), () => {
      const next = document.querySelector(".links-grid .media-link-heart");
      return next?.getAttribute("aria-pressed") !== pressed;
    });
    await measure("recent", () => clickTab("Recientes"), () => countCards() === 20);
    await measure("series", () => clickTab("Por serie"), () => document.querySelector(".link-series-card"));
    const source = document.querySelector(".link-series-card");
    const expected = source.getAttribute("data-series-id");
    scrollY = 500;
    await measure("detail", () => source.click(), () => document.querySelector(".link-series-content"));
    await measure("return", () => byText(".links-view button", "Volver a las series").click(),
      () => scrollY === 500 && document.activeElement?.getAttribute("data-series-id") === expected);
    const seriesSort = document.querySelector(".links-view select");
    await measure("sort", () => {
      seriesSort.value = "title_desc";
      seriesSort.dispatchEvent(new window.Event("change", { bubbles: true }));
    }, () => document.querySelector(".link-series-card")?.getAttribute("data-series-id") !== expected);
    clickTab("Recientes");
    await waitFor(() => countCards() === 20, "recientes antes de abrir");
    const recordingCard = document.querySelector(".links-grid .link-card:nth-child(2)");
    openedId = Number(recordingCard.dataset.linkId);
    await measure("history", () => recordingCard.querySelector(".link-card__title").click(),
      () => Number(document.querySelector(".links-grid .link-card")?.dataset.linkId) === openedId);
    assert.equal(reads, 2);
    assert.equal(mutations, 1);
    assert.equal(historyReads, 1);
    return { ms, nodes, imageTags, uniqueImages, lookupCount, heapMiB, reads, historyReads, sqlMs: summarize(durations), snapshots };
  } finally {
    dom.window.close();
    if (previousOpening) {
      connection.prepare("UPDATE media_link_recency SET last_opened_at_ms=? WHERE media_link_id=?").run(previousOpening.openedAt, openedId);
    } else if (openedId !== undefined) {
      connection.prepare("DELETE FROM media_link_recency WHERE media_link_id=?").run(openedId);
    }
    connection.exec("UPDATE media_links SET favorite=(id-1)%5=0;");
    connection.close();
  }
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2));
  return { median: quantile(.5), p95: quantile(.95) };
}

function compare(beforeFile, afterFile) {
  const read = (file) => readFileSync(file, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const before = read(beforeFile);
  const after = read(afterFile);
  const metrics = {
    entrada: (row) => row.ms.entry, todos: (row) => row.ms.all, búsqueda: (row) => row.ms.search,
    filtro: (row) => row.ms.filter, favorito: (row) => row.ms.favorite, recientes: (row) => row.ms.recent,
    series: (row) => row.ms.series, detalle: (row) => row.ms.detail, retorno: (row) => row.ms.return,
    orden: (row) => row.ms.sort, historial: (row) => row.ms.history, consultasHistorial: (row) => row.historyReads,
    nodos: (row) => row.nodes, heapMiB: (row) => row.heapMiB, imágenes: (row) => row.imageTags,
    urlsÚnicas: (row) => row.uniqueImages, urlsResueltas: (row) => row.lookupCount,
    consultasIPC: (row) => row.reads, bytes: (row) => row.snapshots,
  };
  console.log("| Enlaces | Modo | Métrica | Antes med/p95 | Después med/p95 | Δ mediana | Δ % |");
  console.log("| ---: | --- | --- | ---: | ---: | ---: | ---: |");
  for (const [, count] of sizes) {
    for (const mode of ["cold", "warm"]) {
      const select = (data) => data.filter((row) => row.count === count && row.mode === mode);
      const base = select(before);
      const next = select(after);
      if (!base.length || !next.length) continue;
      assert.equal(base.length, next.length, "La comparación requiere el mismo número de muestras");
      const comparison = Object.entries(metrics).map(([label, value]) => [label, base.map(value), next.map(value)]);
      const sqlSamples = (rows) => rows.flatMap((row) => [row.sqlMs.median, row.sqlMs.p95]);
      comparison.push(["sqlite", sqlSamples(base), sqlSamples(next)]);
      for (const [label, prior, current] of comparison) {
        if ([...prior, ...current].some((value) => value === undefined)) continue;
        const a = summarize(prior);
        const b = summarize(current);
        const delta = b.median - a.median;
        console.log("| " + [count, mode, label, a.median + "/" + a.p95, b.median + "/" + b.p95,
          delta.toFixed(2), a.median ? (delta * 100 / a.median).toFixed(1) : "—"].join(" | ") + " |");
      }
    }
  }
}

const args = process.argv.slice(2);
if (args[0] === "--compare") {
  assert.ok(args[1] && args[2], "Uso: --compare <antes.ndjson> <después.ndjson>");
  compare(args[1], args[2]);
} else if (args[0] === "--seed") {
  const scenario = sizes[Number(args[1]) - 1];
  assert.ok(scenario && args[2], "Uso: --seed <1..4> <directorio nuevo>");
  const root = resolve(args[2]);
  mkdirSync(root);
  const { assets } = seed(join(root, "database.sqlite3"), ...scenario);
  const { picture } = await import("./fixtures.mjs");
  const images = [[160, 240], [320, 480], [600, 360], [800, 350]].map(([w, h], i) => picture(w, h, i));
  mkdirSync(join(root, "covers"));
  for (const [key, name, pattern] of assets) {
    mkdirSync(join(root, "covers", key));
    writeFileSync(join(root, "covers", key, name), images[pattern]);
  }
  console.log(JSON.stringify({ root, series: scenario[0], links: scenario[1], assets: assets.length }));
} else {
  const [directory, repeat = "3", only] = args;
  assert.ok(directory && Number(repeat) > 0 && Number.isInteger(Number(repeat)), "Uso: multimedia.mjs <dist> [repeticiones] [escenario 1..4]");
  const assets = resolve(directory, "assets");
  const entry = readdirSync(assets).find((file) => /^index-.*\.js$/.test(file));
  assert.ok(entry);
  const bundle = readFileSync(join(assets, entry), "utf8");
  for (const [scenario, [series, count]] of sizes.entries()) {
    if (only && scenario + 1 !== Number(only)) continue;
    const root = mkdtempSync(join(tmpdir(), "mylist-multimedia-perf-"));
    const path = join(root, "database.sqlite3");
    try {
      const { catalog } = seed(path, series, count);
      for (let run = 1; run <= Number(repeat); run++) {
        for (const warm of [false, true]) {
          globalThis.gc?.();
          const result = await trial(bundle, path, catalog, count, warm);
          console.log(JSON.stringify({ scenario: scenario + 1, series, count, run, mode: warm ? "warm" : "cold", ...result }));
        }
      }
    } finally {
      unlinkSync(path);
      rmdirSync(root);
    }
  }
}

/* global Buffer */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { crc32, deflateSync } from "node:zlib";

export function picture(width, height, seed) {
  const chunk = (name, data) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * stride + 1 + x * 3;
      const tile = ((x >> 6) + (y >> 6) + seed) % 7;
      pixels[offset] = (Math.floor(x * 64 / width) + 26 * tile + 13 * seed) % 256;
      pixels[offset + 1] = (Math.floor(y * 128 / height) + 17 * tile + 19 * seed) % 256;
      pixels[offset + 2] = (40 + 23 * tile + 31 * seed) % 256;
    }
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}

const portraitSize = [640, 960];
const wideSize = [2400, 800];
const portraits = Array.from({ length: 8 }, (_, seed) => picture(...portraitSize, seed));
const wides = Array.from({ length: 4 }, (_, seed) => picture(...wideSize, seed));
const keyFor = (kind, id) => `11d0000${kind}-0000-4000-8000-${id.toString(16).padStart(12, "0")}`;
const rootFor = (root, kind, id) => join(root, "covers", keyFor(kind, id));
const filenames = {
  thumbnail: "thumbnail-v1.cache", detail: "detail-v1.cache",
  home: "home-v1.cache", panorama: "panorama-v1.cache",
};

export const seriesTitle = (id) => "Serie QA " + String(id).padStart(4, "0");
export const migrationFiles = readdirSync("src-tauri/migrations").sort().slice(0, 8);

export function seed(root, count, cache, prototype = false) {
  mkdirSync(root);
  mkdirSync(join(root, "covers"));
  const db = new DatabaseSync(join(root, "database.sqlite3"));
  const totals = { series: count, contents: 0, covers: 0, banners: 0, panoramas: 0, links: 0, favorites: 0, archived: 0 };
  const addAsset = (kind, id, pattern, wide) => {
    const folder = rootFor(root, kind, id);
    mkdirSync(folder);
    writeFileSync(join(folder, kind === 2 ? "banner" : "original"), (wide ? wides : portraits)[pattern]);
    if (cache) {
      const uses = kind === 2 ? ["home"] : kind === 4 ? ["panorama"] : ["thumbnail", "detail"];
      for (const variant of uses) {
        writeFileSync(join(folder, filenames[variant]), cache[variant][pattern]);
      }
    }
    return keyFor(kind, id);
  };
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN;");
    for (const file of migrationFiles) db.exec(readFileSync(join("src-tauri/migrations", file), "utf8"));
    db.exec("PRAGMA user_version=8; INSERT INTO settings VALUES ('backup.automatic.enabled','false');");
    db.prepare("INSERT INTO settings VALUES ('catalog.preferences.v1', ?)").run(JSON.stringify({ language: "es", theme: "dark" }));
    const genre = db.prepare("INSERT INTO genres VALUES (?, ?, ?)");
    const category = db.prepare("INSERT INTO categories VALUES (?, ?, ?)");
    const linkCategory = db.prepare("INSERT INTO media_link_categories VALUES (?, ?, ?)");
    for (const [i, name] of ["Acción", "Aventura", "Comedia", "Drama", "Fantasía", "Misterio", "Romance", "Ciencia ficción"].entries()) {
      genre.run(i + 1, name, name.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase());
    }
    for (const [i, name] of ["Temporada", "Película", "Especial", "OVA", "Corto"].entries()) {
      category.run(i + 1, name, name.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase());
    }
    for (const [i, name] of ["Apertura", "Cierre", "Tráiler"].entries()) {
      linkCategory.run(i + 1, name, name.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase());
    }
    const insertSeries = db.prepare(`INSERT INTO series
      (id,title,normalized_title,description,cover_key,panorama_key,favorite,banner_key,banner_x,banner_y,banner_width,banner_height)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const assignGenre = db.prepare("INSERT INTO series_genres VALUES (?, ?)");
    const content = db.prepare(`INSERT INTO contents
      (series_id,category_id,title,cover_key,description,opinion,release_year,sort_order,total_episodes,rating_tenths)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const link = db.prepare("INSERT INTO media_links (content_id,category_id,name,url,sort_order) VALUES (?,?,?,?,?)");
    const session = db.prepare(`UPDATE watch_sessions SET watched_episodes=?,status=?,started_on=?,finished_on=?,completed=?
      WHERE content_id=? AND active=1`);
    const history = db.prepare(`INSERT INTO watch_sessions
      (content_id,watched_episodes,status,started_on,finished_on,completed,active) VALUES
      (?,?,'finished','2020-01-01','2020-02-01',1,0)`);
    for (let id = 1; id <= count; id++) {
      const pattern = (id - 1) % portraits.length;
      const wide = (id - 1) % wides.length;
      const cover = id % 11 !== 0 ? addAsset(1, id, pattern, false) : null;
      const panorama = !prototype && (id === 1 || id % 7 === 0) ? addAsset(4, id, wide, true) : null;
      const banner = (prototype ? id <= 4 : id % 4 === 1) ? addAsset(2, id, prototype ? wide : Math.floor(id / 4) % wides.length, true) : null;
      const favorite = id % 4 === 0;
      const title = seriesTitle(id);
      insertSeries.run(id, title, title.toLowerCase(), "Sinopsis sintética de " + title, cover, panorama, Number(favorite),
        banner, banner ? 20 + (id % 5) * 10 : 50, banner ? 75 : 50, banner ? wideSize[0] : null, banner ? wideSize[1] : null);
      totals.covers += Number(Boolean(cover));
      totals.panoramas += Number(Boolean(panorama));
      totals.banners += Number(Boolean(banner));
      totals.favorites += Number(favorite);
      assignGenre.run(id, id % 8 + 1);
      assignGenre.run(id, (id + 3) % 8 + 1);
      const countForSeries = prototype ? 1 : id === 1 ? 96 : 4 + id % 7;
      for (let sort = 0; sort < countForSeries; sort++) {
        const index = ++totals.contents;
        const categoryId = sort % 5 + 1;
        const cover = !prototype && (id === 1 ? sort % 3 !== 0 : index % 3 === 0)
          ? addAsset(3, index, index % portraits.length, false) : null;
        totals.covers += Number(Boolean(cover));
        const episodes = 6 + (index % 5) * 6;
        const status = ["to_watch", "watching", "finished"][index % 3];
        const rating = index % 6 === 0 ? null : 55 + (index * 7) % 46;
        const contentId = content.run(id, categoryId, "Contenido QA " + String(sort + 1).padStart(3, "0"), cover,
          "Descripción sintética.\nSegunda línea.", "Opinión de prueba.", 2010 + index % 16, sort, episodes, rating).lastInsertRowid;
        session.run(status === "finished" ? episodes : status === "watching" ? 1 + index % 5 : 0, status,
          status === "to_watch" ? null : "2025-01-01", status === "finished" ? "2025-03-01" : null, Number(status === "finished"), contentId);
        if (index % 6 === 0) {
          history.run(contentId, episodes);
          totals.archived++;
        }
        if (index % 2 === 0) {
          link.run(contentId, index % 3 + 1, "Enlace QA", "https://example.com/qa/" + index, 0);
          totals.links++;
        }
      }
    }
    db.exec("COMMIT;");
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
  return totals;
}

export function fixtureCache(root) {
  const get = (kind, variant, count) => Array.from({ length: count }, (_, index) =>
    readFileSync(join(rootFor(root, kind, index + 1), filenames[variant])));
  const home = get(2, "home", wides.length);
  return {
    thumbnail: get(1, "thumbnail", portraits.length),
    detail: get(1, "detail", portraits.length),
    home,
    // These variants use the same bounds, resize and encoding on the same bytes.
    panorama: home,
  };
}

export function expectedFixtureCache(root) {
  return [
    ...Array.from({ length: portraits.length }, (_, i) => join(rootFor(root, 1, i + 1), filenames.thumbnail)),
    ...Array.from({ length: portraits.length }, (_, i) => join(rootFor(root, 1, i + 1), filenames.detail)),
    ...Array.from({ length: wides.length }, (_, i) => join(rootFor(root, 2, i + 1), filenames.home)),
  ];
}

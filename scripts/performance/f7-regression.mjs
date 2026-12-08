/* global console */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(".");
const [links, library, linkCss, catalogCss, motion] = await Promise.all([
  readFile(join(root, "src/features/links/LinkCards.tsx"), "utf8"),
  readFile(join(root, "src/features/library/Library.tsx"), "utf8"),
  readFile(join(root, "src/features/links/links.css"), "utf8"),
  readFile(join(root, "src/features/library/catalog.css"), "utf8"),
  readFile(join(root, "src/styles/motion.css"), "utf8"),
]);

assert.match(links, /data-large=\{links\.length > 1000/);
assert.match(library, /data-large=\{items\.length > 1000/);
assert.match(linkCss, /\.links-grid\[data-large="true"\][\s\S]*content-visibility:\s*auto/);
assert.match(catalogCss, /\.catalog-page__grid\[data-large="true"\][\s\S]*content-visibility:\s*auto/);
assert.match(motion, /prefers-reduced-motion:\s*no-preference/);

const assets = await readdir(join(root, "dist/assets"));
const cssAsset = assets.find((name) => name.endsWith(".css"));
assert.ok(cssAsset, "No se encontró el CSS compilado");
const builtCss = await readFile(join(root, "dist/assets", cssAsset), "utf8");
assert.match(builtCss, /content-visibility:auto/);

console.log(JSON.stringify({
  largeGridThreshold: 1000,
  deferredPaint: true,
  reducedMotionGuard: true,
  builtCss: cssAsset,
}));

/* global process, Buffer, fetch, AbortSignal, console, performance, window, document, requestAnimationFrame, scrollTo, innerHeight, URL, MutationObserver */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout } from "node:timers/promises";
import { expectedFixtureCache, fixtureCache, seed, seriesTitle } from "./fixtures.mjs";

const output = resolve(".cache/v11-performance");
const { identifier } = JSON.parse(await readFile(join(output, "tauri.json"), "utf8"));
assert.match(identifier, /^com\.mylist\.desktop\.perfqa-[0-9a-f]{32}$/);
const executable = join(output, "target", "release", "mylist.exe");
assert.ok((await readFile(executable)).includes(Buffer.from(identifier)));
const roaming = await realpath(process.env.APPDATA);
const temp = await realpath(tmpdir());
const storage = join(roaming, identifier);
await assert.rejects(stat(storage), { code: "ENOENT" });
const driver = process.env.MYLIST_PLAYWRIGHT
  ?? resolve(".cache/ui-check/node_modules/playwright-core/index.mjs");
const { chromium } = await import(pathToFileURL(driver).href);
const report = join(output, "results.ndjson");
const repetitions = Number(process.env.MYLIST_PERF_WARM_RUNS ?? "2");
assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 10);
const scratch = await mkdtemp(join(temp, "mylist-perfqa-"));
let launch = 0;

async function clean(parent, path, prefix) {
  const actual = await realpath(path);
  assert.equal(dirname(actual), parent);
  assert.ok(basename(actual).startsWith(prefix));
  await rm(actual, { recursive: true, maxRetries: 10, retryDelay: 200 });
}

async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

async function open(mode, check) {
  const port = await freePort();
  const started = performance.now();
  const app = spawn(executable, [], {
    stdio: "inherit", windowsHide: true,
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: join(scratch, "webview-" + ++launch),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port +
        ' --proxy-server=http://127.0.0.1:1 --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE *.localhost, EXCLUDE localhost"',
    },
  });
  const exited = new Promise((done) => app.once("exit", done));
  let browser;
  try {
    const endpoint = "http://127.0.0.1:" + port;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (app.exitCode !== null) throw new Error("MyList exited: " + app.exitCode);
      if ((await fetch(endpoint + "/json/version", { signal: AbortSignal.timeout(400) }).catch(() => null))?.ok) break;
      await setTimeout(60);
    }
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15_000 });
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? await context.waitForEvent("page");
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1180, height: 760 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => typeof window.startMyListPerformance === "function");
    const cdp = await context.newCDPSession(page);
    const browserCdp = await browser.newBrowserCDPSession();
    await cdp.send("Performance.enable");
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const requests = new Set();
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "mylist-cover.localhost") requests.add(url.pathname + "/" + (url.searchParams.get("variant") ?? "thumbnail"));
    });
    await page.evaluate((mode) => {
      const grid = new MutationObserver(() => {
        if (!document.querySelector(".catalog-grid .series-card")) return;
        performance.mark("cards-mounted");
        grid.disconnect();
      });
      grid.observe(document.getElementById("root"), { childList: true, subtree: true });
      const firstBanner = (event) => {
        if (event.target.matches?.(".home-banner__image[data-active=true]")) {
          performance.mark("banner-first");
          document.removeEventListener("load", firstBanner, true);
        }
      };
      document.addEventListener("load", firstBanner, true);
      window.startMyListPerformance(mode);
    }, mode);
    const result = await check({ page, cdp, browserCdp, pid: app.pid, started, requests });
    assert.deepEqual(errors, []);
    return result;
  } finally {
    if (app.pid && app.exitCode === null) {
      spawnSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Process -Id " + app.pid + ").CloseMainWindow()"], { windowsHide: true });
      await Promise.race([exited, setTimeout(1500)]);
      if (app.exitCode === null) {
        spawnSync("taskkill.exe", ["/pid", String(app.pid), "/t", "/f"], { windowsHide: true });
        await exited;
      }
    }
    await browser?.close().catch(() => {});
  }
}

function cacheReady(path) {
  return stat(path).then(() => true, (error) => {
    if (error.code !== "ENOENT") throw error;
    return false;
  });
}

async function waitAll(files) {
  const deadline = performance.now() + 45_000;
  while (performance.now() < deadline) {
    if ((await Promise.all(files.map(cacheReady))).every(Boolean)) return;
    await setTimeout(80);
  }
  throw new Error("Timed out waiting for the prototype image variants");
}

function card(page, id) {
  return page.locator(".catalog-grid .series-card").filter({ has: page.getByRole("heading", { name: seriesTitle(id), exact: true }) });
}

const libraryTab = (page) => page.locator(".workspace__tabs > button");

async function warmPrototype() {
  try {
    seed(storage, 8, null, true);
    const files = expectedFixtureCache(storage);
    return await open("eager", async ({ page }) => {
      const carousel = page.getByRole("region", { name: "Series destacadas" });
      await carousel.waitFor();
      for (const [index, indicator] of (await carousel.locator(".home-banner__dots button").all()).entries()) {
        await indicator.click();
        await page.waitForFunction((index) =>
          document.querySelectorAll(".home-banner__dots button")[index]?.getAttribute("aria-current") === "true", index);
      }
      for (let id = 1; id <= 8; id++) {
        await card(page, id).getByRole("button", { name: "Abrir serie", exact: true }).click();
        await page.locator(".series-hero__layout .cover img").waitFor();
        await libraryTab(page).click();
        await page.locator(".catalog-grid").waitFor();
      }
      await waitAll(files);
      return fixtureCache(storage);
    });
  } finally {
    if (await cacheReady(storage)) await clean(roaming, storage, identifier);
  }
}

async function snapshot(cdp, browserCdp, pid) {
  const { metrics: values } = await cdp.send("Performance.getMetrics");
  const metrics = Object.fromEntries(values.map(({ name, value }) => [name, value]));
  const data = await browserCdp.send("SystemInfo.getProcessInfo").catch(() => ({ processInfo: [] }));
  const pids = [pid, ...data.processInfo.map(({ id }) => id)].filter((id) => Number.isInteger(id) && id > 0);
  const output = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `@(Get-Process -Id ${[...new Set(pids)].join(",")} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,CPU) | ConvertTo-Json -Compress`,
  ], { encoding: "utf8", windowsHide: true });
  let processes = [];
  if (output.stdout?.trim()) {
    const parsed = JSON.parse(output.stdout.trim());
    processes = Array.isArray(parsed) ? parsed : [parsed];
  }
  return { metrics, processes, webviewProcesses: data.processInfo.length };
}

async function scrollPass(page, selector, speed, duration) {
  return page.evaluate(async ({ selector, speed, duration }) => {
    const startY = window.scrollY;
    const cards = [...document.querySelectorAll(selector)].map((image) => {
      const box = image.parentElement.getBoundingClientRect();
      return { image, start: box.top + startY, end: box.bottom + startY, gapStart: null };
    });
    let last, first;
    let samples = 0, blankFrames = 0, anyVisible = 0, blankSlots = 0, longestBlank = 0, peakBlank = 0;
    const intervals = [];
    return new Promise((resolve) => {
      function frame(now) {
        first ??= now;
        if (last !== undefined) intervals.push(now - last);
        last = now;
        const elapsed = now - first;
        scrollTo(0, startY + elapsed * speed / 1000);
        const viewportTop = window.scrollY;
        const viewportBottom = viewportTop + innerHeight;
        let blanks = 0;
        for (const card of cards) {
          if (card.end <= viewportTop || card.start >= viewportBottom) {
            card.gapStart = null;
            continue;
          }
          anyVisible++;
          if (card.image.complete && card.image.naturalWidth > 0) {
            card.gapStart = null;
            continue;
          }
          blanks++;
          card.gapStart ??= now;
          longestBlank = Math.max(longestBlank, now - card.gapStart);
        }
        samples++;
        blankSlots += blanks;
        peakBlank = Math.max(peakBlank, blanks);
        if (blanks) blankFrames++;
        if (elapsed < duration) return requestAnimationFrame(frame);
        intervals.sort((a, b) => a - b);
        resolve({ samples, blankFrames, anyVisible, blankSlots, longestBlank, peakBlank,
          p95: intervals[Math.ceil(intervals.length * .95) - 1] ?? null, scroll: window.scrollY - startY });
      }
      requestAnimationFrame(frame);
    });
  }, { selector, speed, duration });
}

async function waitCards(page, count) {
  await page.waitForFunction((count) => document.querySelectorAll(".catalog-grid .series-card").length === count, count);
}

async function timeAction(action) {
  const started = performance.now();
  await action();
  return performance.now() - started;
}

async function benchmark(mode, totals, cache, repetition) {
  try {
    const fixture = seed(storage, totals, cache);
    return await open(mode, async ({ page, cdp, browserCdp, pid, started, requests }) => {
      await waitCards(page, totals);
      const startupMs = performance.now() - started;
      await page.locator(".home-banner__image[data-active=true]").waitFor({ state: "visible" });
      const initial = await page.evaluate(() => {
        const time = (name) => performance.getEntriesByName(name).at(-1)?.startTime;
        const grid = document.querySelector(".catalog-grid");
        return { catalogMs: time("catalog-end") - time("catalog-start"), firstPaintMs: time("first-contentful-paint"),
          renderMs: time("cards-mounted") - time("catalog-end"), bannerMs: time("banner-first") - time("app-start"),
          initialCards: grid.children.length };
      });
      const startResources = await snapshot(cdp, browserCdp, pid);
      const startupRequests = requests.size;
      const beforeAction = performance.now();
      const catalogueImages = ".catalog-grid .cover img";
      const normal = await scrollPass(page, catalogueImages, 900, 700);
      const fast = await scrollPass(page, catalogueImages, 9000, 600);
      const backwards = await scrollPass(page, catalogueImages, -12000, 650);
      await page.evaluate(() => scrollTo(0, 0));
      const search = page.getByRole("searchbox");
      const searchMs = await timeAction(async () => {
        await search.fill(seriesTitle(totals));
        await waitCards(page, 1);
      });
      await search.fill("");
      await waitCards(page, totals);
      const favorite = page.locator(".filter-bar__row").getByRole("checkbox");
      const filterMs = await timeAction(async () => {
        await favorite.check();
        await waitCards(page, Math.floor(totals / 4));
      });
      await favorite.uncheck();
      await waitCards(page, totals);
      const openMs = await timeAction(async () => {
        await card(page, 1).getByRole("button", { name: "Abrir serie", exact: true }).click();
        await page.waitForFunction(() => document.querySelector(".content-list")?.children.length === 96);
      });
      const contents = await scrollPass(page, ".content-list .cover img", 1200, 650);
      await libraryTab(page).click();
      await waitCards(page, totals);
      await card(page, 2).getByRole("button", { name: "Abrir serie", exact: true }).click();
      await page.getByRole("heading", { name: seriesTitle(2), exact: true, level: 1 }).waitFor();
      const tabMs = await timeAction(async () => {
        await page.locator(".workspace__tabs").getByRole("button", { name: seriesTitle(1), exact: true }).click();
        await page.getByRole("heading", { name: seriesTitle(1), exact: true, level: 1 }).waitFor();
      });
      const navigationMs = performance.now() - beforeAction;
      const endResources = await snapshot(cdp, browserCdp, pid);
      const toMiB = (processes) => processes.reduce((total, item) => total + item.WorkingSet64, 0) / (1024 * 1024);
      const cpu = endResources.processes.reduce((total, item) => {
        const start = startResources.processes.find((previous) => previous.Id === item.Id);
        return total + Math.max(0, (item.CPU ?? 0) - (start?.CPU ?? 0));
      }, 0);
      return { fixture, mode, count: totals, repetition, cache: cache ? "warm" : "cold", startupMs, ...initial,
        searchMs, filterMs, openMs, tabMs, startupRequests, totalRequests: requests.size,
        normal, fast, backwards, contents,
        startMiB: toMiB(startResources.processes), endMiB: toMiB(endResources.processes),
        cpuSeconds: cpu, navigationMs, rendererTaskSeconds: endResources.metrics.TaskDuration - startResources.metrics.TaskDuration,
        rendererHeapMiB: endResources.metrics.JSHeapUsedSize / (1024 * 1024),
        measuredWebviewProcesses: endResources.webviewProcesses };
    });
  } finally {
    if (await cacheReady(storage)) await clean(roaming, storage, identifier);
  }
}

try {
  await writeFile(report, "");
  const cache = await warmPrototype();
  const modes = ["native", "eager", "io600", "io1000"];
  for (const mode of modes) {
    for (const count of [100, 300, 500]) {
      const cases = mode === "native" ? [[null, 1], ...Array.from({ length: repetitions }, (_, index) => [cache, index + 1])]
        : [...Array.from({ length: repetitions }, (_, index) => [cache, index + 1]), [null, 1]];
      for (const [materialized, repetition] of cases) {
        const sample = await benchmark(mode, count, materialized, repetition);
        await appendFile(report, JSON.stringify(sample) + "\n");
        console.log(JSON.stringify(sample));
      }
    }
  }
} finally {
  await clean(temp, scratch, "mylist-perfqa-");
}

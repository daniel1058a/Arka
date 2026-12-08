/* global process, console */
import { readFileSync } from "node:fs";

const path = process.argv[2] ?? ".cache/v11-performance/results.ndjson";
const rows = readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const modes = ["native", "eager", "io600", "io1000"];
const median = (values) => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  if (!sorted.length) return "—";
  const middle = Math.floor(sorted.length / 2);
  return ((sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2)).toFixed(1);
};

const grouped = (cache) => [100, 300, 500].flatMap((count) => modes.map((mode) => ({
  count, mode, samples: rows.filter((row) => row.cache === cache && row.count === count && row.mode === mode),
}))).filter(({ samples }) => samples.length);

for (const cache of ["cold", "warm"]) {
  console.log("\n## " + cache);
  const groups = grouped(cache);
  const criteria = ["startupMs", "catalogMs", "renderMs", "searchMs", "filterMs", "openMs", "tabMs", "bannerMs",
    "startupRequests", "totalRequests", "startMiB", "endMiB", "cpuSeconds", "rendererTaskSeconds"];
  console.log("| Series | Modo | n | " + criteria.join(" | ") + " |");
  console.log("| " + Array(criteria.length + 3).fill("---").join(" | ") + " |");
  for (const { count, mode, samples } of groups) {
    console.log("| " + [count, mode, samples.length, ...criteria.map((name) => median(samples.map((row) => row[name])))].join(" | ") + " |");
  }

  const scrollScenarios = ["normal", "fast", "backwards", "contents"];
  console.log("\n| Series | Modo | " + scrollScenarios.map((name) => name + " % / ms / p95").join(" | ") + " |");
  console.log("| " + Array(scrollScenarios.length + 2).fill("---").join(" | ") + " |");
  for (const { count, mode, samples } of groups) {
    const cells = scrollScenarios.map((name) => {
      const data = samples.map((row) => row[name]);
      return [
        median(data.map((scroll) => 100 * scroll.blankFrames / scroll.samples)),
        Math.max(...data.map((scroll) => scroll.longestBlank)).toFixed(1),
        median(data.map((scroll) => scroll.p95)),
      ].join(" / ");
    });
    console.log("| " + [count, mode, ...cells].join(" | ") + " |");
  }
}

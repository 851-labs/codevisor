// Compiling the entire UI test program can exhaust the Windows commit limit.
// Run complete source files serially and preserve the totals for test_all.
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"

const [blood, root, ...options] = process.argv.slice(2)
const mode = options.includes("--tag") ? "live" : options.includes("--skip-tag") ? "ordinary" : "all"
const totals = new Map()
let paths = []
let bytes = 0
let count = 0
let selected = 0
function run(paths) {
  console.log("Testing", ...paths)
  const result = spawnSync(blood, ["test", ...paths, ...options], {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  })
  if (result.error) throw result.error
  process.stdout.write(result.stdout)
  if (result.status !== 0) process.exit(result.status ?? 1)
  const summary = result.stdout.split("\n").findLast((line) => line.includes("listed="))
  if (!summary) throw new Error("Missing test totals")
  for (const [, name, value] of summary.matchAll(/(\w+)=(\d+)/g)) {
    totals.set(name, (totals.get(name) ?? 0) + Number(value))
  }
}

function finishBatch() {
  if (selected) run(paths)
  selected = 0
  paths = []
  bytes = 0
  count = 0
}

for (const file of readdirSync(root, { recursive: true }).sort()) {
  if (!file.endsWith(".blood")) continue
  const path = root.replace(/\/$/, "") + "/" + file.replaceAll("\\", "/")
  const source = readFileSync(path)
  const lines = source.toString("utf8").match(/^[ \t]*(?:@.*\)\s+)?test\s+"/gm) ?? []
  // Blood refuses an empty selection. Leave filtering within a file to Blood.
  if (!lines.length) continue
  // A small number of tests can still exercise many different type specializations.
  if (count + lines.length > 100 || bytes + source.length > 128 * 1024) finishBatch()
  bytes += source.length
  paths.push(path)
  count += lines.length
  selected += lines.filter((line) => mode === "all" || line.includes('@tag("live")') === (mode === "live")).length
}
finishBatch()
if (!totals.get("picked")) throw new Error("No UI tests found")
console.log("ok", ...Array.from(totals, ([name, n]) => name + "=" + n))

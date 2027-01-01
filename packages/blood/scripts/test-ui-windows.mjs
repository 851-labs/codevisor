// Compiling the entire UI test program can exhaust the Windows commit limit.
// Run complete source files serially and preserve the totals for test_all.
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"

const [blood, root, ...options] = process.argv.slice(2)
const totals = new Map()
let paths = []
let count = 0
function run() {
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
  paths = []
  count = 0
}

for (const file of readdirSync(root, { recursive: true }).sort()) {
  if (!file.endsWith(".blood")) continue
  const path = root + "/" + file.replaceAll("\\", "/")
  const tests = readFileSync(path, "utf8").match(/^\s*(?:@.*\)\s+)?test\s+"/gm)?.length ?? 0
  if (!tests) continue
  if (count && count + tests > 100) run()
  paths.push(path)
  count += tests
}
if (!count) throw new Error("No UI tests found")
run()
console.log("ok", ...Array.from(totals, ([name, n]) => name + "=" + n))

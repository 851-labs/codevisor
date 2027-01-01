import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"

const maxTestsPerBatch = 100
const maxBytesPerBatch = 128 * 1024
const testDeclaration = /^[ \t]*(?:@.*\)\s+)?test\s+"/gm

const [blood, root, ...options] = process.argv.slice(2)
const isSelected = selectionOf(options)
const totals = new Map()

for (const batch of batchesWithinMemory(testFiles())) {
  if (batch.some((file) => file.tests.some(isSelected))) runTests(batch.map((file) => file.path))
}
if (!totals.get("picked")) throw new Error("No UI tests found")
console.log("ok", ...Array.from(totals, ([name, count]) => `${name}=${count}`))

function isLive(test) {
  return test.includes('@tag("live")')
}

function selectionOf(given) {
  if (given.includes("--tag")) return isLive
  if (given.includes("--skip-tag")) return (test) => !isLive(test)
  return () => true
}

function testFiles() {
  return readdirSync(root, { recursive: true })
    .filter((name) => name.endsWith(".blood"))
    .toSorted((one, other) => one.localeCompare(other))
    .map(readTestFile)
    .filter((file) => file.tests.length > 0)
}

function readTestFile(name) {
  const path = `${root.replace(/\/$/, "")}/${name.replaceAll("\\", "/")}`
  const source = readFileSync(path)
  return { path, bytes: source.length, tests: source.toString("utf8").match(testDeclaration) ?? [] }
}

function batchesWithinMemory(files) {
  const batches = [[]]
  for (const file of files) {
    if (isTooLarge([...batches.at(-1), file])) batches.push([])
    batches.at(-1).push(file)
  }
  return batches
}

function isTooLarge(batch) {
  const tests = batch.reduce((sum, file) => sum + file.tests.length, 0)
  const bytes = batch.reduce((sum, file) => sum + file.bytes, 0)
  return tests > maxTestsPerBatch || bytes > maxBytesPerBatch
}

function runTests(paths) {
  console.log("Testing", ...paths)
  const result = spawnSync(blood, ["test", ...paths, ...options], {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"]
  })
  if (result.error) throw result.error
  process.stdout.write(result.stdout)
  if (result.status !== 0) process.exit(result.status ?? 1)
  addTotals(result.stdout)
}

function addTotals(output) {
  const summary = output.split("\n").findLast((line) => line.includes("listed="))
  if (!summary) throw new Error("Missing test totals")

  for (const [, name, count] of summary.matchAll(/(\w+)=(\d+)/g))
    totals.set(name, (totals.get(name) ?? 0) + Number(count))
}

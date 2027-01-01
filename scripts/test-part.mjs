import { execFileSync, spawnSync } from "node:child_process"
import { resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const ALONE = { server: "@codevisor/server", cloud: "@codevisor/cloud" }
const OTHERS = "others"
const MOST_OUTPUT = 64 * 1024 * 1024

export const parts = [...Object.keys(ALONE), OTHERS]

export function packagesOf(part, tasks) {
  if (!parts.includes(part)) throw new Error(`Unknown part of the tests: ${part}`)
  const tested = tasks
    .filter(({ task, command }) => task === "test:coverage" && command !== "<NONEXISTENT>")
    .map((task) => task.package)
  if (part !== OTHERS) return tested.filter((name) => name === ALONE[part])
  return tested.filter((name) => !Object.values(ALONE).includes(name))
}

function plannedTasks(filters) {
  const words = ["turbo", "run", "test:coverage", ...filters, "--dry=json"]
  const plan = execFileSync("bunx", words, { encoding: "utf8", maxBuffer: MOST_OUTPUT })
  return JSON.parse(plan.slice(plan.indexOf("{"))).tasks
}

function filtersFor(part, filters) {
  if (part === undefined) return filters
  return packagesOf(part, plannedTasks(filters)).map((name) => `--filter=${name}`)
}

function main() {
  const part = process.env.CODEVISOR_TEST_PART || undefined
  const filters = filtersFor(part, process.argv.slice(2))
  if (part !== undefined && filters.length === 0) {
    console.log(`Nothing that changed is tested by the part ${part}`)
    return
  }
  const run = spawnSync("bun", ["run", "test:coverage", ...filters], { stdio: "inherit" })
  process.exitCode = run.status ?? 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

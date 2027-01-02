import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { compareChanges } from "./comparing-changes.mjs"
import { compareReading } from "./comparing-reading.mjs"
import { gathered } from "./differences.mjs"
import { openHome } from "./home.mjs"
import { readingRoutes, writingRoutes } from "./routes.mjs"

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    many: { type: "string", default: "60" },
    only: { type: "string", default: "" },
    part: { type: "string", default: "" },
    report: { type: "string" }
  }
})
if (positionals.length !== 1) {
  console.error(
    "Use: node run.mjs compare [--part reading|changes] [--many 60] [--only word] [--report file] <home>"
  )
  process.exit(1)
}

const repo = resolve(import.meta.dirname, "../../..")
const { endpoints } = await import(join(repo, "packages/api/dist/openapi-endpoints.js"))
const answers = mkdtempSync(join(tmpdir(), "compared-answers-"))
mkdirSync(join(answers, "typescript"))

const comparison = {
  home: openHome(positionals[0]),
  answers,
  many: Number(options.many),
  reading: readingRoutes(endpoints, join(repo, "apps/server/src")).filter((route) =>
    route.includes(options.only)
  ),
  writing: writingRoutes(endpoints),
  differences: gathered(),
  say: (text) => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`)
}

const summaries = []
try {
  if (options.part !== "changes") summaries.push(await compareReading(comparison))
  if (options.part !== "reading") summaries.push(await compareChanges(comparison))
} finally {
  comparison.home.restore()
}

const all = comparison.differences.all()
const report = [
  ...summaries,
  `${all.length} kinds of difference`,
  ...all.map(
    ({ route, path, count, question, one, other }) =>
      `${count} × ${route} ${path}\n    TypeScript: ${one}\n    Blood:      ${other}\n    such as ${question}`
  )
].join("\n")
console.log(report)
if (options.report !== undefined) writeFileSync(options.report, `${report}\n`)
console.log(`The servers' logs are in ${answers}`)
process.exitCode = all.length === 0 ? 0 : 1

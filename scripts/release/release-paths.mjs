import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { globExpression } from "../check-plan.mjs"

const root = join(import.meta.dirname, "../..")
const MOST_OUTPUT = 256 * 1024 * 1024
const lists = JSON.parse(readFileSync(join(import.meta.dirname, "release-paths.json"), "utf8"))

export const buildPaths = lists.build
export const appPaths = lists.app
export const alphaPaths = [...lists.build, ...lists.alpha]

export const startsBuild = lastMatchOf(buildPaths)
export const changesAlpha = lastMatchOf(alphaPaths)
export const changesApp = lastMatchOf(lists.app)

function lastMatchOf(patterns) {
  const rules = patterns.map((pattern) => ({
    counts: !pattern.startsWith("!"),
    expression: globExpression(pattern.replace(/^!/, ""))
  }))
  return (file) => rules.findLast(({ expression }) => expression.test(file))?.counts ?? false
}

export function filesBetween(older, newer) {
  return git("diff", "--name-only", "--no-renames", older, newer).split("\n").filter(Boolean)
}

export function mergesOf(log) {
  return log
    .split("\u0001")
    .slice(1)
    .map((entry) => {
      const [head, ...files] = entry.split("\n").filter(Boolean)
      const [commit, time, title] = head.split("\u0002")
      return { commit, time, title, files }
    })
}

export function mergesSince(range, ...words) {
  return mergesOf(git("log", range, "--name-only", "--format=%x01%h%x02%cI%x02%s", ...words))
}

function git(...words) {
  return execFileSync("git", words, { cwd: root, encoding: "utf8", maxBuffer: MOST_OUTPUT })
}

function report(since) {
  const merges = mergesSince("HEAD", `--since=${since}`)
  const built = merges.filter(({ files }) => files.some(startsBuild))
  const released = built.filter(({ files }) => files.some(changesAlpha))
  console.log(`${merges.length} merges since ${since}`)
  console.log(`${merges.length - built.length} start no Build`)
  console.log(`${built.length} start a Build, and ${released.length} of them change the Alpha`)
  for (const { commit, time, title, files } of built) {
    const cause = files.find(changesAlpha) ?? files.find(startsBuild)
    const what = files.some(changesAlpha) ? "Alpha" : "Build"
    console.log(`${time.slice(0, 16)} ${what} ${commit} ${title} [${cause}]`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  report(process.argv[2] ?? "24 hours ago")

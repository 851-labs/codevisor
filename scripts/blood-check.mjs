import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { queue, runFrom } from "./blood-queue.mjs"

const EVERY_MS = 30_000
const FOLDERS = "test-blood-folders"
const NOTICES = new Set(["Failed tests", "Tests left out"])
const USAGE = `usage: node scripts/blood-check.mjs <linux|mac|windows> <folder or file with tests>...
       node scripts/blood-check.mjs <check> [linux|mac|windows]

It asks the queue for a run of this branch's pushed commit, waits for it and says what failed.
Checks: ${Object.keys(queue.checks)
  .filter((check) => check !== FOLDERS && !queue.checks[check].onlyMain)
  .join(", ")}`

export function requestFrom([first, ...rest]) {
  const systems = queue.checks[FOLDERS].systems
  if (systems.includes(first) && rest.length > 0)
    return { check: FOLDERS, fields: { system: first, tests: rest.join(" ") } }
  const check = queue.checks[first]
  if (!check || check.onlyMain || first === FOLDERS || rest.length > 1) return undefined
  const [system] = rest
  if (system === undefined) return { check: first, fields: {} }
  if (!check.systems.includes(system)) return undefined
  return { check: first, fields: check.systems.length > 1 ? { system } : {} }
}

const output = (program, ...words) => execFileSync(program, words, { encoding: "utf8" }).trim()

function pushedBranch() {
  const branch = output("git", "branch", "--show-current")
  if (branch === "" || branch === "main") throw new Error("Run this on a branch of yours")
  const pushed = output("git", "ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0]
  if (pushed !== output("git", "rev-parse", "HEAD"))
    throw new Error("Push your commits first: GitHub checks only what it has")
  return branch
}

function runsOf(check, branch) {
  const query = `branch=${encodeURIComponent(branch)}&event=workflow_dispatch&per_page=20`
  const path = `repos/{owner}/{repo}/actions/workflows/${check}.yml/runs?${query}`
  return JSON.parse(output("gh", "api", path)).workflow_runs.map(runFrom)
}

async function startedRun({ check, fields }, branch, asked) {
  for (;;) {
    const run = runsOf(check, branch).find(
      (each) =>
        each.isFromQueue &&
        each.started >= asked &&
        (fields.system === undefined || each.system === fields.system)
    )
    if (run) return run
    await sleep(EVERY_MS)
  }
}

async function endOf(id) {
  for (;;) {
    const fields = "status,conclusion,jobs"
    const run = JSON.parse(output("gh", "run", "view", String(id), "--json", fields))
    if (run.status === "completed") return run
    await sleep(EVERY_MS)
  }
}

export const toldBy = (annotations) =>
  annotations
    .filter(({ title }) => NOTICES.has(title))
    .map(({ title, message }) => `${title}:\n  ${message.replaceAll("\n", "\n  ")}`)

export const annotationsOnGitHub = ({ databaseId }) =>
  JSON.parse(output("gh", "api", `repos/{owner}/{repo}/check-runs/${databaseId}/annotations`))

export function reportOf({ conclusion, jobs }, annotationsOf) {
  const noticesOf = (job) => {
    try {
      return toldBy(annotationsOf(job))
    } catch {
      return [`The notices of ${job.name} couldn't be read.`]
    }
  }
  const ran = jobs.filter((job) => job.conclusion !== "skipped")
  const failed = jobs.filter((job) => job.conclusion === "failure")
  return [
    ...ran.flatMap(noticesOf),
    ...failed.map(
      (job) => `Failed: ${job.name}\n  gh run view --log-failed --job ${job.databaseId}`
    ),
    `Ended: ${conclusion}`
  ]
}

async function main(words) {
  const request = requestFrom(words)
  if (request === undefined) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  const branch = pushedBranch()
  const fields = Object.entries(request.fields).flatMap(([name, value]) => [
    "-f",
    `${name}=${value}`
  ])
  const asked = Date.now() - 5_000
  execFileSync("gh", ["workflow", "run", `${request.check}.yml`, "--ref", branch, ...fields], {
    stdio: "inherit"
  })
  console.log("Asked. It starts when main and the releases leave room.")
  const { id } = await startedRun(request, branch, asked)
  console.log(
    `Started: ${output("gh", "run", "view", String(id), "--json", "url", "--jq", ".url")}`
  )
  const run = await endOf(id)
  for (const line of reportOf(run, annotationsOnGitHub)) console.log(line)
  if (run.conclusion !== "success") process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2))

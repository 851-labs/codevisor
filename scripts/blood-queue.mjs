import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  expectedUse,
  keptForBranches,
  nameOf,
  narrowed,
  nextBranchRuns,
  replacedBy,
  wishesIn
} from "./blood-queue-branches.mjs"

const root = join(import.meta.dirname, "..")
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const REMEMBERED_MS = 12 * HOUR_MS
const DAILY_HOURS = { from: 7, until: 14 }
const COVERS_MERGES = new Set(["merges", "daily"])
const RUNS_PER_PAGE = 100
const SETTLED_AFTER_MS = 10 * 60_000

export const queue = JSON.parse(readFileSync(join(import.meta.dirname, "blood-queue.json"), "utf8"))

export function useOf({ settings, run, jobs, now }) {
  if (!isSettled(run, now)) return expectedUse(settings, run)
  const open = jobs.filter(({ status }) => status !== "completed")
  return {
    jobs: open.length,
    macs: open.filter(({ labels }) => labels.some((label) => /^(?:macos|xcode)-/.test(label)))
      .length
  }
}

const isSettled = (run, now) => now - run.started > SETTLED_AFTER_MS

export function roomLeft({ settings, active, due, kept = { jobs: 0, macs: 0 } }) {
  const free = { jobs: settings.jobs, macs: settings.macs }
  for (const run of active) {
    const use = run.use ?? settings.checks[run.check]
    free.jobs -= use.jobs
    free.macs -= use.macs
  }
  const left = { jobs: free.jobs - kept.jobs, macs: free.macs - kept.macs }
  const starts = []
  const ahead = due
    .filter((run) => !active.some((other) => isSame(run, other)))
    .toSorted((one, other) => one.since - other.since)
  for (const run of ahead) {
    const { jobs, macs } = settings.checks[run.check]
    if (jobs > left.jobs) {
      left.jobs = 0
      left.macs = 0
      break
    }
    if (macs > left.macs) {
      left.macs = 0
      continue
    }
    left.jobs -= jobs
    left.macs -= macs
    free.jobs -= jobs
    free.macs -= macs
    starts.push(run)
  }
  const forBranches = (kind) => Math.min(free[kind], Math.max(left[kind], 0) + kept[kind])
  return { starts, left: { jobs: forBranches("jobs"), macs: forBranches("macs") } }
}

export function nextRuns({ isReleaseWaiting, wishes = [], now = 0, ...input }) {
  if (isReleaseWaiting) return []
  const kept = keptForBranches({ ...input, wishes, now })
  const { starts, left } = roomLeft({ ...input, kept })
  return [...starts, ...nextBranchRuns({ ...input, wishes, left, now })]
}

const isSame = (one, other) =>
  other.isOnMain && one.check === other.check && COVERS_MERGES.has(other.scope)

export function pathsOf(settings, check) {
  const { paths, except = [] } = settings.checks[check]
  const unwanted = [...settings.never, ...except].map((path) => `:(exclude,glob)${path}`)
  return [...paths.map((path) => `:(glob)${path}`), ...unwanted]
}

export function dueAfterMerges({ settings, runs, changedSince }) {
  const checks = Object.keys(settings.checks).filter(
    (check) => settings.checks[check].paths.length > 0
  )
  return checks.flatMap((check) => {
    const last = runs.find(
      (run) => run.check === check && COVERS_MERGES.has(run.scope) && run.conclusion !== "cancelled"
    )
    if (last && !changedSince(last.sha, pathsOf(settings, check))) return []
    return [{ check, scope: "merges", since: last?.started ?? 0 }]
  })
}

export function dueDaily({ settings, now, runs }) {
  const date = new Date(now)
  const hour = date.getUTCHours()
  if (hour < DAILY_HOURS.from || hour >= DAILY_HOURS.until) return []
  const tonight = date.setUTCHours(DAILY_HOURS.from, 0, 0, 0)
  const wasStarted = (check) =>
    runs.some(
      (run) =>
        run.isOnMain &&
        run.check === check &&
        run.scope === "daily" &&
        run.conclusion !== "cancelled" &&
        run.started >= tonight
    )
  return Object.keys(settings.checks)
    .filter((check) => settings.checks[check].daily && !wasStarted(check))
    .map((check) => ({ check, scope: "daily", since: tonight - DAY_MS }))
}

export const dueOnMain = ({ daily, merges }) => [
  ...daily,
  ...merges.filter(({ check }) => daily.every((run) => run.check !== check))
]

export function runFrom(run) {
  const title = /^[^:]*(?:: (.+))? \((\w+)\)$/.exec(run.display_title)
  return {
    id: run.id,
    check: run.path.replace(/^.*\/|\.yml.*$/g, ""),
    scope: title?.[2],
    ...narrowed(title?.[1]),
    sha: run.head_sha,
    branch: run.head_branch,
    isOnMain: run.head_branch === "main",
    isFromQueue: run.actor?.login === "github-actions[bot]",
    conclusion: run.conclusion,
    started: Date.parse(run.created_at)
  }
}

function ask(path) {
  const repository = `repos/${process.env.GITHUB_REPOSITORY}/actions`
  return JSON.parse(
    execFileSync("gh", ["api", `${repository}/${path}`], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    })
  )
}

const runsWith = (query) =>
  ask(`runs?${query}&per_page=${RUNS_PER_PAGE}`).workflow_runs.map(runFrom)

function activeRuns() {
  return ["queued", "in_progress"].flatMap((status) => runsWith(`status=${status}`))
}

function recentRuns(now) {
  const since = new Date(now - REMEMBERED_MS).toISOString()
  const query = `event=workflow_dispatch&created=${encodeURIComponent(`>=${since}`)}`
  const found = []
  for (let page = 1; page <= 10; page++) {
    const runs = runsWith(`${query}&page=${page}`)
    found.push(...runs)
    if (runs.length < RUNS_PER_PAGE) break
  }
  return found
}

function withLastMerges(recent) {
  const isKnown = (check) =>
    queue.checks[check].paths.length === 0 ||
    recent.some((run) => run.isOnMain && run.check === check && COVERS_MERGES.has(run.scope))
  if (Object.keys(queue.checks).every(isKnown)) return recent
  return [...recent, ...runsWith("branch=main&event=workflow_dispatch")]
}

function branchesOnGitHub() {
  const words = ["ls-remote", "--heads", "origin"]
  const heads = execFileSync("git", words, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  })
  return new Set(heads.split("\n").map((line) => line.replace(/^.*refs\/heads\//, "")))
}

const jobsOf = (run) => ask(`runs/${run.id}/jobs?per_page=${RUNS_PER_PAGE}`).jobs

function waitsForGitHub(run) {
  return jobsOf(run).some((job) => job.status === "queued" && !job.labels.includes("self-hosted"))
}

function hasChanges(sha, paths) {
  try {
    const words = ["diff", "--name-only", sha, "HEAD", "--", ...paths]
    return execFileSync("git", words, { cwd: root, encoding: "utf8" }) !== ""
  } catch {
    return true
  }
}

function start(run) {
  const { check, branch = "main" } = run
  const fields = Object.entries({
    scope: run.scope,
    ...(run.system ? { system: run.system } : {}),
    ...(run.tests ? { tests: run.tests } : {})
  }).flatMap(([name, value]) => ["-f", `${name}=${value}`])
  const words = ["workflow", "run", `${check}.yml`, "--ref", branch, ...fields]
  const { status } = spawnSync("gh", words, { stdio: "inherit" })
  console.log(`${status === 0 ? "Started" : "COULDN'T START"} ${nameOf(run)}`)
  return status === 0
}

function end(run) {
  spawnSync("gh", ["run", "cancel", String(run.id)], { stdio: "inherit" })
  console.log(`Ended ${nameOf(run)}, as its branch asked anew`)
}

const list = (runs) => runs.map(nameOf).join(", ")

function main() {
  const isDryRun = process.argv.includes("--dry-run")
  const everything = activeRuns()
  const now = Date.now()
  const active = everything
    .filter((run) => run.check in queue.checks)
    .map((run) => {
      const jobs = isSettled(run, now) ? jobsOf(run) : []
      return { ...run, use: useOf({ settings: queue, run, jobs, now }) }
    })
  const releases = everything.filter((run) => queue.first.includes(run.check))
  const isReleaseWaiting = releases.some(waitsForGitHub)
  if (isReleaseWaiting) console.log("Build or a release waits for a machine, so nothing starts.")
  const recent = recentRuns(now)
  const merges = withLastMerges(recent).filter(({ isOnMain }) => isOnMain)
  const due = dueOnMain({
    daily: dueDaily({ settings: queue, now, runs: recent }),
    merges: dueAfterMerges({ settings: queue, runs: merges, changedSince: hasChanges })
  })
  const asked = wishesIn({ settings: queue, runs: recent })
  const branches = asked.length === 0 ? new Set() : branchesOnGitHub()
  const wishes = asked.filter(({ branch }) => branches.has(branch))
  console.log(`Active: ${active.map((run) => `${nameOf(run)}: ${run.use.jobs}`).join(", ")}`)
  console.log(`Due on main: ${list(due)}`)
  console.log(`Asked for by branches: ${list(wishes)}`)
  const outdated = replacedBy({ settings: queue, active, wishes })
  for (const run of outdated) {
    if (isDryRun) console.log(`Would end ${nameOf(run)}`)
    else end(run)
  }
  const starts = nextRuns({ settings: queue, active, isReleaseWaiting, due, wishes, now })
  if (isDryRun) for (const run of starts) console.log(`Would start ${nameOf(run)}`)
  else if (starts.filter((run) => !start(run)).some(({ branch }) => branch === undefined))
    process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

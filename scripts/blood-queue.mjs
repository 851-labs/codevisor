import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(import.meta.dirname, "..")
const HOUR_MS = 3_600_000
const DAILY_EVERY_MS = 22 * HOUR_MS
const DAILY_HOURS = { from: 7, until: 14 }
const RUNS_PER_PAGE = 100
const SETTLED_AFTER_MS = 10 * 60_000

export const queue = JSON.parse(readFileSync(join(import.meta.dirname, "blood-queue.json"), "utf8"))

export function useOf({ settings, run, jobs, now }) {
  const open = jobs.filter(({ status }) => status !== "completed")
  const isSettled = now - run.started > SETTLED_AFTER_MS
  if (!isSettled) return settings.checks[run.check]
  return {
    jobs: open.length,
    macs: open.filter(({ labels }) => labels.some((label) => /^(?:macos|xcode)-/.test(label)))
      .length
  }
}

export function nextRuns({ settings, active, isReleaseWaiting, due }) {
  if (isReleaseWaiting) return []
  const wanted = { jobs: settings.jobs, macs: settings.macs }
  for (const { check, use = settings.checks[check] } of active) {
    wanted.jobs -= use.jobs
    wanted.macs -= use.macs
  }
  const starts = []
  const ahead = due
    .filter((run) => !active.some((other) => isSame(run, other)))
    .toSorted((one, other) => one.since - other.since)
  for (const run of ahead) {
    const { jobs, macs } = settings.checks[run.check]
    if (jobs > wanted.jobs) break
    if (macs > wanted.macs) {
      wanted.macs = 0
      continue
    }
    wanted.jobs -= jobs
    wanted.macs -= macs
    starts.push(run)
  }
  return starts
}

const isSame = (one, other) =>
  other.isOnMain && one.check === other.check && one.scope === other.scope

export function pathsOf(settings, check) {
  const { paths, except = [] } = settings.checks[check]
  const unwanted = [...settings.never, ...except].map((path) => `:(exclude,glob)${path}`)
  return [...paths.map((path) => `:(glob)${path}`), ...unwanted]
}

export function dueAfterMerges({ settings, runs, changedSince }) {
  return Object.keys(settings.checks).flatMap((check) => {
    const last = runs.find(
      (run) => run.check === check && run.scope === "merges" && run.conclusion !== "cancelled"
    )
    if (last && !changedSince(last.sha, pathsOf(settings, check))) return []
    return [{ check, scope: "merges", since: last?.started ?? 0 }]
  })
}

export function dueDaily({ settings, now, lastOf }) {
  const hour = new Date(now).getUTCHours()
  if (hour < DAILY_HOURS.from || hour >= DAILY_HOURS.until) return []
  return Object.keys(settings.checks)
    .filter((check) => settings.checks[check].daily)
    .map((check) => ({ check, scope: "daily", since: lastOf(check) ?? 0 }))
    .filter(({ since }) => now - since > DAILY_EVERY_MS)
}

export function runFrom(run) {
  return {
    id: run.id,
    check: run.path.replace(/^.*\/|\.yml.*$/g, ""),
    scope: /\((\w+)\)$/.exec(run.display_title)?.[1],
    sha: run.head_sha,
    isOnMain: run.head_branch === "main",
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

const jobsOf = (run) => ask(`runs/${run.id}/jobs?per_page=${RUNS_PER_PAGE}`).jobs

function waitsForGitHub(run) {
  return jobsOf(run).some((job) => job.status === "queued" && !job.labels.includes("self-hosted"))
}

function lastDaily(check) {
  return ask(`workflows/${check}.yml/runs?branch=main&per_page=${RUNS_PER_PAGE}`)
    .workflow_runs.map(runFrom)
    .find((run) => run.scope === "daily" && run.conclusion !== "cancelled")?.started
}

function hasChanges(sha, paths) {
  try {
    const words = ["diff", "--name-only", sha, "HEAD", "--", ...paths]
    return execFileSync("git", words, { cwd: root, encoding: "utf8" }) !== ""
  } catch {
    return true
  }
}

function start({ check, scope }) {
  execFileSync("gh", ["workflow", "run", `${check}.yml`, "--ref", "main", "-f", `scope=${scope}`], {
    stdio: "inherit"
  })
  console.log(`Started ${check} (${scope})`)
}

function main() {
  const isDryRun = process.argv.includes("--dry-run")
  const everything = activeRuns()
  const now = Date.now()
  const active = everything
    .filter((run) => run.check in queue.checks)
    .map((run) => ({ ...run, use: useOf({ settings: queue, run, jobs: jobsOf(run), now }) }))
  const releases = everything.filter((run) => queue.first.includes(run.check))
  const isReleaseWaiting = releases.some(waitsForGitHub)
  if (isReleaseWaiting) console.log("Build or a release waits for a machine, so nothing starts.")
  const runs = runsWith("branch=main&event=workflow_dispatch")
  const due = [
    ...dueAfterMerges({ settings: queue, runs, changedSince: hasChanges }),
    ...(process.env.GITHUB_EVENT_NAME === "schedule"
      ? dueDaily({ settings: queue, now, lastOf: lastDaily })
      : [])
  ]
  const used = active.map(({ check, scope, use }) => `${check} (${scope}): ${use.jobs}`)
  console.log(`Active, with the machines they use: ${used.join(", ")}`)
  console.log(`Due: ${due.map(({ check, scope }) => `${check} (${scope})`).join(", ")}`)
  for (const run of nextRuns({ settings: queue, active, isReleaseWaiting, due })) {
    if (isDryRun) console.log(`Would start ${run.check} (${run.scope})`)
    else start(run)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

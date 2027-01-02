import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { runFrom } from "./blood-queue.mjs"

const MOST_LOOKS = 12
const COVERS_MAIN = new Set(["merges", "daily"])
const CHOSEN_BY_CHANGES = /^(?:(?:test|client)-\w+(?: \/|$)|parts$)/

export function failedTestsIn(annotations) {
  const lists = annotations.flatMap(({ message }) => {
    const [first, ...lines] = message.trimEnd().split("\n")
    const count = /^(\d+) failed:$/.exec(first)?.[1]
    return count === undefined ? [] : [{ count: Number(count), lines }]
  })
  const isComplete = lists.length > 0 && lists.every(({ count, lines }) => lines.length === count)
  return isComplete ? lists.flatMap(({ lines }) => lines) : undefined
}

export function lastLook({ runs, isKnown, jobsOf, annotationsOf }) {
  const looks = runs
    .filter((run) => run.isOnMain && COVERS_MAIN.has(run.scope) && isKnown(run.sha))
    .filter(({ conclusion }) => conclusion === "success" || conclusion === "failure")
    .slice(0, MOST_LOOKS)
  for (const run of looks) {
    const again = run.conclusion === "success" ? [] : redIn(jobsOf(run), annotationsOf)
    if (again !== undefined) return { base: run.sha, again }
  }
  return { base: "", again: [] }
}

function redIn(jobs, annotationsOf) {
  const red = jobs
    .filter(({ name }) => CHOSEN_BY_CHANGES.test(name))
    .filter(({ conclusion }) => conclusion !== "success" && conclusion !== "skipped")
  const found = red.map((job) =>
    job.conclusion === "failure" ? failedTestsIn(annotationsOf(job)) : undefined
  )
  return found.includes(undefined) ? undefined : found.flat()
}

function ask(path) {
  const words = ["api", `repos/${process.env.GITHUB_REPOSITORY}/${path}`]
  return JSON.parse(execFileSync("gh", words, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }))
}

function isInHistory(sha) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

function main(workflow) {
  const query = "branch=main&event=workflow_dispatch&status=completed&per_page=60"
  const { base, again } = lastLook({
    runs: ask(`actions/workflows/${workflow}/runs?${query}`).workflow_runs.map(runFrom),
    isKnown: isInHistory,
    jobsOf: (run) => ask(`actions/runs/${run.id}/jobs?per_page=100`).jobs,
    annotationsOf: (job) => ask(`check-runs/${job.id}/annotations?per_page=100`)
  })
  const text = `base=${base}\nagain<<END_OF_TESTS\n${again.join("\n")}\nEND_OF_TESTS\n`
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text)
  console.log(base === "" ? "No earlier look at main counts." : `The last look at main: ${base}`)
  if (again.length > 0) console.log(`Red then, and run again:\n${again.join("\n")}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv[2])

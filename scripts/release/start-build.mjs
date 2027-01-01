import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

import { changesApp, mergesSince, startsBuild } from "./release-paths.mjs"

const HOUR_MS = 3_600_000
const USUAL_PACE_MS = HOUR_MS
const LONGEST_PAUSE_MS = 3 * HOUR_MS
const REPAIR = /^Repair main:/

export function reasonToBuild({ now, last, merges }) {
  if (last === undefined) return "there is none yet"
  if (last.isActive) return undefined
  const repair = merges.find(({ title }) => REPAIR.test(title))
  if (repair) return `${repair.commit} repairs main`
  const visible = merges.find(({ files }) => files.some(changesApp))
  if (visible) return `${visible.commit} changes the app`
  const pause = now - last.started
  const counted = merges.filter(({ files }) => files.some(startsBuild))
  if (counted.length > 0 && pause >= USUAL_PACE_MS)
    return `${counted.length} merges count, and the last Build started an hour ago`
  return pause >= LONGEST_PAUSE_MS ? "the last Build started three hours ago" : undefined
}

export function lastBuild(runs) {
  const real = runs.filter(({ conclusion }) => conclusion !== "cancelled")
  const last = real[0]
  return (
    last && {
      sha: last.head_sha,
      started: Date.parse(last.created_at),
      isActive: real.some(({ status }) => status !== "completed")
    }
  )
}

function mergesAfter(last) {
  return last === undefined ? [] : mergesSince(`${last.sha}..HEAD`)
}

function main() {
  const path = `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/build.yml/runs`
  const answer = execFileSync("gh", ["api", `${path}?branch=main&per_page=30`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  })
  const last = lastBuild(JSON.parse(answer).workflow_runs)
  const reason = reasonToBuild({ now: Date.now(), last, merges: mergesAfter(last) })
  if (reason === undefined) {
    console.log(last.isActive ? "A Build runs already." : "No Build is due.")
    return
  }
  console.log(`A Build is due: ${reason}.`)
  if (process.argv.includes("--dry-run")) return
  execFileSync("gh", ["workflow", "run", "build.yml", "--ref", "main"], { stdio: "inherit" })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

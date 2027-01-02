#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { completeNotesUrl, githubNotes } from "./github-notes.mjs"

const option = (name) => {
  const index = process.argv.indexOf(`--${name}`)
  return index < 0 ? undefined : process.argv[index + 1]
}

const channel = option("channel")
const version = option("version")
const commit = option("commit") ?? "HEAD"
const output = option("output")
const githubOutput = option("github-output")
const updateOrigin = process.env.CODEVISOR_UPDATE_ORIGIN ?? "https://updates.codevisor.dev"
const repository = process.env.GITHUB_REPOSITORY ?? "851-labs/codevisor"

if (!["alpha", "stable"].includes(channel) || !version || !output) {
  throw new Error(
    "usage: generate-release-notes.mjs --channel <alpha|stable> --version <version> --commit <sha> --output <path> [--github-output <path>]"
  )
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
const commitSHA = git("rev-parse", commit)
const tags = git("tag", "--merged", commit, "--sort=-version:refname").split("\n").filter(Boolean)
const stablePattern = /^v\d+\.\d+\.\d+$/
const baseTag = tags.find(
  (tag) => stablePattern.test(tag) && git("rev-list", "-n", "1", tag) !== commitSHA
)
const range = baseTag ? `${baseTag}..${commit}` : commit
const records = git("log", "--no-merges", "--format=%H%x09%s", range)
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [sha, ...subjectParts] = line.split("\t")
    return { sha, subject: subjectParts.join("\t").trim() }
  })
if (records.length === 0) {
  throw new Error(`No release-note commits found in ${range}`)
}

function releaseNoteGroup(subject) {
  if (/^(fix|perf)(\(|:|!)/i.test(subject)) return "Fixed"
  return /^feat(\(|:|!)/i.test(subject) ? "Added" : "Changed"
}

const groups = { Added: [], Fixed: [], Changed: [] }
for (const record of records) {
  const normalized = record.subject.replace(
    /^(feat|fix|refactor|perf|build|ci|docs|test|chore)(\([^)]*\))?!?:\s*/i,
    ""
  )
  const group = releaseNoteGroup(record.subject)
  const short = record.sha.slice(0, 7)
  groups[group].push(
    `- ${normalized} ([${short}](https://github.com/${repository}/commit/${record.sha}))`
  )
}

const heading = channel === "alpha" ? `Codevisor ${version} Alpha` : `Codevisor ${version}`
const sections = Object.entries(groups)
  .filter(([, entries]) => entries.length > 0)
  .map(([name, entries]) => `## ${name}\n\n${entries.join("\n")}`)
const title = `# ${heading}`
const completeNotes = completeNotesUrl(updateOrigin, version)
const summaryFile = join(import.meta.dirname, "notes", `${version}.md`)
const summary =
  channel === "stable" && existsSync(summaryFile)
    ? readFileSync(summaryFile, "utf8").trim()
    : undefined
const listed = summary === undefined ? sections : [summary, "# Every change", ...sections]
const notes = `${[title, ...listed].join("\n\n")}\n`
writeFileSync(output, notes)
if (githubOutput) {
  const page =
    summary === undefined
      ? githubNotes(notes, completeNotes)
      : `${title}\n\n${summary}\n\nEvery single change is in the [complete notes](${completeNotes}).\n`
  writeFileSync(githubOutput, page)
}
console.log(`Wrote ${records.length} commits from ${baseTag ?? "repository start"} to ${output}`)

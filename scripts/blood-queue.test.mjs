import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import {
  dueAfterMerges,
  dueDaily,
  dueOnMain,
  nextRuns,
  pathsOf,
  queue,
  runFrom,
  useOf
} from "./blood-queue.mjs"

const settings = {
  jobs: 6,
  macs: 2,
  first: ["build"],
  never: ["**/*.md"],
  checks: {
    large: { jobs: 4, macs: 0, daily: true, paths: ["apps/**"], except: ["apps/pictures/**"] },
    mac: { jobs: 2, macs: 2, daily: true, paths: ["apps/**"] },
    small: { jobs: 1, macs: 0, daily: false, paths: ["tools/**"] },
    smallMac: { jobs: 1, macs: 1, daily: false, paths: ["tools/**"] }
  }
}
const due = (check, since, scope = "merges") => ({ check, scope, since })
const running = (check, scope = "merges", isOnMain = true) => ({ check, scope, isOnMain })
const smallRun = (sha, conclusion, started) => ({
  check: "small",
  scope: "merges",
  sha,
  conclusion,
  started
})
const nightly = (started, conclusion = "success") => ({
  check: "large",
  scope: "daily",
  isOnMain: true,
  conclusion,
  started
})
const dailyAt = (now, runs) => dueDaily({ settings, now, runs }).map(({ check }) => check)
const names = (input) =>
  nextRuns({ settings, active: [], isReleaseWaiting: false, ...input }).map(({ check }) => check)

test("nothing starts while Build or a release waits for a machine", () => {
  assert.deepEqual(names({ due: [due("small", 1)], isReleaseWaiting: true }), [])
})

test("whoever waited longest goes first, as long as there is room", () => {
  const waiting = [due("small", 3), due("large", 1), due("mac", 2)]
  assert.deepEqual(names({ due: waiting }), ["large", "mac"])
  assert.deepEqual(names({ due: waiting, active: [running("mac", "daily")] }), ["large"])
})

const job = (status, label) => ({ status, labels: [label] })

test("a run that is under way takes what it really uses, and a new one what it may", () => {
  const jobs = [job("completed", "ubuntu-24.04"), job("queued", "xcode-27")]
  const now = 100 * 60_000
  const use = (started) => useOf({ settings, run: { check: "large", started }, jobs, now })
  assert.deepEqual(use(0), { jobs: 1, macs: 1 })
  assert.equal(use(now - 60_000), settings.checks.large)
  const active = [{ ...running("large"), use: use(0) }]
  assert.deepEqual(names({ due: [due("small", 1)], active }), ["small"])
})

test("a large check that has no room isn't overtaken for ever", () => {
  const waiting = [due("large", 1), due("small", 2)]
  assert.deepEqual(names({ due: waiting, active: [running("mac"), running("small", "all")] }), [])
})

test("a check that waits for a Mac holds up the others with Macs, and no one else", () => {
  const waiting = [due("mac", 1), due("smallMac", 2), due("small", 3)]
  const active = [running("smallMac", "all", false)]
  assert.deepEqual(names({ due: waiting, active }), ["small"])
})

test("a check runs once at a time on main, and a branch doesn't stand in for it", () => {
  assert.deepEqual(names({ due: [due("small", 1)], active: [running("small")] }), [])
  const onBranch = [running("small", "merges", false)]
  assert.deepEqual(names({ due: [due("small", 1)], active: onBranch }), ["small"])
})

test("merges count since the last run that wasn't cancelled", () => {
  const asked = []
  const found = dueAfterMerges({
    settings: { ...settings, checks: { small: settings.checks.small } },
    runs: [smallRun("c", "cancelled", 3), smallRun("b", "failure", 2), smallRun("a", "success", 1)],
    changedSince: (sha, paths) => asked.push([sha, paths]) > 0
  })
  assert.deepEqual(found, [due("small", 2)])
  assert.deepEqual(asked, [["b", [":(glob)tools/**", ":(exclude,glob)**/*.md"]]])
})

test("a nightly run answers the merges before it, and they don't get one of their own", () => {
  const night = { ...smallRun("n", "success", 5), scope: "daily" }
  const small = { ...settings, checks: { small: settings.checks.small } }
  const input = { settings: small, runs: [night, smallRun("m", "success", 2)] }
  assert.deepEqual(dueAfterMerges({ ...input, changedSince: (sha) => sha !== "n" }), [])
  assert.deepEqual(dueAfterMerges({ ...input, changedSince: () => true }), [due("small", 5)])
  const both = dueOnMain({
    daily: [due("large", 1, "daily")],
    merges: [due("large", 2), due("small", 3)]
  })
  assert.deepEqual(both, [due("large", 1, "daily"), due("small", 3)])
  assert.deepEqual(names({ due: [due("small", 1)], active: [running("small", "daily")] }), [])
})

test("documents and approved pictures start nothing", () => {
  assert.ok(pathsOf(settings, "large").includes(":(exclude,glob)apps/pictures/**"))
  assert.ok(pathsOf(settings, "small").includes(":(exclude,glob)**/*.md"))
})

test("a daily run is due once a night", () => {
  const night = Date.parse("2027-01-02T08:00:00Z")
  const hour = 3_600_000
  assert.deepEqual(dailyAt(night, [nightly(night - 24 * hour)]), ["large", "mac"])
  assert.deepEqual(dailyAt(night, []), ["large", "mac"])
  assert.deepEqual(dailyAt(night, [nightly(night - hour / 2)]), ["mac"])
  assert.deepEqual(dailyAt(night, [nightly(night - hour / 2, "cancelled")]), ["large", "mac"])
  assert.deepEqual(dailyAt(night + 9 * hour, []), [])
})

test("the nightly checks go before what came in by merges", () => {
  const night = Date.parse("2027-01-02T08:00:00Z")
  const tonight = dueDaily({ settings, now: night, runs: [] })
  const started = names({ due: [due("large", night - 3_600_000), ...tonight] })
  assert.deepEqual(started, ["large", "mac"])
})

test("a run says what it covers in its title", () => {
  const run = runFrom({
    id: 1,
    path: ".github/workflows/check-client-pictures.yml",
    display_title: "Check client pictures (daily)",
    head_sha: "a",
    head_branch: "main",
    conclusion: null,
    created_at: "2027-01-01T00:00:00Z"
  })
  assert.deepEqual([run.check, run.scope, run.isOnMain], ["check-client-pictures", "daily", true])
})

const folder = join(import.meta.dirname, "../.github/workflows")
const usesMac = (text) => /\b(macos|xcode)-\d/.test(text.replaceAll(/^\s*key:.*$/gm, ""))
const textOf = (name) => readFileSync(join(folder, `${name}.yml`), "utf8")

const gate =
  "(github.ref == 'refs/heads/main' || (inputs.scope == 'branch' && github.actor == 'github-actions[bot]'))"
const jobsIn = (text) => text.split("\njobs:\n")[1].split(/\n(?= {2}[\w-]+:\n)/)

test("only the queue starts the checks it knows, and it hears when one ends", () => {
  const starter = textOf("start-blood-checks")
  for (const [check, { paths }] of Object.entries(queue.checks)) {
    const text = textOf(check)
    const title = /^name: (.*)$/m.exec(text)[1]
    assert.doesNotMatch(text, /^ {2}(push|pull_request|schedule):/m, check)
    if (paths.length > 0) assert.match(text, /options: \[all, merges, daily(?:, branch)?\]/, check)
    const runName = /^run-name: "?(.*?)"?$/m.exec(text)[1]
    assert.ok(runName.startsWith(title) && runName.endsWith(" (${{ inputs.scope }})"), check)
    assert.ok(starter.includes(`- ${title}\n`), check)
  }
})

test("a run that somebody starts on a branch uses no machine, and the queue's does", () => {
  for (const [check, { onlyMain, paths }] of Object.entries(queue.checks)) {
    if (onlyMain) continue
    for (const block of jobsIn(textOf(check))) {
      const condition = /^ {4}if: (.*)$/m.exec(block.split("\n    steps:")[0])?.[1] ?? ""
      const isOnlyForMain =
        condition.includes("github.ref == 'refs/heads/main'") && !condition.includes(gate)
      const isOnlyForQueue = condition.includes(
        "inputs.scope == 'branch' && github.actor == 'github-actions[bot]'"
      )
      assert.ok(
        isOnlyForMain || (paths.length > 0 ? condition.includes(gate) : isOnlyForQueue),
        `${check}: ${block.slice(0, 30)}`
      )
    }
  }
})

test("no other workflow takes one of GitHub's Macs by itself", () => {
  const byHand = ["notarize-client-blood", "release-blood-mac"]
  const unknown = readdirSync(folder)
    .map((name) => name.replace(".yml", ""))
    .filter((name) => usesMac(textOf(name)))
    .filter((name) => !(queue.checks[name]?.macs > 0))
  assert.deepEqual(unknown, ["build", "nightly", ...byHand])
})

test("the signed app is built again when a package of its Mac library changes", () => {
  const swift = "packages/swift/CodevisorMacHost"
  const manifest = readFileSync(join(import.meta.dirname, "..", swift, "Package.swift"), "utf8")
  const used = [...manifest.matchAll(/\.package\(path: "\.\.\/([\w-]+)"/g)].map((match) => match[1])
  assert.ok(used.length > 0)
  const { paths } = queue.checks["build-client-blood"]
  for (const name of ["CodevisorMacHost", ...used])
    assert.ok(paths.includes(`packages/swift/${name}/**`), name)
})

test("the check of some folders leaves out what needs a real screen, as the others do", () => {
  const commands = textOf("test-blood-folders").match(/^.*\bb(?:\.cmd)? test .*$/gm)
  assert.equal(commands.length, 3)
  for (const command of commands) assert.match(command, / --skip-tag screen$/)
})

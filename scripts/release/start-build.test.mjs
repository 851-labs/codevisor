import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { lastBuild, reasonToBuild } from "./start-build.mjs"

const MINUTE = 60_000
const now = Date.parse("2027-01-01T12:00:00Z")
const merge = (file, title = "Change something") => ({ commit: "abc", title, files: [file] })
const reason = (minutesAgo, merges, isActive = false) =>
  reasonToBuild({ now, merges, last: { started: now - minutesAgo * MINUTE, isActive } })

const run = (head_sha, conclusion, status = "completed") => ({
  head_sha,
  conclusion,
  status,
  created_at: "2027-01-01T11:00:00Z"
})

test("what people see in the app is built at once", () => {
  for (const file of [
    "apps/macos/Codevisor/AppDelegate.swift",
    "apps/ios/Codevisor/App.swift",
    "packages/swift/CodevisorUI/Sources/CodevisorUI/Row.swift",
    "packages/net/crates/codevisor-net/src/lib.rs"
  ])
    assert.match(reason(1, [merge("docs/a.md"), merge(file)]), /changes the app/, file)
})

test("a repair of main is built at once, whatever it touches", () => {
  const repair = merge("apps/client/main.blood", "Repair main: ask the server first")
  assert.match(reason(1, [repair]), /repairs main/)
})

test("everything else that counts waits until an hour after the last start", () => {
  const server = merge("apps/server/src/serve.ts")
  assert.equal(reason(59, [server]), undefined)
  assert.match(reason(60, [server]), /1 merges count/)
  const tests = merge("packages/swift/CodevisorUI/Tests/CodevisorUITests/RowTests.swift")
  assert.equal(reason(59, [tests]), undefined)
})

test("Blood alone starts a Build only after three hours", () => {
  const blood = merge("apps/client/main.blood")
  assert.equal(reason(179, [blood]), undefined)
  assert.match(reason(180, [blood]), /three hours/)
  assert.match(reason(180, []), /three hours/)
})

test("one Build runs at a time", () => {
  assert.equal(reason(300, [merge("apps/macos/a.swift")], true), undefined)
})

test("a cancelled Build doesn't count, and an older one that still runs does", () => {
  const last = lastBuild([run("c", "cancelled"), run("b", "failure"), run("a", null, "queued")])
  assert.deepEqual(last, { sha: "b", started: now - 60 * MINUTE, isActive: true })
  assert.equal(lastBuild([]), undefined)
})

test("Build starts by this pace, by hand, and by a clock of its own in case this breaks", () => {
  const workflows = join(import.meta.dirname, "../../.github/workflows")
  const build = readFileSync(join(workflows, "build.yml"), "utf8")
  assert.doesNotMatch(build, /^ {2}push:/m)
  assert.match(build, /^ {2}workflow_dispatch:/m)
  assert.match(build, /cron: "\d+ \*\/6 \* \* \*"/)
  const starter = readFileSync(join(workflows, "start-blood-checks.yml"), "utf8")
  assert.match(starter, /push:\n {4}branches: \[main\]\n/)
  assert.ok(starter.indexOf("start-build.mjs") < starter.indexOf("blood-queue.mjs"))
})

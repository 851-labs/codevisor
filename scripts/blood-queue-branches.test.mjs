import assert from "node:assert/strict"
import { test } from "node:test"

import { requestFrom } from "./blood-check.mjs"
import { replacedBy, wishesIn } from "./blood-queue-branches.mjs"
import { nextRuns, runFrom } from "./blood-queue.mjs"

const check = (systems, jobs, macs) => ({ systems, jobs, macs, paths: ["apps/**"] })
const settings = {
  jobs: 13,
  macs: 3,
  branches: 6,
  never: [],
  checks: {
    clientLinux: check(["linux"], 4, 0),
    serverLinux: check(["linux"], 2, 0),
    clientMac: check(["mac"], 2, 2),
    clientWindows: check(["windows"], 2, 0),
    app: check(["linux", "mac", "windows"], 4, 1),
    preview: { ...check(["linux"], 1, 0), onlyMain: true }
  }
}
const asked = (name, branch, started, more = {}) => ({
  check: name,
  branch,
  started,
  conclusion: "skipped",
  isOnMain: false,
  isFromQueue: false,
  ...more
})
const fromQueue = (name, branch, started, more = {}) =>
  asked(name, branch, started, { conclusion: null, isFromQueue: true, ...more })
const wishes = (...runs) => wishesIn({ settings, runs })
const short = (runs) => runs.map(({ check: name, branch }) => `${name} ${branch}`)
const main = (name) => ({ check: name, scope: "merges", since: 5 })
const read = (title) => {
  const { system, tests, scope } = runFrom({
    path: ".github/workflows/test-blood-folders.yml",
    display_title: title,
    head_branch: "a",
    actor: { login: "somebody" },
    created_at: "2027-01-01T00:00:00Z"
  })
  return [system, tests, scope]
}
const starts = (input) =>
  short(nextRuns({ settings, active: [], isReleaseWaiting: false, due: [], ...input }))

test("what somebody asks for on a branch waits until the queue has started it", () => {
  assert.deepEqual(short(wishes(asked("clientLinux", "a", 1))), ["clientLinux a"])
  assert.deepEqual(wishes(asked("clientLinux", "a", 1), fromQueue("clientLinux", "a", 2)), [])
  const again = asked("clientLinux", "a", 3)
  assert.equal(
    wishes(asked("clientLinux", "a", 1), fromQueue("clientLinux", "a", 2), again).length,
    1
  )
})

test("only the newest of the same wishes counts", () => {
  const found = wishes(asked("clientLinux", "a", 1), asked("clientLinux", "a", 2))
  assert.deepEqual(
    found.map(({ since }) => since),
    [2]
  )
})

test("a run that really ran, one of main and one that only main has are no wishes", () => {
  assert.deepEqual(wishes(asked("clientLinux", "a", 1, { conclusion: "success" })), [])
  assert.deepEqual(wishes(asked("clientLinux", "main", 1, { isOnMain: true })), [])
  assert.deepEqual(wishes(asked("preview", "a", 1)), [])
  assert.deepEqual(wishes(asked("clientLinux", "a", 1, { tests: "a; rm -rf b" })), [])
})

test("branches get at most their share, the oldest first", () => {
  const waiting = wishes(
    asked("clientWindows", "c", 3),
    asked("clientLinux", "a", 1),
    asked("clientWindows", "b", 2)
  )
  assert.deepEqual(starts({ wishes: waiting }), ["clientLinux a", "clientWindows b"])
})

test("main goes first, and what waits there isn't overtaken by a branch", () => {
  const waiting = wishes(asked("serverLinux", "a", 1))
  assert.deepEqual(starts({ wishes: waiting, due: [main("clientLinux")] }), [
    "clientLinux undefined",
    "serverLinux a"
  ])
  const full = [{ ...fromQueue("app", "main", 1), isOnMain: true, use: { jobs: 10, macs: 1 } }]
  assert.deepEqual(starts({ wishes: waiting, due: [main("clientLinux")], active: full }), [])
  assert.deepEqual(starts({ wishes: waiting, isReleaseWaiting: true }), [])
})

test("a branch has one run per system at a time", () => {
  const active = [fromQueue("clientLinux", "a", 1)]
  const waiting = wishes(asked("serverLinux", "a", 2), asked("clientWindows", "a", 3))
  assert.deepEqual(starts({ wishes: waiting, active }), ["clientWindows a"])
  assert.deepEqual(starts({ wishes: wishes(asked("serverLinux", "b", 2)), active }), [
    "serverLinux b"
  ])
})

test("one system of a check takes one machine, and leaves the other systems alone", () => {
  const active = [fromQueue("app", "a", 1, { system: "windows" })]
  const mac = asked("app", "a", 2, { system: "mac" })
  assert.deepEqual(starts({ wishes: wishes(mac), active }), ["app a"])
  const noMac = { ...settings, macs: 0 }
  assert.deepEqual(starts({ settings: noMac, wishes: wishes(mac) }), [])
})

test("a newer wish ends the older run of the same check, and no other", () => {
  const active = [
    fromQueue("clientLinux", "a", 1),
    fromQueue("serverLinux", "b", 1),
    fromQueue("clientWindows", "a", 1),
    asked("clientLinux", "a", 1, { conclusion: null })
  ]
  const ended = replacedBy({ settings, active, wishes: wishes(asked("clientLinux", "a", 2)) })
  assert.deepEqual(ended, [active[0]])
})

test("a run says in its title what it is for", () => {
  const folders = "apps/client/window packages/blood/ui/doc"
  assert.deepEqual(read(`Test Blood folders: mac ${folders} (all)`), ["mac", folders, "all"])
  assert.deepEqual(read("Build the Blood app: windows (branch)"), ["windows", undefined, "branch"])
  assert.deepEqual(read("Build the Blood app (all)"), [undefined, undefined, "all"])
})

test("an agent asks for folders, for a check or for one system of it", () => {
  assert.deepEqual(requestFrom(["mac", "apps/client/a", "b"]), {
    check: "test-blood-folders",
    fields: { system: "mac", tests: "apps/client/a b" }
  })
  assert.deepEqual(requestFrom(["check-client-blood-linux"]), {
    check: "check-client-blood-linux",
    fields: {}
  })
  assert.deepEqual(requestFrom(["build-client-blood", "windows"]).fields, { system: "windows" })
  const wrong = [[], ["mac"], ["release-blood"], ["check-client-blood-linux", "mac"], ["nothing"]]
  for (const words of wrong) assert.equal(requestFrom(words), undefined)
})

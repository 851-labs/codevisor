import assert from "node:assert/strict"
import { test } from "node:test"

import { failedTestsIn, lastLook } from "./blood-look.mjs"

const run = (sha, conclusion, more = {}) => ({
  sha,
  conclusion,
  isOnMain: true,
  scope: "merges",
  ...more
})
const job = (name, conclusion, messages = []) => ({ name, conclusion, messages })
const look = (runs, jobs = {}) =>
  lastLook({
    runs,
    isKnown: (sha) => sha !== "gone",
    jobsOf: ({ sha }) => jobs[sha],
    annotationsOf: ({ messages }) => messages.map((message) => ({ message }))
  })
const RED = "Process completed with exit code 1."

test("a run that failed counts as a look, and what was red in it runs again", () => {
  const jobs = {
    b: [
      job("parts", "success"),
      job("check / mac", "failure", [RED]),
      job("test-1 / turn", "skipped"),
      job("test-1 / mac", "failure", [RED, "2 failed:\nui.one: no\nkit.two: no"])
    ]
  }
  const found = look([run("b", "failure"), run("a", "success")], jobs)
  assert.deepEqual(found, { base: "b", again: ["ui.one: no", "kit.two: no"] })
})

test("a run that doesn't say everything that was red is no look", () => {
  const unclear = [
    [job("test-1", "failure", [RED])],
    [job("test-1", "failure", ["3 failed:\nui.one: no\nand 2 more"])],
    [job("test-1", "cancelled")],
    [job("parts", "failure", [RED]), job("test-1", "skipped")]
  ]
  for (const jobs of unclear)
    assert.equal(look([run("b", "failure"), run("a", "success")], { b: jobs }).base, "a")
})

test("only whole runs of main that are in its history count", () => {
  const runs = [
    run("x", "cancelled"),
    run("y", "success", { isOnMain: false }),
    run("z", "success", { scope: "all" }),
    run("gone", "success"),
    run("night", "success", { scope: "daily" }),
    run("a", "success")
  ]
  assert.deepEqual(look(runs), { base: "night", again: [] })
  assert.deepEqual(look([]), { base: "", again: [] })
})

test("the failed tests are read only from a complete list", () => {
  assert.deepEqual(failedTestsIn([{ message: "1 failed:\nui.one: no" }]), ["ui.one: no"])
  assert.equal(failedTestsIn([{ message: RED }]), undefined)
})

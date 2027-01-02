import assert from "node:assert/strict"
import { test } from "node:test"

import { reportOf, toldBy } from "./blood-check.mjs"

const failed = {
  title: "Failed tests",
  message: "2 failed:\nsome.first: wrong\nsome.second: wrong"
}
const leftOut = { title: "Tests left out", message: "3 live tests were left out." }
const others = [
  { title: "", message: "Process completed with exit code 1." },
  { title: "Node.js 20 is deprecated", message: "Use another one." }
]
const linux = { name: "linux", databaseId: 7, conclusion: "success" }
const refuse = () => {
  throw new Error("HTTP 502")
}
const windows = { name: "windows", databaseId: 8, conclusion: "skipped" }

test("only the notices about tests are told, each with its lines below it", () => {
  assert.deepEqual(toldBy([others[0], failed, others[1], leftOut]), [
    "Failed tests:\n  2 failed:\n  some.first: wrong\n  some.second: wrong",
    "Tests left out:\n  3 live tests were left out."
  ])
  assert.deepEqual(toldBy(others), [])
  assert.deepEqual(toldBy([]), [])
})

test("the end of a check has the notices of the jobs that ran", () => {
  const asked = []
  const annotationsOf = (job) => {
    asked.push(job.name)
    return [leftOut]
  }

  const passed = reportOf({ conclusion: "success", jobs: [linux, windows] }, annotationsOf)
  assert.deepEqual(passed, ["Tests left out:\n  3 live tests were left out.", "Ended: success"])
  assert.deepEqual(asked, ["linux"])
})

test("notices that can't be read change nothing about the result", () => {
  const bad = { ...linux, conclusion: "failure" }

  assert.deepEqual(reportOf({ conclusion: "success", jobs: [linux] }, refuse), [
    "The notices of linux couldn't be read.",
    "Ended: success"
  ])
  assert.deepEqual(reportOf({ conclusion: "failure", jobs: [bad] }, refuse), [
    "The notices of linux couldn't be read.",
    "Failed: linux\n  gh run view --log-failed --job 7",
    "Ended: failure"
  ])
  assert.deepEqual(
    reportOf({ conclusion: "failure", jobs: [bad] }, () => null),
    [
      "The notices of linux couldn't be read.",
      "Failed: linux\n  gh run view --log-failed --job 7",
      "Ended: failure"
    ]
  )
})

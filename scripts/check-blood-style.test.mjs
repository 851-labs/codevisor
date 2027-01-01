import assert from "node:assert/strict"
import test from "node:test"

import { findingsIn, hasFinished } from "./check-blood-style.mjs"

const long = "apps/client/window/update.blood:91: 124 characters  [long]"
const full = "apps/client/connection has 11 files side by side, more than 10  [room]"
const output = [long, full, "style: 2 to correct, ./b style --help says what is meant", ""].join(
  "\r\n"
)

test("only what is in a changed file, or in the folder of one, counts", () => {
  assert.deepEqual(findingsIn(output, ["apps/client/window/update.blood"]), [long])
  assert.deepEqual(findingsIn(output, ["apps/client/connection/roster.blood"]), [full])
  assert.deepEqual(findingsIn(output, ["apps/client/connection/live/live.blood"]), [])
})

test("a package's own findings count for every file in its folder", () => {
  const findings = [
    "apps/client/feed/feed.blood is in no package  [layout]",
    "apps/client/feed is a Part and uses client.window, a Composition  [kinds]",
    "apps/client/feed/package.blood has .Fs, which nothing in it uses  [caps]",
    "apps/client/feed/State: State has 31 fields, more than 30  [parts]"
  ]
  const text = findings.join("\n")

  assert.deepEqual(findingsIn(text, ["apps/client/feed/feed.blood"]), findings)
  assert.deepEqual(findingsIn(text, ["apps/client/feed/state.blood"]), findings.slice(1))
  assert.deepEqual(findingsIn(text, ["apps/client/main.blood"]), [])
})

test("a style check that couldn't run is not a clean one", () => {
  assert.equal(hasFinished({ status: 1, output }), true)
  assert.equal(hasFinished({ status: 0, output: "" }), true)
  assert.equal(hasFinished({ status: 1, output: "error: native link failed" }), false)
  assert.equal(hasFinished({ status: null, output: "" }), false)
})

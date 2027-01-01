import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { byCodeUnit } from "./check-plan.mjs"
import { packagesOf, parts } from "./test-part.mjs"

const task = (name, command = "vitest run") => ({ task: "test:coverage", package: name, command })
const tasks = [
  task("@codevisor/server"),
  task("@codevisor/cloud"),
  task("@codevisor/api"),
  task("@codevisor/untested", "<NONEXISTENT>"),
  { task: "build", package: "@codevisor/db", command: "tsc" }
]

test("each tested package is in exactly one part", () => {
  const found = parts.flatMap((part) => packagesOf(part, tasks))
  assert.deepEqual(found.toSorted(byCodeUnit), [
    "@codevisor/api",
    "@codevisor/cloud",
    "@codevisor/server"
  ])
  assert.deepEqual(packagesOf("server", tasks), ["@codevisor/server"])
  assert.deepEqual(packagesOf("others", tasks), ["@codevisor/api"])
})

test("a part whose package didn't change has nothing to do", () => {
  assert.deepEqual(packagesOf("cloud", [task("@codevisor/api")]), [])
  assert.throws(() => packagesOf("clod", tasks), /Unknown part/)
})

test("CI runs every part", () => {
  const workflow = readFileSync(join(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8")
  const alone = /part: \[(.*)\]/.exec(workflow)[1].split(", ")
  const beside = /CODEVISOR_TEST_PART: (\w+)/.exec(workflow)[1]
  assert.deepEqual([...alone, beside].toSorted(byCodeUnit), parts.toSorted(byCodeUnit))
})

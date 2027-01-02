import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const CLIENT = "apps/client/one_tests.blood"
const ENGINE = "packages/blood/ui/two_tests.blood"

for (const broken of [CLIENT, ENGINE, null]) {
  test(`the tests on Linux ${broken ? `fail when those of ${broken} do` : "pass when all do"}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "client-ci-"))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const scripts = join(root, "packages/blood/scripts")
    mkdirSync(scripts, { recursive: true })
    mkdirSync(join(root, ".codevisor-development/artifacts/blood/ci-store"), { recursive: true })
    copyFileSync(join(import.meta.dirname, "ci.sh"), join(scripts, "ci.sh"))
    writeFileSync(join(scripts, "ci-tests.mjs"), `console.log("${CLIENT}\\n${ENGINE}")\n`)
    writeFileSync(join(root, "b"), `#!/bin/sh\n[ "$2" != "${broken}" ]\n`, { mode: 0o755 })

    const env = { ...process.env, HOME: root, CLIENT_SYSTEM: "linux", CLIENT_TESTS: "all" }
    const run = spawnSync("sh", [join(scripts, "ci.sh"), "run", "test-1"], { env, encoding: "utf8" })
    assert.deepEqual([run.status, run.stderr], [broken ? 1 : 0, ""])
    assert.match(run.stdout, new RegExp(`test ${CLIENT} .*\n.*test ${ENGINE} `))
  })
}

const RED = "client.window.a test that was red: assert failed"
function chosen(what, env) {
  const program = join(import.meta.dirname, "ci-tests.mjs")
  const from = { ...process.env, BASE_COMMIT: "HEAD", CLIENT_SYSTEM: "mac", CLIENT_TESTS: "live", RED_TESTS: "", ...env }
  const run = spawnSync("node", [program, what], { cwd: join(import.meta.dirname, "../../.."), env: from, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  return run.stdout.trim()
}

test("after a merge a Mac runs the client's ordinary tests only where one was red", () => {
  assert.equal(chosen("parts", {}), "[]")
  assert.equal(chosen("parts", { RED_TESTS: RED }), '["client-few","test-few"]')
  assert.match(chosen("client-few", { RED_TESTS: RED }), /^(?:apps\/client\/window\/\S+\n?)+$/)
  const all = JSON.parse(chosen("parts", { BASE_COMMIT: "" }))
  assert.ok(all.length > 1 && all.every((part) => part.startsWith("test-")))
})

test("a red live test runs again without the ordinary tests of its package", () => {
  const red = "kit.glass_contrast_tests.Labels on glass have a contrast of 4.5 over any color, and secondary text one of 3: no"
  assert.equal(chosen("parts", { RED_TESTS: red }), '["test-few"]')
  assert.match(chosen("test-few", { RED_TESTS: red }), /kit\/glass_contrast_tests\.blood/)
})

test("a red test of an unknown package brings all tests back", () => {
  const all = JSON.parse(chosen("parts", { RED_TESTS: "nobody.knows this: no" }))
  assert.ok(all.some((part) => part.startsWith("client-")) && all.some((part) => part.startsWith("test-")))
})

test("Windows runs the client's tests again while one of them is red", () => {
  assert.equal(chosen("differs", { CLIENT_SYSTEM: "windows" }), "false")
  assert.equal(chosen("differs", { CLIENT_SYSTEM: "windows", RED_TESTS: RED }), "true")
})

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

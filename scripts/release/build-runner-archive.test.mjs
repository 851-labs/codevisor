import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"

import { stageRunner } from "./build-runner-archive.mjs"

test("the core runs outside the server tree with native dependencies and no media tools", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "runner package "))
  t.after(() => rmSync(work, { force: true, recursive: true }))
  const root = join(work, "server")
  const core = join(work, "core")
  const media = join(work, "media")
  const put = (file, contents = "") => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), contents)
  }
  for (const file of ["TARGET", "VERSION", "BUILD.json", "private/credentials.json"]) put(file)
  put("packages/agent-runtime/dist/ndjson-worker.js")
  put("packages/files/dist/pdf-preview-worker.js")
  put(
    "packages/runner/dist/standalone/standalone-runner.js",
    `
    import { readFileSync } from "node:fs"
    import terminal from "node-pty"
    import asset from "asset"
    export const start = () => terminal + readFileSync(new URL(asset, import.meta.url), "utf8")
  `
  )
  put(
    "packages/runner/dist/standalone/standalone-main.js",
    `
    import { start } from "./standalone-runner.js"
    console.log(start())
  `
  )
  put("packages/terminal/resources/fixture", "resource")
  put("packages/automation/resources/automation-skills/codevisor/SKILL.md", "Codevisor tools")
  put("node_modules/@jitl/quickjs-ng-wasmfile-release-sync/engine.wasm", "engine")
  put("node_modules/asset/index.js", 'module.exports = "../../../terminal/resources/fixture"')
  put("node_modules/asset/LICENSE", "bundled dependency notice")
  put("node_modules/node-pty/package.json", JSON.stringify({ dependencies: { binding: "*" } }))
  put("node_modules/node-pty/index.js", 'module.exports = require("binding")')
  put("node_modules/node-pty/node_modules/binding/package.json", "{}")
  put("node_modules/node-pty/node_modules/binding/index.js", 'module.exports = "nested "')
  put(
    "node_modules/sharp/package.json",
    JSON.stringify({
      optionalDependencies: { "linux-binding": "*", "other-platform": "*" }
    })
  )
  for (const name of [
    "linux-binding",
    "better-sqlite3",
    "quickjs-emscripten",
    "@jitl/quickjs-ng-wasmfile-release-sync",
    "ffmpeg-static",
    "pdfjs-dist",
    "@napi-rs/canvas"
  ]) {
    put("node_modules/" + name + "/package.json", "{}")
  }

  const link = join(work, "current")
  symlinkSync(root, link, "dir")
  await stageRunner(link, core, media)
  assert.equal(readFileSync(join(core, "RUNNER_PROTOCOL"), "utf8").trim(), "1")
  rmSync(root, { recursive: true })
  const output = execFileSync(join(core, "bin/codevisor-runner"), { encoding: "utf8" })
  assert.equal(output.trim(), "nested resource")
  assert.match(
    readFileSync(join(core, "THIRD-PARTY-NOTICES.txt"), "utf8"),
    /bundled dependency notice/
  )
  assert.equal(
    readFileSync(
      join(core, "packages/automation/resources/automation-skills/codevisor/SKILL.md"),
      "utf8"
    ),
    "Codevisor tools"
  )
  assert.ok(
    existsSync(join(core, "node_modules/@jitl/quickjs-ng-wasmfile-release-sync/engine.wasm"))
  )
  assert.ok(!existsSync(join(core, "private")))
  assert.ok(!existsSync(join(core, "node_modules/sharp")))
  assert.ok(!existsSync(join(core, "node_modules/linux-binding")))
  assert.ok(existsSync(join(media, "node_modules/linux-binding/package.json")))
  assert.ok(!existsSync(join(media, "node_modules/node-pty")))
})

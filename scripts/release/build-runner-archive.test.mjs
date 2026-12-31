import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  cpSync,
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

test("the protocol 1 launcher forwards CLI requests before loading the managed server and media", async (t) => {
  const { core, media, launch } = await stage(t)
  assert.equal(readFileSync(join(core, "RUNNER_PROTOCOL"), "utf8").trim(), "1")
  assert.equal(readFileSync(join(core, "RUNNER_UPDATE"), "utf8").trim(), "1")
  assert.ok(!existsSync(join(core, "node_modules/sharp")))
  assert.ok(!existsSync(join(core, "node_modules/linux-binding")))
  assert.ok(!existsSync(join(media, "node_modules/node-pty")))

  const provision = ["--data-dir", "machine data", "--provision"]
  assert.deepEqual(launch(provision, "invite"), { args: provision, input: "invite" })
  const update = [
    "--data-dir",
    "machine data",
    "--activate-update",
    "next",
    "device",
    "active",
    "2"
  ]
  assert.deepEqual(launch(update), { args: update, input: "" })

  cpSync(media, core, { recursive: true })
  writeFileSync(join(core, "VERSION"), "2-alpha.5")
  assert.deepEqual(launch(["--data-dir", "machine data"]), {
    terminal: "nested resource",
    preview: "native preview",
    migration: "initial schema",
    version: "2-alpha.5",
    skill: "attach files",
    mascot: "mascot data"
  })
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
})

test("catalog launches a packaged plugin with its dependencies and excludes development tools", async (t) => {
  const { core, run } = await stage(t)
  const descriptor = JSON.parse(readFileSync(join(core, "plugins/calendar/server.json"), "utf8"))
  const { bundled, entry } = descriptor._meta["dev.codevisor/plugin"]
  assert.equal(run(join("plugins", bundled, entry)), "calendar: native account")
  assert.equal(run("packages/automation/dist/browser-pdf-text-worker.js"), "browser worker")
  assert.equal(run("packages/worktrees/dist/tree-copy-main.js"), "copy worker")
  assert.equal(run("packages/db/dist/database-save-main.js"), "save worker")
  assert.equal(readFileSync(join(core, "plugins/popular.json"), "utf8"), '{"servers":[]}')
  assert.equal(
    readFileSync(join(core, "apps/server/dist/config/linear-oauth-client.json"), "utf8"),
    "installed client"
  )
  assert.ok(!existsSync(join(core, "apps/server/dist/config/private.json")))
  assert.ok(!existsSync(join(core, "plugins/dev")))
  assert.ok(!existsSync(join(core, "plugins/calendar/dist/unrelated.js")))
})

const stage = async (t) => {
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
  writeManagedRuntime(put)
  writePlugin(put)
  writePackages(put)

  const link = join(work, "current")
  symlinkSync(root, link, "dir")
  await stageRunner(link, core, media)
  rmSync(root, { recursive: true })
  return {
    core,
    media,
    launch: (args, input = "") =>
      JSON.parse(
        execFileSync(join(core, "bin/codevisor-runner"), args, {
          cwd: work,
          input,
          encoding: "utf8"
        })
      ),
    run: (path) =>
      execFileSync(process.execPath, [join(core, path)], { cwd: work, encoding: "utf8" }).trim()
  }
}

const writeManagedRuntime = (put) => {
  put("packages/agent-runtime/dist/ndjson-worker.js")
  put("packages/files/dist/pdf-preview-worker.js")
  put("packages/automation/dist/browser-pdf-text-worker.js", 'console.log("browser worker")')
  put("packages/worktrees/dist/tree-copy-main.js", 'console.log("copy worker")')
  put("packages/db/dist/database-save-main.js", 'console.log("save worker")')
  put(
    "packages/runner/dist/standalone/standalone-runner.js",
    `
    import { readFileSync } from "node:fs"
    import terminal from "node-pty"
    import asset from "asset"
    export const startStandaloneRunner = () => terminal + readFileSync(new URL(asset, import.meta.url), "utf8")
  `
  )
  put(
    "apps/server/dist/managed-main.js",
    `
    import { readFileSync } from "node:fs"
    import { startStandaloneRunner } from "../../../packages/runner/dist/standalone/standalone-runner.js"
    const args = process.argv.slice(2)
    if (args.includes("--provision") || args.includes("--activate-update")) {
      console.log(JSON.stringify({ args, input: readFileSync(0, "utf8") }))
    } else {
      const { serveManagedMachine } = await import("./managed-server.js")
      console.log(JSON.stringify(await serveManagedMachine(startStandaloneRunner())))
    }
  `
  )
  put(
    "apps/server/dist/managed-server.js",
    `
    import { readFileSync } from "node:fs"
    import preview from "sharp"
    import { skill } from "../../../packages/skills/dist/index.js"
    export const serveManagedMachine = async (terminal) => {
      const { migration } = await import("../../../packages/db/dist/migrations.js")
      const mascot = readFileSync(new URL(import.meta.resolve("@codevisor/bot-mascot/rive/mascot.riv")), "utf8")
      const version = readFileSync(new URL("./VERSION", import.meta.url), "utf8")
      return { terminal, migration, preview, version, mascot, skill }
    }
  `
  )
  put("packages/db/dist/migrations.js", 'export const migration = "initial schema"')
  put(
    "packages/skills/dist/index.js",
    `
    import { readFileSync } from "node:fs"
    export const skill = readFileSync(new URL("../resources/attaching-files/SKILL.md", import.meta.url), "utf8")
  `
  )
  put("packages/skills/resources/attaching-files/SKILL.md", "attach files")
  put("packages/terminal/resources/fixture", "resource")
  put("packages/automation/resources/automation-skills/codevisor/SKILL.md", "Codevisor tools")
  put(
    "packages/bot-mascot/package.json",
    JSON.stringify({ exports: { "./rive/mascot.riv": "./resources/mascot.riv" } })
  )
  put("packages/bot-mascot/resources/mascot.riv", "mascot data")
}

const writePlugin = (put) => {
  put("packages/plugins/resources/skills/create-codevisor-plugin/SKILL.md", "create plugin")
  put("plugins/popular.json", '{"servers":[]}')
  put("config/linear-oauth-client.json", "installed client")
  put("config/private.json", "unrelated")
  for (const bundled of ["calendar", "dev"]) {
    const meta = { bundled, entry: "dist/serve.js", devOnly: bundled === "dev" }
    put(
      "plugins/" + bundled + "/server.json",
      JSON.stringify({ _meta: { "dev.codevisor/plugin": meta } })
    )
  }
  put(
    "plugins/calendar/dist/serve.js",
    'import { name } from "./name.js"; import account from "@1password/sdk"; console.log(name + ": " + account)'
  )
  put("plugins/calendar/dist/name.js", 'export const name = "calendar"')
  put("plugins/calendar/dist/unrelated.js")
  put(
    "node_modules/@1password/sdk/package.json",
    JSON.stringify({ dependencies: { "@1password/sdk-core": "*" } })
  )
  put("node_modules/@1password/sdk/index.js", 'module.exports = require("@1password/sdk-core")')
  put("node_modules/@1password/sdk-core/package.json", "{}")
  put("node_modules/@1password/sdk-core/index.js", 'module.exports = "native account"')
}

const writePackages = (put) => {
  put("node_modules/@jitl/quickjs-ng-wasmfile-release-sync/engine.wasm", "engine")
  put("node_modules/asset/index.js", 'module.exports = "../../../terminal/resources/fixture"')
  put("node_modules/asset/LICENSE", "bundled dependency notice")
  put("node_modules/node-pty/package.json", JSON.stringify({ dependencies: { binding: "*" } }))
  put("node_modules/node-pty/index.js", 'module.exports = require("binding")')
  put("node_modules/node-pty/node_modules/binding/package.json", "{}")
  put("node_modules/node-pty/node_modules/binding/index.js", 'module.exports = "nested "')
  put("node_modules/sharp/index.js", 'module.exports = require("linux-binding")')
  put("node_modules/linux-binding/index.js", 'module.exports = "native preview"')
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
    "@anthropic-ai/claude-agent-sdk",
    "cbor-x",
    "imapflow",
    "jsonc-parser",
    "playwright",
    "ws",
    "ffmpeg-static",
    "pdfjs-dist",
    "@napi-rs/canvas"
  ]) {
    put("node_modules/" + name + "/package.json", "{}")
  }
}

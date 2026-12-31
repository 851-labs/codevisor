import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

import { buildSync } from "esbuild"

import { stageWindowsBlood } from "./stage.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const built = join(repo, "apps/server/dist")
const read = (path) => readFileSync(path, "utf8").trim()

function launcher(stage) {
  const dist = join(stage, "apps/server/dist")
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dist, "package.json"), JSON.stringify({ type: "module" }))
  buildSync({
    entryPoints: [join(built, "windows-launcher.js")],
    outfile: join(dist, "windows-launcher.js"),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    banner: { js: 'import {createRequire as _createRequire} from "node:module"; const require = _createRequire(import.meta.url);' }
  })
  return dist
}

const waitFor = async (probe) => {
  for (let i = 0; i < 200; i++) {
    if (await probe()) return
    await sleep(100)
  }
  assert.fail("Timed out waiting for the Windows release")
}

test(
  "the TypeScript installer hands a numbered Windows build to Blood",
  { skip: process.platform !== "win32" },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "windows handoff-"))
    const stage = join(home, "stage")
    const data = join(home, "data")
    const logs = join(home, "logs")
    const root = join(data, "server-updates", "windows-42")
    const archive = join(home, "server.tar.gz")
    const env = {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      PATHEXT: process.env.PATHEXT,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      TEMP: home,
      TMP: home,
      TMPDIR: home,
      CODEVISOR_LOGS_DIR: logs,
      CODEVISOR_DATA_DIR: data,
      CODEVISOR_NATIVE_MESSAGING_DIRS: join(home, "Hosts"),
      CODEVISOR_CLOUD_URL: "http://127.0.0.1:1",
      CODEVISOR_RELEASE_BASE_URL: "http://127.0.0.1:1",
      CODEVISOR_SENTRY_DSN: "",
      CODEVISOR_POSTHOG_HOST: ""
    }
    const run = (program, args) =>
      execFileSync(program, args, { cwd: home, env, timeout: 60000, encoding: "utf8" })
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }))
    for (const dir of [root, join(stage, "runtime/node"), join(stage, "scripts")])
      mkdirSync(dir, { recursive: true })
    const dist = launcher(stage)
    const old = launcher(join(home, "installed"))
    const metadata = { target: "windows-x64", buildNumber: 41, version: "0.1.0" }
    writeFileSync(join(old, "BUILD.json"), JSON.stringify(metadata))
    writeFileSync(
      join(dist, "BUILD.json"),
      JSON.stringify({ ...metadata, buildNumber: 42, version: "0.2.0" })
    )
    copyFileSync(process.execPath, join(stage, "runtime/node/node.exe"))
    for (const file of ["setup-windows.ps1", "windows-links.mjs"])
      copyFileSync(join(repo, "scripts", file), join(stage, "scripts", file))
    stageWindowsBlood(stage, join(repo, "tmp/blood-server/bin"), true)
    run(process.execPath, [join(stage, "scripts/windows-links.mjs"), "collect"])
    run(join(env.SystemRoot, "System32/tar.exe"), ["-czf", archive, "-C", stage, "."])
    const pid = join(data, "server.pid")
    const selection = join(data, "windows-build")
    const database = join(data, "codevisor-server.sqlite")
    const installer = pathToFileURL(join(built, "windows-update.js")).href
    const start = [
      "import {installWindowsUpdate,startWindowsUpdate} from " + JSON.stringify(installer),
      "import {writeFileSync} from 'node:fs'",
      "const [root,archive,data,pid,db]=process.argv.slice(1)",
      "writeFileSync(pid,String(process.pid))",
      "await installWindowsUpdate(root,archive,42)",
      "await startWindowsUpdate(root,data,['--host','127.0.0.1','--db',db,'--boot-id','handoff'])"
    ].join("\n")
    run(process.execPath, ["--input-type=module", "-e", start, root, archive, data, pid, database])
    const portFile = join(data, "server-port.json")
    await waitFor(
      () =>
        existsSync(portFile) &&
        existsSync(join(logs, "server.log")) &&
        read(join(logs, "server.log")).includes("listening at")
    )
    const { port } = JSON.parse(read(portFile))
    const url = "http://127.0.0.1:" + port
    const health = await (await fetch(url + "/v1/health")).json()
    assert.equal(health.bootId, "handoff")
    try {
      assert.equal(health.version, "0.2.0")
      assert.equal(read(selection), "42")
      assert.equal(Number(read(pid)), health.processId)
      assert.match(
        run(process.execPath, [
          join(old, "windows-launcher.js"),
          "cli",
          "status",
          "--port",
          String(port)
        ]),
        new RegExp(String(port))
      )
    } finally {
      const response = await fetch(url + "/v1/shutdown", {
        method: "POST",
        headers: { connection: "close" }
      })
      assert.equal(response.status, 202)
      await response.text()
      await waitFor(() => {
        try {
          process.kill(health.processId, 0)
          return false
        } catch (error) {
          return error.code === "ESRCH"
        }
      })
    }
    const command = (name) =>
      run(process.execPath, [join(old, "windows-launcher.js"), "cli", name, "--port", String(port)])
    try {
      command("start")
      const started = await (await fetch(url + "/v1/health")).json()
      assert.equal(started.version, "0.2.0")
      assert.equal(Number(read(pid)), started.processId)
      assert.notEqual(started.processId, health.processId)
      command("restart")
      const restarted = await (await fetch(url + "/v1/health")).json()
      assert.equal(restarted.version, "0.2.0")
      assert.notEqual(restarted.processId, started.processId)
      assert.equal(Number(read(pid)), restarted.processId)
      command("stop")
      await waitFor(() => !existsSync(pid))
    } finally {
      await fetch(url + "/v1/shutdown", { method: "POST" }).catch(() => undefined)
    }
  }
)

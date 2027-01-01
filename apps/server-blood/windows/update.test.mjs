import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

import { buildSync } from "esbuild"

import { packageWindows } from "../../../scripts/release/bundle-windows.mjs"
import { serverExternals, workerEntries } from "../../../scripts/release/runtime-bundle.mjs"
import { stageWindowsBlood } from "./stage.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const built = join(repo, "apps/server/dist")
const read = (path) => readFileSync(path, "utf8").trim()

function launcher(stage, packaged = false) {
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
    banner: packaged
      ? {}
      : {
          js: 'import {createRequire as _createRequire} from "node:module"; const require = _createRequire(import.meta.url);'
        }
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
      PATH: join(process.env.SystemRoot, "System32"),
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
    const run = (program, args, input) =>
      execFileSync(program, args, { cwd: home, env, input, timeout: 60000, encoding: "utf8" })
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }))
    for (const dir of [root, join(stage, "runtime/node"), join(stage, "scripts")])
      mkdirSync(dir, { recursive: true })
    const dist = launcher(stage, true)
    const old = launcher(join(home, "installed"))
    const metadata = { target: "windows-x64", buildNumber: 41, version: "0.1.0" }
    writeFileSync(join(old, "BUILD.json"), JSON.stringify(metadata))
    writeFileSync(
      join(dist, "BUILD.json"),
      JSON.stringify({ ...metadata, buildNumber: 42, version: "0.2.0" })
    )
    copyFileSync(process.execPath, join(stage, "runtime/node/node.exe"))
    for (const file of ["setup-windows.ps1", "windows-links.mjs", "windows-sandbox-runtime.mjs"])
      copyFileSync(join(repo, "scripts", file), join(stage, "scripts", file))
    mkdirSync(join(stage, "plugins"))
    for (const name of serverExternals) {
      const folder = join(stage, "node_modules", name)
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, "package.json"), JSON.stringify({ name }))
    }
    for (const file of [
      "apps/server/dist/terminal-proxy.js",
      "apps/server/test/windows/main.mjs",
      "packages/runner/dist/main.js",
      ...workerEntries
    ]) {
      mkdirSync(dirname(join(stage, file)), { recursive: true })
      writeFileSync(join(stage, file), "")
    }
    const bin = join(repo, "tmp/blood-server/bin")
    assert.throws(() => stageWindowsBlood(stage, bin, true), /Missing staged ffmpeg/)
    writeFileSync(join(stage, "node_modules/ffmpeg-static/ffmpeg.exe"), "video stand-in")
    stageWindowsBlood(stage, bin, true)
    await packageWindows(stage, archive)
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
      "await startWindowsUpdate(root,data,['--host','127.0.0.1','--port','0','--db',db,'--boot-id','handoff'])"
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
    const command = (name) =>
      run(process.execPath, [join(old, "windows-launcher.js"), "cli", name, "--port", String(port)])
    const request = async (path, timeout, options = {}) => {
      const started = Date.now()
      try {
        const response = await fetch(url + path, {
          ...options,
          headers: { connection: "close", ...options.headers },
          signal: AbortSignal.timeout(timeout)
        })
        assert.equal(response.status, 200)
        return await response.json()
      } catch (cause) {
        throw new Error(`Windows handoff failed at ${path} after ${Date.now() - started} ms`, {
          cause
        })
      } finally {
        t.diagnostic(`${path} took ${Date.now() - started} ms`)
      }
    }
    const ownedServer = async () => {
      const record = JSON.parse(read(portFile))
      const health = await request("/v1/health", 15000)
      assert.equal(record.port, port)
      assert.equal(health.processId, record.pid)
      assert.equal(health.processId, Number(read(pid)))
      assert.equal(health.bootId, record.bootId)
      return health
    }
    try {
      const health = await ownedServer()
      assert.equal(health.bootId, "handoff")
      assert.equal(health.version, "0.2.0")
      const result = await request("/v1/exec", 60000, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command:
            "Write-Output 'Windows ✓'; Write-Output ('cwd=' + (Get-Location).Path); [Console]::Error.WriteLine('diagnostic'); exit 3",
          cwd: home,
          timeout: 45000
        })
      })
      assert.equal(result.timedOut, false)
      assert.equal(result.exitCode, 3)
      const location = /^cwd=(.+)$/m.exec(result.output)?.[1]
      assert.ok(location, "PowerShell did not print its working directory")
      const expected = statSync(home, { bigint: true })
      const actual = statSync(location, { bigint: true })
      assert.equal(actual.dev, expected.dev)
      assert.equal(actual.ino, expected.ino)
      assert.ok(result.output.includes("Windows ✓"))
      assert.ok(result.output.includes("diagnostic"))
      for (const dir of ["bin", "libexec"]) {
        const runtime = "vcruntime140.dll"
        assert.deepEqual(readFileSync(join(root, dir, runtime)), readFileSync(join(bin, runtime)))
      }
      assert.equal(read(join(root, "bin/ffmpeg.exe")), "video stand-in")
      assert.match(read(join(root, "bin/codevisor-server.exe.frames")), /^\d+ \d+ server\./)
      const pageTool = join(root, "runtime/draw-page")
      for (const file of [
        "draw-page.mjs",
        "node_modules/pdfjs-dist/legacy/build/pdf.mjs",
        "node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node"
      ])
        assert.ok(existsSync(join(pageTool, file)), file)
      const script = {
        method: "run",
        params: { kind: "execute", code: "async () => 6 * 7", budgetMs: 2000 }
      }
      const output = run(
        join(root, "bin/codevisor-server.exe"),
        ["run-code"],
        JSON.stringify(script) + "\n"
      )
      assert.deepEqual(JSON.parse(output), { method: "done", params: { value: 42 } })
      assert.equal(read(selection), "42")
      assert.match(command("status"), new RegExp(String(port)))
      await ownedServer()
      command("stop")
      await waitFor(() => !existsSync(pid))
      const serverLog = () => read(join(logs, "server.log"))
      await waitFor(() => serverLog().includes('"event":"server-exit","build":42,'))
      assert.match(serverLog(), /"event":"server-launch","build":42,/)
      command("start")
      const started = await ownedServer()
      assert.equal(started.version, "0.2.0")
      assert.notEqual(started.processId, health.processId)
      command("restart")
      const restarted = await ownedServer()
      assert.equal(restarted.version, "0.2.0")
      assert.notEqual(restarted.processId, started.processId)
      command("stop")
      await waitFor(() => !existsSync(pid))
    } finally {
      if (existsSync(pid)) {
        await ownedServer()
        command("stop")
      }
    }
  }
)

test(
  "a Windows server which exits during rollback leaves a local exit code",
  { skip: process.platform !== "win32" },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), "rollback log-"))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const dist = launcher(join(home, "installed"))
    const logs = join(home, "logs")
    const build = 41
    writeFileSync(
      join(dist, "BUILD.json"),
      JSON.stringify({ target: "windows-x64", buildNumber: build })
    )
    writeFileSync(join(dist, "main.js"), "process.exitCode = -1073741819")
    const env = {
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      CODEVISOR_DATA_DIR: join(home, "data"),
      CODEVISOR_LOGS_DIR: logs,
      CODEVISOR_SENTRY_DSN: "",
      CODEVISOR_CLOUD_URL: "http://127.0.0.1:1"
    }
    const args = [
      join(dist, "windows-launcher.js"),
      "main",
      "serve",
      "--db",
      join(home, "private.sqlite")
    ]
    const result = spawnSync(process.execPath, args, { cwd: home, env, windowsHide: true })
    assert.equal(result.status >>> 0, 0xc0000005)
    const file = join(logs, "server.log")
    const lines = read(file)
      .split("\n")
      .map((line) => JSON.parse(line))
    assert.deepEqual(lines, [
      { event: "server-launch", build, elapsedMs: lines[0].elapsedMs },
      { event: "server-exit", build, elapsedMs: lines[1].elapsedMs, exitCode: 0xc0000005 }
    ])
    assert.ok(Number.isSafeInteger(lines[1].elapsedMs) && lines[1].elapsedMs >= lines[0].elapsedMs)
    const blocked = spawnSync(process.execPath, args, {
      cwd: home,
      env: { ...env, CODEVISOR_LOGS_DIR: file },
      windowsHide: true
    })
    assert.equal(blocked.status, result.status)
  }
)

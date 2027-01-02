import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { stagePageTool } from "../../../../apps/server-blood/release/pages.mjs"
import { stagePlugins } from "../../../../apps/server-blood/release/plugins.mjs"
import { writeNotices } from "../../../../apps/server-blood/release/notices.mjs"
import { installWindowsFfmpeg } from "../../../../scripts/release/windows-natives.mjs"
import { ensureBlood } from "../../../devtools/src/blood-artifact.ts"

const repo = resolve(import.meta.dirname, "../../../..")
const server = join(repo, "apps/server-blood")
const built = join(repo, "tmp/blood-server/bin")
const NODE = "runtime/node/node.exe"
const PROGRAMS = [
  ["vcruntime140.dll", "bin"],
  ["vcruntime140.dll", "libexec"],
  ["codevisor-server.exe", "bin"],
  ["codevisor-server.exe.frames", "bin"],
  ["codevisor-sandbox.exe", "bin"],
  ["codevisor-processes.exe", "bin"],
  ["codevisor-desktop.exe", "bin"],
  ["codevisor-browser-host.exe", "bin"],
  ["codevisor-runner.exe", "libexec"]
]
const PATIENCE_MS = 60_000

const [folder] = process.argv.slice(2)
if (folder === undefined) throw new Error("usage: node app.mjs <new folder for package.ps1 -App>")
if (process.platform !== "win32") throw new Error("The Windows app is put together on Windows")
await gather(resolve(folder))

async function gather(root) {
  rmSync(root, { recursive: true, force: true })
  for (const name of ["bin", "libexec", "runtime/node"])
    mkdirSync(join(root, name), { recursive: true })
  run(join(server, "dev.mjs"), "programs", "--release", "codevisor-server", "codevisor-runner")
  for (const [name, place] of PROGRAMS) copyFileSync(join(built, name), join(root, place, name))
  run(
    join(repo, "scripts/release/blood-app/build-updater.mjs"),
    join(root, "libexec/codevisor-update.exe")
  )
  copyFileSync(process.execPath, join(root, NODE))
  addVideoTool(root)
  cpSync(join(repo, "packages/terminal/resources"), join(root, "terminal"), { recursive: true })
  const inputs = await stagePlugins(repo, root)
  inputs.push(...stagePageTool(repo, server, root))
  run(join(repo, "scripts/release/installed-oauth-clients.mjs"), root)
  const { tool } = await ensureBlood("server")
  await writeNotices({ repo, server, root, inputs, toolchain: dirname(tool) })
  await checkServer(root)
  for (const name of pluginsIn(root)) await checkPlugin(root, name)
  console.log("The server side of the Windows app works")
}

function addVideoTool(root) {
  const load = createRequire(join(repo, "packages/files/package.json"))
  const manifest = load.resolve("ffmpeg-static/package.json")
  installWindowsFfmpeg(manifest)
  for (const end of ["", ".LICENSE", ".README"])
    copyFileSync(join(dirname(manifest), `ffmpeg.exe${end}`), join(root, `bin/ffmpeg.exe${end}`))
}

async function checkServer(root) {
  const home = mkdtempSync(join(tmpdir(), "codevisor app-"))
  const port = await freePort()
  const words = ["serve", "--host", "127.0.0.1", "--port", String(port)]
  const database = ["--db", join(home, "codevisor-server.sqlite")]
  const program = spawn(join(root, "bin/codevisor-server.exe"), [...words, ...database], {
    env: { ...process.env, CODEVISOR_DEV_INSTANCE_ID: "package", USERPROFILE: home },
    stdio: "inherit"
  })
  const ended = once(program, "exit")
  try {
    assert.equal((await healthAt(port, program)).processId, program.pid)
  } finally {
    program.kill()
    await ended
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  }
}

async function healthAt(port, program) {
  const until = Date.now() + PATIENCE_MS
  while (Date.now() < until && program.exitCode === null) {
    const health = await fetch(`http://127.0.0.1:${port}/v1/health`)
      .then((answer) => answer.json())
      .catch(() => undefined)
    if (health?.database === "ready") return health
    await sleep(100)
  }
  throw new Error("The server of the Windows app didn't start")
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1")
  await once(listener, "listening")
  const { port } = listener.address()
  listener.close()
  return port
}

function pluginsIn(root) {
  return readdirSync(join(root, "plugins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
}

async function checkPlugin(root, name) {
  const plugin = spawn(join(root, NODE), [join(root, "plugins", name, "dist/main.js")], {
    env: { ...process.env, CODEVISOR_DEV_INSTANCE_ID: "package" },
    stdio: ["pipe", "pipe", "inherit"]
  })
  const params = {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "package", version: "1" }
  }
  plugin.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params })}\n`
  )
  const answer = await Promise.race([
    once(plugin.stdout, "data").then(([bytes]) => bytes.toString()),
    once(plugin, "exit").then(([code]) => `ended with ${code}`),
    sleep(PATIENCE_MS, "said nothing", { ref: false })
  ])
  plugin.kill()
  assert.match(answer, /"serverInfo"/, `The ${name} plugin ${answer}`)
}

function run(...words) {
  execFileSync(process.execPath, words, { cwd: repo, stdio: "inherit" })
}

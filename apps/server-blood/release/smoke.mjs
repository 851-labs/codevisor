import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const PATIENCE_MS = 30_000
const LOOK_MS = 50
const STOPPED = 143

export async function smokeTest(root, version) {
  const home = mkdtempSync(join(tmpdir(), "codevisor-smoke-"))
  try {
    checkCommands(root, home, version)
    await checkServer(root, home, version)
    await Promise.all(pluginsIn(root).map((name) => checkPlugin(root, home, name)))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
  console.log(`The packaged server works: ${version}`)
}

function checkCommands(root, home, version) {
  const said = ask(root, home, "codevisor", ["--version"])
  assert.equal(said.status, 0, said.stderr)
  assert.ok(said.stdout.includes(version), said.stdout)

  const attached = ask(root, home, "codevisor-terminal-proxy", [])
  assert.equal(attached.status, 1)
  assert.match(attached.stderr, /Missing --server/)
}

async function checkServer(root, home, version) {
  const data = join(home, "data")
  mkdirSync(data)
  const database = join(data, "codevisor-server.sqlite")
  const port = await freePort()
  const words = ["serve", "--host", "127.0.0.1", "--port", String(port), "--db", database]
  const server = start(root, home, [join(root, "main.js"), ...words])
  const ended = once(server, "exit")
  try {
    const health = await healthAt(port, server)
    assert.equal(health.version, version)
    assert.equal(health.processId, server.pid)
  } finally {
    server.kill("SIGTERM")
  }
  const [code] = await ended
  assert.equal(code, STOPPED, "The server did not stop cleanly")
}

async function healthAt(port, server) {
  const until = Date.now() + PATIENCE_MS
  while (Date.now() < until && server.exitCode === null) {
    const health = await askHealth(port).catch(() => undefined)
    if (health?.database === "ready") return health
    await sleep(LOOK_MS)
  }
  throw new Error("The packaged server didn't start")
}

async function askHealth(port) {
  const answer = await fetch(`http://127.0.0.1:${port}/v1/health`)
  return answer.json()
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1")
  await once(listener, "listening")
  const { port } = listener.address()
  listener.close()
  return port
}

async function checkPlugin(root, home, name) {
  const plugin = start(root, home, [join(root, "plugins", name, "dist/main.js")])
  const greeting = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "smoke", version: "1" }
    }
  }
  plugin.stdin.write(`${JSON.stringify(greeting)}\n`)
  const answer = await Promise.race([
    once(plugin.stdout, "data").then(([bytes]) => bytes.toString()),
    once(plugin, "exit").then(([code]) => `ended with ${code}`),
    sleep(PATIENCE_MS, "said nothing", { ref: false })
  ])
  plugin.kill()
  assert.match(answer, /"serverInfo"/, `The ${name} plugin ${answer}`)
}

function pluginsIn(root) {
  return readdirSync(join(root, "plugins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
}

function ask(root, home, program, words) {
  const settings = { cwd: "/", env: quiet(home), encoding: "utf8", timeout: PATIENCE_MS }
  return spawnSync(join(root, "bin", program), words, settings)
}

function start(root, home, words) {
  return spawn(join(root, "bin/node"), words, {
    cwd: "/",
    env: quiet(home),
    stdio: ["pipe", "pipe", "inherit"]
  })
}

function quiet(home) {
  return {
    HOME: home,
    PATH: "/usr/bin:/bin",
    SHELL: "/bin/sh",
    CODEVISOR_SENTRY_DSN: "",
    CODEVISOR_POSTHOG_HOST: ""
  }
}

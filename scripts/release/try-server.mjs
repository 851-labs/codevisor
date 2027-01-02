import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const ARCHITECTURES = { "darwin-x64": "x86_64", "darwin-arm64": "arm64" }
const PATIENCE_MS = 90_000
const MOST_OUTPUT = 256 * 1024 * 1024

export function foreignPrograms(listing, architecture) {
  return listing
    .split("\n")
    .filter((line) => line.includes("Mach-O") && !line.includes(" (for architecture"))
    .filter((line) => !new RegExp(`\\b${architecture}\\b`).test(line.slice(line.indexOf(": "))))
    .map((line) => line.slice(0, line.indexOf(": ")))
}

function checkPrograms(root, target) {
  const words = ["-c", 'find "$1" -type f -print0 | xargs -0 file --no-pad', "sh", root]
  const listing = execFileSync("sh", words, { encoding: "utf8", maxBuffer: MOST_OUTPUT })
  const foreign = foreignPrograms(listing, ARCHITECTURES[target])
  const names = foreign.map((path) => relative(root, path))
  assert.deepEqual(names, [], `These programs aren't for ${target}`)
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1")
  await once(listener, "listening")
  const { port } = listener.address()
  listener.close()
  return port
}

async function healthOf(port, server) {
  const until = Date.now() + PATIENCE_MS
  while (Date.now() < until && server.exitCode === null) {
    try {
      const health = await (await fetch(`http://127.0.0.1:${port}/v1/health`)).json()
      if (health.database === "ready") return health
    } catch {}
    await sleep(200)
  }
  throw new Error("The packaged server didn't start")
}

async function start(root, home) {
  const port = await freePort()
  mkdirSync(join(home, "data"))
  const database = join(home, "data/codevisor-server.sqlite")
  const words = ["serve", "--host", "127.0.0.1", "--port", String(port), "--db", database]
  const environment = { HOME: home, PATH: "/usr/bin:/bin", CODEVISOR_SENTRY_DSN: "" }
  const server = spawn(join(root, "bin/codevisor-server"), words, {
    cwd: "/",
    env: { ...environment, CODEVISOR_DEV_INSTANCE_ID: "try-server", CODEVISOR_POSTHOG_HOST: "" },
    stdio: ["ignore", "ignore", "inherit"]
  })
  const ended = once(server, "exit")
  try {
    return await healthOf(port, server)
  } finally {
    server.kill("SIGTERM")
    await ended
  }
}

async function main(archive, target) {
  assert.ok(ARCHITECTURES[target], "usage: try-server.mjs <archive> <darwin-x64 | darwin-arm64>")
  const folder = mkdtempSync(join(tmpdir(), "codevisor-try-server-"))
  const [root, home] = ["server", "home"].map((name) => join(folder, name))
  for (const path of [root, home]) mkdirSync(path)
  try {
    execFileSync("tar", ["-xzf", resolve(archive), "-C", root])
    checkPrograms(root, target)
    const architecture = execFileSync(join(root, "bin/node"), ["-p", "process.arch"]).toString()
    assert.equal(`darwin-${architecture.trim()}`, target)
    const health = await start(root, home)
    assert.equal(health.version, readFileSync(join(root, "VERSION"), "utf8").trim())
    console.log(`The ${target} server ${health.version} starts, and every program in it fits`)
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(...process.argv.slice(2))

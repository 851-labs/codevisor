import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

import { UNIT, closeApp, codevisor, connected, data, hasSystemd, health, healthyServer, home, installedFolder, openApp, processesOf, programOf, start, systemctl, username } from "./try-person.mjs"

const step = process.argv[2]
const note = join(home, "trial.json")

const steps = { first, again, terminal, own, unit, removed, forgotten, kept }
await steps[step]()
console.log(`try-server: ${username}: ${step} works`)

async function first() {
  assert.equal(await health(), undefined, "a server answers before anything was started")
  const app = openApp()
  const pid = await healthyServer()
  await connected(app)
  assert.ok(programOf(pid).startsWith(`${installedFolder()}/`), `the server is ${programOf(pid)}`)
  if (hasSystemd) assert.equal(systemctl("is-enabled", UNIT), "enabled")
  await closeApp(app)
  await wait(2000)
  assert.equal((await health())?.processId, pid, "the server ended with the window")
  writeFileSync(note, JSON.stringify({ pid }))
}

async function again() {
  const { pid } = JSON.parse(readFileSync(note, "utf8"))
  const app = openApp()
  await connected(app)
  await wait(3000)
  assert.equal((await health())?.processId, pid, "a second start of the app replaced its server")
  await closeApp(app)
}

async function terminal() {
  assert.equal(JSON.parse(codevisor("status", "--json")).running, true)
  codevisor("stop")
  assert.equal(await health(), undefined, "the server answers after codevisor stop")
  codevisor("start")
  const pid = await healthyServer()
  assert.ok(programOf(pid).startsWith(`${installedFolder()}/`), `the server is ${programOf(pid)}`)
  const app = openApp()
  await connected(app)
  await wait(3000)
  assert.equal((await health())?.processId, pid, "the app replaced the server that the command started")
  await closeApp(app)
  writeFileSync(note, JSON.stringify({ pid }))
}

async function own() {
  const program = join(home, ".codevisor/server/bin/codevisor-server")
  const words = ["serve", "--host", "127.0.0.1", "--auth", "token", "--db", join(data, "codevisor-server.sqlite")]
  const server = start(program, words)
  const pid = await healthyServer()
  assert.equal(pid, server.pid)
  const app = openApp()
  await connected(app)
  await wait(3000)
  assert.equal((await health())?.processId, pid, "the app replaced the person's own server")
  assert.deepEqual(processesOf("codevisor-server"), [pid], "the app started a second server")
  if (hasSystemd) assert.notEqual(systemctl("is-enabled", UNIT), "enabled")
  await closeApp(app)
  server.unref()
  writeFileSync(note, JSON.stringify({ pid }))
}

async function unit() {
  const folder = join(home, ".config/systemd/user")
  const command = `${join(home, ".codevisor/server/bin/codevisor-server")} serve --host 127.0.0.1 --auth token --db ${join(data, "codevisor-server.sqlite")}`
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, UNIT), `[Service]\nExecStart=${command}\n[Install]\nWantedBy=default.target\n`)
  const app = openApp()
  const pid = await healthyServer()
  await connected(app)
  assert.ok(programOf(pid).startsWith(home), `the server is ${programOf(pid)}`)
  await closeApp(app)
  writeFileSync(note, JSON.stringify({ pid }))
}

async function removed() {
  const { pid } = JSON.parse(readFileSync(note, "utf8"))
  assert.ok(!existsSync(`/proc/${pid}`), "the server runs on without its package")
  assert.deepEqual(processesOf("codevisor-server"), [])
  assert.ok(existsSync(join(data, "codevisor-server.sqlite")), "the person's data is gone")
  const leftBehind = filesIn("/usr/lib/codevisor").join(", ")
  assert.ok(!existsSync("/usr/lib/codevisor"), `left behind: ${leftBehind}`)
  if (hasSystemd) assert.notEqual(systemctl("is-enabled", UNIT), "enabled")
}

async function forgotten() {
  const folder = join(home, ".codevisor")
  for (const program of ["versions", "fetch", "linux-build"]) assert.ok(!existsSync(join(folder, program)), `${program} stays without the package`)
  assert.ok(existsSync(join(data, "codevisor-server.sqlite")), "the person's data is gone")
}

function filesIn(folder) {
  if (!existsSync(folder)) return []
  return readdirSync(folder)
}

async function kept() {
  const { pid } = JSON.parse(readFileSync(note, "utf8"))
  assert.equal((await health())?.processId, pid, "the person's own server went with the package")
  process.kill(pid, "SIGTERM")
}

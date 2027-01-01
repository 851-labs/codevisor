import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { openFeed } from "./try-feed.mjs"
import { PACKAGED, UNIT, buildIn, connected, data, hasSystemd, healthyServer, home, openApp, processesOf, programOf, startOf, systemctl, until, username } from "./try-person.mjs"

const own = join(home, ".codevisor")
const installed = buildIn(PACKAGED)
const feed = await openFeed()
if (hasSystemd) systemctl("set-environment", ...Object.entries(feed.settings).map(([name, value]) => `${name}=${value}`))
const steps = { update, "keep-own": keepOwn }
await steps[process.argv[2]]()
feed.close()

async function update() {
  const first = openApp(feed.settings)
  await healthyServer()
  await connected(first)
  feed.publish(installed + 1, "works")
  await ask(first.pid)
  await becomes((state) => state === "healthy")
  await runs(installed + 1)
  assert.equal(plan().runs.desktop.server_unit, hasSystemd ? UNIT : null)

  feed.publish(installed + 2, "crashes")
  await ask(appNow())
  await becomes((state) => state.restored?.why === "crashed")
  await runs(installed + 1)
  assert.ok(!existsSync(folderOf(installed + 2)), "the version that crashed is still there")
  process.kill(appNow(), "SIGTERM")
  console.log(`try-update: ${username}: ${installed} → ${installed + 1}, and back from ${installed + 2}`)
}

async function keepOwn() {
  const server = startOf().pid
  const first = openApp(feed.settings)
  await connected(first)
  feed.publish(installed + 1, "works")
  await ask(first.pid)
  await becomes((state) => state === "healthy")
  assert.equal(programOf(appNow()), join(folderOf(installed + 1), "bin/codevisor-app"))
  await connected({ pid: appNow(), exitCode: null })
  assert.equal(startOf().pid, server, "the person's own server was replaced")
  assert.ok(programOf(server).startsWith(join(own, "server/")), `the person's own server is ${programOf(server)}`)
  assert.deepEqual(plan().databases.map(({ path }) => path), [join(data, "client/client.sqlite")])
  assert.equal(plan().runs.desktop.server_unit, null)
  process.kill(appNow(), "SIGTERM")
  console.log(`try-update: ${username}: ${installed} → ${installed + 1}, with the same server`)
}

async function ask(app) {
  const before = record()?.begun_ms
  const request = join(data, "app-update-request.json")
  writeFileSync(request, JSON.stringify({ version: "9.9", requestedAt: new Date().toISOString(), pid: process.pid }))
  await until("the app takes the request", () => !existsSync(request))
  await until("the change begins", () => {
    const said = status()
    assert.notEqual(said?.state, "failed", said?.message)
    return record() !== undefined && record().begun_ms !== before
  })
  await until("the old app ends", () => programOf(app) === "")
}

async function runs(build) {
  await until(`the server of ${build} works`, () => startOf().state === "ready" && programOf(startOf().pid).startsWith(`${folderOf(build)}/`))
  assert.equal(startOf().build, build)
  await until(`the app of ${build} runs`, () => appNow() !== undefined)
  assert.equal(programOf(appNow()), join(folderOf(build), "bin/codevisor-app"))
  await connected({ pid: appNow(), exitCode: null })
}

async function becomes(isIt) {
  await until("the update is over", () => isIt(record().state)).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(record())}`)
  })
}

function record() {
  return read(join(own, "update/update.json"))
}

function plan() {
  return read(join(own, "update/plan.json"))
}

function status() {
  return read(join(data, "app-update-status.json"))
}

function read(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined
}

function folderOf(build) {
  return build === installed ? PACKAGED : join(own, `versions/linux-${build}`)
}

function appNow() {
  return processesOf("codevisor-app")[0]
}

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { openFeed } from "./try-feed.mjs"
import { PACKAGED, UNIT, ask, buildIn, connected, data, environment, hasSystemd, health, healthyServer, home, installedFolder, openApp, processesOf, programOf, startOf, until, username } from "./try-person.mjs"

const own = join(home, ".codevisor")
const ownServer = join(own, "server")
const note = join(home, "trial.json")
const installed = buildIn(PACKAGED)
const feed = await openFeed()
const steps = { update, "keep-own": keepOwn, "own-server": updateOwnServer }
await steps[process.argv[2]]()
feed.close()

async function update() {
  const first = openApp()
  await healthyServer()
  await connected(first)
  feed.publish("app", installed + 1, "works")
  await updateFromElsewhere(installed + 1, first.pid)
  await becomes((state) => state === "healthy")
  await runs(installed + 1)
  assert.equal(plan().runs.desktop.server_unit, hasSystemd ? UNIT : null)

  await ask("/v1/projects", { folderPath: home, name: "since the update" })
  await goBack()
  await runs(installed)
  assert.ok(JSON.stringify(await ask("/v1/projects")).includes("since the update"), "what was made since the update is gone")
  assert.equal((await offer()).updateAvailable, false, "the version that the person left is offered again")

  feed.publish("app", installed + 2, "works")
  await updateFromElsewhere(installed + 2, appNow())
  await becomes((state) => state === "healthy")
  await runs(installed + 2)

  feed.publish("app", installed + 3, "crashes")
  await updateFromElsewhere(installed + 3, appNow())
  await becomes((state) => state.restored?.why === "crashed")
  await runs(installed + 2)
  assert.ok(!existsSync(folderOf(installed + 3)), "the version that crashed is still there")
  assert.equal((await offer()).updateAvailable, false, "the version that crashed is offered again")
  process.kill(appNow(), "SIGTERM")
  console.log(`try-update: ${username}: ${installed} → ${installed + 1}, back because the person wants it, → ${installed + 2}, and back from ${installed + 3}`)
}

async function goBack() {
  const app = appNow()
  const updater = join(folderOf(installed + 1), "libexec/codevisor-update")
  execFileSync(updater, ["go-back", join(own, "update/update.json")], { env: environment() })
  await until("the newer app ends", () => programOf(app) === "")
  await becomes((state) => state.restored?.why === "asked")
}

async function keepOwn() {
  const server = startOf().pid
  const first = openApp()
  await connected(first)
  feed.publish("app", installed + 1, "works")
  const request = join(data, "app-update-request.json")
  writeFileSync(request, JSON.stringify({ version: "9.9", requestedAt: new Date().toISOString(), pid: process.pid }))
  await until("the app takes the request", () => !existsSync(request))
  await ended(first.pid)
  await becomes((state) => state === "healthy")
  assert.equal(programOf(appNow()), join(folderOf(installed + 1), "bin/codevisor-app"))
  await connected({ pid: appNow(), exitCode: null })
  assert.equal(startOf().pid, server, "the person's own server was replaced")
  assert.ok(programOf(server).startsWith(`${ownServer}/`), `the person's own server is ${programOf(server)}`)
  assert.deepEqual(plan().databases.map(({ path }) => path), [join(data, "client/client.sqlite")])
  assert.equal(plan().runs.desktop.server_unit, null)
  process.kill(appNow(), "SIGTERM")
  console.log(`try-update: ${username}: ${installed} → ${installed + 1}, with the same server`)
}

async function updateOwnServer() {
  const change = join(data, "update")
  feed.publish("server", installed + 1, "works")
  await takes(installed + 1)
  await becomes((state) => state === "healthy", change)
  await serves(installed + 1)
  assert.equal(buildIn(`${ownServer}.previous`), installed)

  feed.publish("server", installed + 2, "crashes")
  await takes(installed + 2)
  await becomes((state) => state.restored?.why === "crashed", change)
  await serves(installed + 1)
  const { updateAvailable, lastApply } = await offer()
  assert.equal(updateAvailable, false, "the version that crashed is offered again")
  assert.match(lastApply.message, /did not work on this machine/)
  writeFileSync(note, JSON.stringify({ pid: startOf().pid }))
  console.log(`try-update: ${username}: own server ${installed} → ${installed + 1}, and back from ${installed + 2}`)
}

async function takes(build) {
  const old = startOf().pid
  const { latestBuildNumber, updateAvailable } = await offer()
  assert.deepEqual([latestBuildNumber, updateAvailable], [build, true])
  await ask("/v1/update/apply?channel=stable", {})
  await until("the old server ends", () => programOf(old) === "")
}

async function serves(build) {
  await until(`the own server of ${build} works`, async () => (await health()) !== undefined && startOf().build === build)
  assert.equal(programOf(startOf().pid), join(ownServer, "bin/codevisor-server"))
}

function offer() {
  return ask("/v1/update?refresh=1&channel=stable")
}

async function updateFromElsewhere(build, app) {
  const { latestBuildNumber, updateAvailable } = await offer()
  assert.deepEqual([latestBuildNumber, updateAvailable], [build, true], "the server doesn't offer the app's version")
  await ask("/v1/update/apply?channel=stable", {})
  await ended(app)
}

async function ended(app) {
  await until("the old app ends", () => {
    const said = read(join(data, "app-update-status.json"))
    assert.notEqual(said?.state, "failed", said?.message)
    return programOf(app) === ""
  })
}

async function runs(build) {
  await until(`the server of ${build} works`, () => startOf().state === "ready" && programOf(startOf().pid).startsWith(`${folderOf(build)}/`))
  assert.equal(startOf().build, build)
  await until(`the app of ${build} runs`, () => appNow() !== undefined)
  assert.equal(programOf(appNow()), join(folderOf(build), "bin/codevisor-app"))
  await connected({ pid: appNow(), exitCode: null })
}

async function becomes(isIt, folder = join(own, "update")) {
  const record = () => read(join(folder, "update.json"))
  await until("the update is over", () => record() !== undefined && isIt(record().state)).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(record())}`)
  })
}

function plan() {
  return read(join(own, "update/plan.json"))
}

function read(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined
}

function folderOf(build) {
  return build === installed ? installedFolder() : join(own, `versions/linux-${build}`)
}

function appNow() {
  return processesOf("codevisor-app")[0]
}

import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { openFeed } from "./try-feed.mjs"
import { app, appNow, ask, call, data, folderOf, installed, key, open, out, own, powershell, running, runs, shortcut, starter, startOf, until } from "./try-person.mjs"

const FINE = 0
const BAD_WORDS = 2
const STILL_OPEN = 4
const setup = join(out, "CodevisorSetup.exe")
const feed = await openFeed()
try {
  install()
  await openOnce()
  await update()
  await installAgain()
  await remove()
} finally {
  endApp()
  if (existsSync(starter)) call(starter, "--end")
  feed.close()
}

function install() {
  assert.equal(call(setup, "/S", "/STARTATLOGIN"), FINE)
  const { version, buildNumber, updateKey } = JSON.parse(readFileSync(join(folderOf(installed), "BUILD.json"), "utf8"))
  assert.equal(buildNumber, installed)
  assert.ok(updateKey, "the app can't update itself without the key")
  const windows = `${key}\\Microsoft\\Windows\\CurrentVersion`
  assert.equal(powershell(`(Get-ItemProperty '${windows}\\Uninstall\\Codevisor.Desktop').DisplayVersion`), version)
  assert.equal(powershell(`(Get-ItemProperty '${windows}\\Run').Codevisor`), `"${starter}"`)
  assert.equal(powershell(`(Get-Item '${key}\\Classes\\codevisor\\shell\\open\\command').GetValue('')`), `"${starter}" --url "%1"`)
  for (const program of [starter, setup]) assert.match(powershell(`(Get-Item '${program}').VersionInfo.FileDescription`), /^Codevisor/)
  const look = `$f=(New-Object -ComObject Shell.Application).Namespace('${out}').ParseName('Codevisor.lnk')`
  assert.equal(powershell(`${look};$f.ExtendedProperty('System.AppUserModel.ID')`), "dev.codevisor.Codevisor")
  console.log(`installed ${installed}, with its shortcut, its links and the start at login`)
}

async function openOnce() {
  open(shortcut)
  await runs(installed)
  const [{ pid }] = appNow()
  const server = startOf().pid
  for (const link of ["https://example.com", "codevisor://workspace/one two"]) assert.equal(call(starter, "--url", link), BAD_WORDS)
  for (const words of [[], ["--url", "codevisor://workspace/one_2"], ["--url", "codevisor://cloud-auth/?attempt=none&ott=a%2Bb"]]) assert.equal(call(starter, ...words), FINE)
  await until("the second copies end", () => appNow().length === 1)
  assert.equal(appNow()[0].pid, pid)
  assert.equal(startOf().pid, server)
  console.log("open once, with a server of its own, also after a second start and a link")
}

async function update() {
  feed.publish(installed + 1, "works")
  await takes(installed + 1)
  await becomes((state) => state === "healthy")
  await runs(installed + 1)
  feed.publish(installed + 2, "crashes")
  await takes(installed + 2)
  await becomes((state) => state.restored?.why === "crashed")
  await runs(installed + 1)
  assert.ok(!existsSync(folderOf(installed + 2)), "the version that crashed is still there")
  assert.equal((await ask("/v1/update?refresh=1&channel=stable")).updateAvailable, false, "the version that crashed is offered again")
  console.log(`updated ${installed} → ${installed + 1}, and came back from ${installed + 2}`)
}

async function takes(build) {
  const [{ pid }] = appNow()
  const { latestBuildNumber, updateAvailable } = await ask("/v1/update?refresh=1&channel=stable")
  assert.deepEqual([latestBuildNumber, updateAvailable], [build, true], "the server doesn't offer the app's version")
  await ask("/v1/update/apply?channel=stable", {})
  await until("the old app ends", () => {
    const said = read(join(data, "app-update-status.json"))
    assert.notEqual(said?.state, "failed", said?.message)
    return !appNow().some((one) => one.pid === pid)
  })
}

function record() {
  return read(join(own, "update/update.json"))
}

async function becomes(isIt) {
  await until("the update is over", () => record() !== undefined && isIt(record().state)).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(record())}`)
  })
}

async function installAgain() {
  await until("the guard leaves the old version alone", () => !isGuarded())
  assert.equal(call(starter, "--end"), STILL_OPEN)
  endApp()
  assert.equal(call(setup, "/S"), FINE)
  assert.equal(readFileSync(join(app, "windows-build"), "utf8"), String(installed))
  open(starter)
  await runs(installed)
  console.log("installed once more over the newer one")
}

async function remove() {
  const uninstall = join(app, "Uninstall.exe")
  assert.notEqual(call(uninstall, "/S", `_?=${app}`), FINE)
  assert.equal(appNow().length, 1, "the uninstaller ended an open app")
  endApp()
  assert.equal(call(uninstall, "/S", `_?=${app}`), FINE)
  assert.deepEqual(running(), [])
  assert.deepEqual(existsSync(app) ? readdirSync(app) : [], ["Uninstall.exe"])
  assert.ok(!existsSync(shortcut))
  assert.equal(powershell(`Test-Path '${key}'`), "False")
  assert.ok(existsSync(join(data, "codevisor-server.sqlite")), "the person's data is gone")
  console.log("removed, and the person's data is still there")
}

function isGuarded() {
  return powershell("(Get-Process codevisor-update -ErrorAction SilentlyContinue).Path").includes(join(own, "update"))
}

function endApp() {
  for (const { pid } of appNow()) process.kill(pid)
}

function read(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

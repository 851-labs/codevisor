import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { once } from "node:events"
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describePackage, signedFeed } from "../../../../scripts/release/blood-app/update-feed.mjs"
import { PACKAGED, UNIT, closeApp, connected, data, environment, hasSystemd, home, healthyServer, openApp, processesOf, programOf, startOf, until, username } from "./try-person.mjs"

const SYSTEM = `linux-${process.arch}-app`
const own = join(home, ".codevisor")
const update = join(own, "update")
const record = join(update, "update.json")
const waiting = join(own, "fetch")
const network = mkdtempSync(join(tmpdir(), "codevisor-feed-"))
const { privateKey, publicKey } = signingKeys()
const installed = buildIn(PACKAGED)
const server = await serve()

const first = openApp()
await healthyServer()
await connected(first)

publish(installed + 1, "works")
await install(await fetched(installed + 1), installed, first.pid, () => closeApp(first))
await becomes((state) => state === "healthy")
await runs(installed + 1)

publish(installed + 2, "crashes")
const second = report().process
await install(await fetched(installed + 2), installed + 1, second, () => process.kill(second, "SIGTERM"))
await becomes((state) => state.restored?.why === "crashed")
await runs(installed + 1)
assert.equal((await fetch()).state, "up_to_date", "a version that gave its place back is offered again")
assert.ok(!existsSync(folderOf(installed + 2)), "the version that crashed is still there")

process.kill(appNow(), "SIGTERM")
server.close()
rmSync(network, { recursive: true })
console.log(`try-update: ${username}: ${installed} → ${installed + 1}, and back from ${installed + 2}`)

async function runs(build) {
  await until(`the server of ${build} works`, () => startOf().state === "ready" && programOf(startOf().pid).startsWith(`${folderOf(build)}/`))
  assert.equal(startOf().build, build)
  await until(`the app of ${build} runs`, () => appNow() !== undefined)
  assert.equal(programOf(appNow()), join(folderOf(build), "bin/codevisor-app"))
  await connected({ pid: appNow(), exitCode: null })
}

async function install({ staged, offer }, from, process_, quit) {
  const plan = {
    old_build: from,
    new_build: offer.build,
    place: { pointer: { path: join(own, "linux-build"), versions: join(own, "versions"), installed: PACKAGED } },
    staged,
    kept: folderOf(from),
    databases: [
      { path: join(data, "codevisor-server.sqlite"), copy: join(update, "codevisor-server.sqlite"), existed: false },
      { path: join(data, "client/client.sqlite"), copy: join(update, "client.sqlite"), existed: false }
    ],
    report: join(update, "first-launch.json"),
    runs: { desktop: { path: "bin/codevisor-app", args: [], server_unit: hasSystemd ? UNIT : null } },
    old_process: process_,
    state: "waiting_for_exit",
    begun_ms: 0,
    since_ms: 0
  }
  const path = join(update, "plan.json")
  writeFileSync(path, JSON.stringify(plan))
  const { status, said } = await updater("prepare", path, record)
  assert.equal(status, 0, said)
  await quit()
}

async function fetched(build) {
  const answer = await fetch()
  assert.equal(answer.state, "ready", JSON.stringify(answer))
  assert.equal(buildIn(answer.staged), build)
  return answer
}

async function fetch() {
  const path = join(waiting, "source.json")
  const build = existsSync(join(own, "linux-build")) ? Number(readFileSync(join(own, "linux-build"), "utf8")) : installed
  const source = { feeds: [address("feed.json")], key: publicKey, system: SYSTEM, build, folder: waiting, record }
  for (const folder of [update, waiting, join(own, "versions")]) mkdirSync(folder, { recursive: true })
  writeFileSync(path, JSON.stringify(source))
  await updater("fetch", path)
  return JSON.parse(readFileSync(join(waiting, "fetch.json"), "utf8"))
}

async function updater(...words) {
  const env = { ...environment(), CURL_CA_BUNDLE: join(network, "certificate.pem") }
  const child = spawn(join(PACKAGED, "libexec/codevisor-update"), words, { env, stdio: ["ignore", "ignore", "pipe"] })
  let said = ""
  child.stderr.on("data", (part) => (said += part))
  const [status] = await once(child, "close")
  return { status, said }
}

function publish(build, behavior) {
  const name = `codevisor-${build}`
  const archive = join(network, `${name}.tar`)
  const changed = { "BUILD.json": JSON.stringify({ version: `9.9.${build}`, buildNumber: build }) }
  if (behavior === "crashes") changed["bin/codevisor-app"] = "#!/bin/sh\nexit 1\n"
  const leftOut = Object.keys(changed).map((file) => `--exclude=app/${file}`)
  execFileSync("tar", ["-cf", archive, `--transform=s,^app,${name},`, ...leftOut, "-C", join(PACKAGED, ".."), "app"])
  for (const [file, text] of Object.entries(changed)) {
    mkdirSync(join(network, name, "bin"), { recursive: true })
    writeFileSync(join(network, name, file), text, { mode: 0o755 })
    execFileSync("tar", ["-rf", archive, "-C", network, `${name}/${file}`])
  }
  const packed = describePackage(`${SYSTEM}=${archive}=${address(`${name}.tar`)}`)
  writeFileSync(join(network, "feed.json"), signedFeed({ version: `9.9.${build}`, build, packages: [packed] }, privateKey, publicKey))
}

async function serve() {
  const [key, cert] = ["key.pem", "certificate.pem"].map((name) => join(network, name))
  const about = "-x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost"
  execFileSync("openssl", ["req", ...about.split(" "), "-keyout", key, "-out", cert], { stdio: "ignore" })
  const listening = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
    const path = join(network, request.url)
    if (!existsSync(path)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-length": statSync(path).size })
    createReadStream(path).pipe(response)
  })
  await once(listening.listen(0, "localhost"), "listening")
  return listening
}

function signingKeys() {
  const pair = generateKeyPairSync("ed25519")
  return { privateKey: raw(pair.privateKey, "pkcs8"), publicKey: raw(pair.publicKey, "spki") }
}

function raw(key, type) {
  return key.export({ format: "der", type }).subarray(-32).toString("base64")
}

function address(name) {
  return `https://localhost:${server.address().port}/${name}`
}

function folderOf(build) {
  return build === installed ? PACKAGED : join(own, `versions/linux-${build}`)
}

function buildIn(folder) {
  return JSON.parse(readFileSync(join(folder, "BUILD.json"), "utf8")).buildNumber
}

function report() {
  return JSON.parse(readFileSync(join(update, "first-launch.json"), "utf8"))
}

function appNow() {
  return processesOf("codevisor-app")[0]
}

async function becomes(isIt) {
  await until("the update is over", () => {
    const { state } = JSON.parse(readFileSync(record, "utf8"))
    return isIt(state)
  })
}

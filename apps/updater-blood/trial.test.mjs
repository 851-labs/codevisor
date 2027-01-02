import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { once } from "node:events"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"

import { describePackage, signedFeed } from "../../scripts/release/blood-app/update-feed.mjs"

const isWindows = process.platform === "win32"
const hasPointer = process.platform !== "darwin"
const programName = isWindows ? "program.exe" : "program"
const root = realpathSync(mkdtempSync(join(tmpdir(), "codevisor update trial ")))
const updater = join(root, isWindows ? "updater.exe" : "updater")
const record = join(root, "update/update.json")
const lifetime = join(root, "trial-running")
const data = join(root, "data.sqlite")
const network = join(root, "network")
const given = process.env.CODEVISOR_UPDATER
const { privateKey, publicKey } = signingKeys()
let server
let running

before(async () => {
  for (const folder of ["update", "network"]) mkdirSync(join(root, folder))
  if (given === undefined) buildProgram(updater)
  else copyFileSync(given, updater)
  if (isWindows) writeFileSync(lifetime, "")
  writeFileSync(data, "precious")
  makeVersion(join(root, "installed"), 1, "works")
  server = await serve()
})

after(async () => {
  running?.kill()
  server?.close()
  if (isWindows) rmSync(lifetime, { force: true })
  else for (const build of [2, 1]) endVersion(build)
  await wait(500)
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})

test("the program can be built for Windows", { skip: isWindows || given !== undefined }, () => {
  const place = join(root, "for Windows")
  buildProgram(place, "--target", "x86_64-pc-windows-msvc", "--emit", "ir")
  assert.ok(existsSync(place))
})

test("a newer version takes over, and can give its place back", async () => {
  const old = startOld()
  await prepare(2, makeVersion(join(root, "staged"), 2, "works"), old)
  assert.equal(currentBuild(), 1)
  await end(old)

  await becomes((now) => now === "healthy")
  assert.equal(currentBuild(), 2)
  assert.equal(readFileSync(data, "utf8"), "precious")

  assert.equal((await run("restore", record)).status, 0)
  assert.equal(currentBuild(), 1)
})

test("the version that runs asks for the one before it, and doesn't have to wait", async () => {
  await prepare(2, makeVersion(join(root, "staged once more"), 2, "works"), undefined)
  await becomes((now) => now === "healthy")
  assert.equal((await run("go-back", record)).status, 0)
  await becomes((now) => now.restored?.why === "asked")
  assert.equal(currentBuild(), 1)
  assert.equal((await run("go-back", record)).status, 1)
})

test("an app is copied while the new version is downloaded", { skip: hasPointer }, async () => {
  const path = join(root, "early-plan.json")
  const plan = { ...planFor(2, "", undefined), state: "prepared" }
  writeFileSync(path, JSON.stringify(plan))
  const { status, said } = await run("keep-early", path)
  assert.equal(status, 0, said)
  assert.equal(buildIn(`${plan.kept}.early`), 1)
  writeFileSync(path, JSON.stringify({ ...plan, old_build: 9 }))
  assert.equal((await run("keep-early", path)).status, 1)
  assert.equal(currentBuild(), 1)
})

test("a newer version is seen, and then fetched", async () => {
  publish(3, "crashes")
  assert.equal(JSON.parse((await askFeed("check")).answer).state, "offered")
  const { state, staged } = await fetchNewest()
  assert.equal(state, "ready")
  assert.equal(buildIn(staged), 3)
})

test("a version that crashes gives its place back", async () => {
  await prepare(3, makeVersion(join(root, "staged again"), 3, "crashes"), undefined)
  await becomes((now) => now.restored?.why === "crashed")
  assert.equal(currentBuild(), 1)
  await disappears(join(root, "update/data.sqlite.again"))
  assert.ok(!existsSync(join(root, "update/data.sqlite")))
})

test("it isn't fetched again", async () => {
  assert.equal((await fetchNewest()).state, "up_to_date")
})

test("a feed that somebody changed is refused", async () => {
  const path = join(network, "feed.json")
  const feed = JSON.parse(readFileSync(path, "utf8"))
  const release = JSON.parse(Buffer.from(feed.payload, "base64"))
  const changed = { ...release, build: 4 }
  feed.payload = Buffer.from(JSON.stringify(changed)).toString("base64")
  writeFileSync(path, JSON.stringify(feed))
  assert.deepEqual((await fetchNewest()).state, { failed: { why: "not_signed" } })
})

test("what the old version wrote while it ended comes back with the data", async () => {
  const old = startOld()
  await prepare(4, makeVersion(join(root, "staged to damage"), 4, "damages"), old)
  writeFileSync(data, "written at the end")
  await end(old)
  await becomes((now) => now.restored?.why === "damaged_data")
  assert.equal(currentBuild(), 1)
  assert.equal(readFileSync(data, "utf8"), "written at the end")
  assert.equal(JSON.parse(readFileSync(record, "utf8")).copies, "complete")
  writeFileSync(data, "precious")
})

test("an app gives its place to another version for good", { skip: hasPointer }, async () => {
  const wish = join(root, "update/hand-over.json")
  const request = join(root, "update/request.json")
  rmSync(record, { force: true })
  const old = startOld()
  const handOver = async (build, folder) => {
    const staged = makeVersion(join(root, folder), build, "works")
    const { place, runs } = planFor(build, staged, old)
    writeFileSync(wish, JSON.stringify({ build, place, staged, runs, process: old.pid, request }))
    assert.equal((await run("hand-over", wish)).status, 0)
    return staged
  }
  const staged = await handOver(7, "the version between")
  assert.equal(currentBuild(), 1)
  assert.ok(!existsSync(request))
  await end(old)
  await disappears(staged)
  assert.equal(currentBuild(), 7)
  assert.equal(readFileSync(request, "utf8"), "{}")
  assert.ok(!existsSync(record))

  assert.equal((await run("hand-over", wish)).status, 1)
  await disappears(await handOver(1, "the first version again"))
  assert.equal(currentBuild(), 1)
})

test("a change that was cut off goes on when the next version starts", async () => {
  const plan = planFor(5, makeVersion(join(root, "staged at last"), 5, "works"), undefined)
  const since = Date.now()
  writeFileSync(record, JSON.stringify({ ...plan, state: "swapping", begun_ms: since }))
  assert.equal((await run("resume", record)).status, 0)
  await becomes((now) => now === "healthy")
  assert.equal(currentBuild(), 5)
  assert.equal((await run("resume", record)).status, 0)
  assert.equal((await run("restore", record)).status, 0)
  assert.equal(currentBuild(), 1)
})

function buildProgram(place, ...options) {
  const blood = join(import.meta.dirname, "../../scripts/blood.mjs")
  const args = [blood, "build", "-o", place, ...options, "."]
  execFileSync(process.execPath, args, { cwd: import.meta.dirname, stdio: "inherit" })
}

function signingKeys() {
  const pair = generateKeyPairSync("ed25519")
  return { privateKey: raw(pair.privateKey, "pkcs8"), publicKey: raw(pair.publicKey, "spki") }
}

function raw(key, type) {
  return key.export({ format: "der", type }).subarray(-32).toString("base64")
}

async function serve() {
  const [key, certificate] = [join(root, "key.pem"), join(root, "certificate.pem")]
  makeCertificate(key, certificate)
  const options = { key: readFileSync(key), cert: readFileSync(certificate) }
  const listening = createServer(options, (request, response) => {
    const path = join(network, request.url.slice(1))
    if (existsSync(path)) response.end(readFileSync(path))
    else response.writeHead(404).end()
  })
  await once(listening.listen(0, "localhost"), "listening")
  return listening
}

function makeCertificate(key, certificate) {
  const about = "-x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost"
  const words = ["req", ...about.split(" "), "-addext", "subjectAltName=DNS:localhost"]
  execFileSync("openssl", [...words, "-keyout", key, "-out", certificate], { stdio: "ignore" })
}

function address(name) {
  return `https://localhost:${server.address().port}/${name}`
}

function publish(build, behavior) {
  const name = `codevisor-${build}`
  makeVersion(join(root, name), build, behavior)
  const archive = join(network, `${name}.tar`)
  const tar = isWindows ? "C:\\Windows\\System32\\tar.exe" : "tar"
  execFileSync(tar, ["-cf", archive, "-C", root, name])
  const packed = describePackage(`trial=${archive}=${address(`${name}.tar`)}`)
  const release = { version: `1.0.${build}`, build, packages: [packed] }
  writeFileSync(join(network, "feed.json"), signedFeed(release, privateKey, publicKey))
}

function makeVersion(folder, build, behavior) {
  mkdirSync(folder)
  writeFileSync(join(folder, "BUILD.json"), JSON.stringify({ buildNumber: build }))
  const report = (progress, step) => JSON.stringify({ build, process: "PID", progress, step })
  if (isWindows) {
    copyFileSync(process.execPath, join(folder, programName))
    const say = (...what) =>
      `fs.writeFileSync(${JSON.stringify(reportPath())}, ${JSON.stringify(report(...what))}.replace('"PID"', process.pid))`
    const stay = `setInterval(() => { if (!fs.existsSync(${JSON.stringify(lifetime)})) process.exit(0) }, 100)`
    const damage = `fs.writeFileSync(${JSON.stringify(data)}, "broken")`
    const last = { works: [say("healthy", 1), stay], damages: [damage, say("damaged_data", 1)] }
    writeFileSync(
      join(folder, "script"),
      ["const fs = require('fs')", say("starting", 0), ...(last[behavior] ?? [])].join("\n")
    )
    return folder
  }
  const shell = existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh"
  copyFileSync(shell, join(folder, programName))
  if (process.platform === "darwin")
    execFileSync("codesign", ["-f", "-s", "-", join(folder, programName)], { stdio: "ignore" })
  const say = (...what) =>
    `echo '${report(...what).replace('"PID"', () => "'$$'")}' > "$1.new"; mv "$1.new" "$1"`
  const stay = "while :; do sleep 0.2; done"
  const damage = `echo broken > ${JSON.stringify(data)}`
  const last = { works: [say("healthy", 1), stay], damages: [damage, say("damaged_data", 1)] }
  const lines = [say("starting", 0), ...(last[behavior] ?? []), ""]
  writeFileSync(join(folder, "script"), lines.join("\n"))
  return folder
}

function reportPath() {
  return join(root, "update/first-launch.json")
}

function startWords() {
  if (isWindows) return ["-e", "require(require('path').dirname(process.execPath) + '/script')"]
  const itself = "me=$(readlink /proc/$$/exe || ps -o comm= -p $$)"
  return ["-c", `${itself}; . "\${me%/program}/script"`, "start", reportPath()]
}

function startOld() {
  running = spawn(join(currentFolder(), programName), startWords(), { stdio: "ignore" })
  return running
}

async function end(child) {
  const ended = once(child, "exit")
  child.kill()
  await ended
}

function planFor(build, staged, old) {
  const pointer = {
    path: join(root, "pointer"),
    versions: join(root, "versions"),
    installed: join(root, "installed")
  }
  return {
    old_build: 1,
    new_build: build,
    place: hasPointer ? { pointer } : { folder: { path: join(root, "installed") } },
    staged,
    kept: join(root, hasPointer ? "installed" : "update/old-version"),
    databases: [{ path: data, copy: join(root, "update/data.sqlite"), existed: false }],
    report: reportPath(),
    runs: { program: { path: programName, args: startWords() } },
    old_process: old?.pid ?? 0,
    state: "waiting_for_exit",
    begun_ms: 0,
    since_ms: 0
  }
}

async function prepare(build, staged, old) {
  const path = join(root, "plan.json")
  writeFileSync(path, JSON.stringify(planFor(build, staged, old)))
  const { status, said } = await run("prepare", path, record)
  assert.equal(status, 0, said)
}

async function fetchNewest() {
  return JSON.parse((await askFeed("fetch")).said)
}

async function askFeed(command) {
  const source = {
    feeds: [address("feed.json")],
    key: publicKey,
    system: "trial",
    build: 1,
    folder: join(root, "update"),
    record
  }
  const path = join(root, "source.json")
  writeFileSync(path, JSON.stringify(source))
  return run(command, path)
}

async function run(...words) {
  const env = { ...process.env, CURL_CA_BUNDLE: join(root, "certificate.pem") }
  const child = spawn(updater, words, { env, stdio: ["ignore", "pipe", "pipe"], timeout: 40_000 })
  let said = ""
  let answer = ""
  child.stderr.on("data", (part) => (said += part))
  child.stdout.on("data", (part) => (answer += part))
  const [status] = await once(child, "close")
  return { status, said, answer }
}

function currentFolder() {
  const pointer = join(root, "pointer")
  if (!hasPointer || !existsSync(pointer)) return join(root, "installed")
  return join(
    root,
    "versions",
    `${isWindows ? "windows" : "linux"}-${readFileSync(pointer, "utf8")}`
  )
}

function currentBuild() {
  return buildIn(currentFolder())
}

function buildIn(folder) {
  return JSON.parse(readFileSync(join(folder, "BUILD.json"), "utf8")).buildNumber
}

async function becomes(isIt) {
  for (let left = 300; left > 0; left--) {
    const { state } = JSON.parse(readFileSync(record, "utf8"))
    if (isIt(state)) return
    await wait(100)
  }
  assert.fail(`It stays ${readFileSync(record, "utf8")}`)
}

async function disappears(path) {
  for (let left = 50; left > 0 && existsSync(path); left--) await wait(100)
  assert.ok(!existsSync(path), `${path} is still there`)
}

function endVersion(build) {
  const report = existsSync(reportPath()) ? JSON.parse(readFileSync(reportPath(), "utf8")) : {}
  if (report.build !== build) return
  try {
    process.kill(report.process)
  } catch {}
}

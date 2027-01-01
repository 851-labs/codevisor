import assert from "node:assert/strict"
import { execFile, execFileSync, spawn } from "node:child_process"
import { createHash, generateKeyPairSync } from "node:crypto"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { cp } from "node:fs/promises"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, before, test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { describePackage, signedFeed } from "../../scripts/release/blood-app/update-feed.mjs"

const { PUBLISHED_SERVER, LAST_SERVER, NEW_SERVER, FEED_FOLDER, FEED_AUTHORITY } = process.env
const skip =
  PUBLISHED_SERVER && LAST_SERVER && NEW_SERVER && FEED_FOLDER && FEED_AUTHORITY
    ? false
    : "needs a published server, two built ones and the made-up feed, see README.md"
const windows = process.platform === "win32"
const last = skip ? 0 : buildIn(LAST_SERVER)
const blood = skip ? 0 : buildIn(NEW_SERVER)
const isService = process.platform === "linux"
const unit = "codevisor-server.service"
const unitFile = join(homedir(), ".config/systemd/user", unit)
const root = skip ? "" : realpathSync(mkdtempSync(join(tmpdir(), "codevisor-crossing-")))
const installed = join(root, "codevisor")
const data = join(root, ".codevisor/data")
const update = join(data, "update")
const record = join(update, "update.json")
const database = join(data, "codevisor-server.sqlite")
const target = windows ? "windows-x64" : `${process.platform}-${process.arch}`
const previous = windows ? join(data, "server-updates", `windows-${last}`) : installed + ".previous"
const guard = join(update, windows ? "codevisor-update.exe" : "codevisor-update")
const DAMAGES = ["the first page", "in the middle", "cut off"]
const ours = keyPair()
const GARDENS = ["Garden", "Spring garden", "Summer garden", "Autumn garden"]
let port
let lastRelease
let carefulChat

before(async () => {
  if (skip) return
  if (isService && existsSync(unitFile)) throw new Error("This machine has a Codevisor of its own")
  mkdirSync(data, { recursive: true })
  await cp(PUBLISHED_SERVER, installed, {
    recursive: true,
    dereference: windows,
    verbatimSymlinks: !windows
  })
  port = await freePort()
  startPublished()
  await answersAs(buildIn(PUBLISHED_SERVER))
  const garden = await ask("/v1/projects", { name: "Garden", folderPath: root })
  const chat = await ask("/v1/sessions", {
    projectId: garden.id,
    harnessId: "codex",
    title: "Careful",
    deferAgentSession: true,
    configSelections: { mode: "read-only" }
  })
  carefulChat = `/v1/sessions/${chat.id}`
})

after(async () => {
  if (skip) return
  if (isService) {
    systemctl("stop", unit)
    rmSync(unitFile, { force: true })
    systemctl("daemon-reload")
  } else await endServer()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

test("a published server takes the last TypeScript version first", { skip }, async () => {
  await publish(NEW_SERVER)
  const asked = Date.now()
  await ask("/v1/update/apply?channel=stable", {})
  await answersAs(last)
  console.log(`Updated after ${Date.now() - asked} ms`)
  assert.equal(await hasProject(), true)
  assert.equal(await modeOfChat(), "read-only")
  assert.ok(!existsSync(record), "Only the change to Blood has a guard")
})

test(
  "the TypeScript server becomes the Blood server, with everything in it",
  { skip },
  async () => {
    const asked = Date.now()
    await ask("/v1/update/apply?channel=stable", {})
    await answersAs(blood)
    await becomes(blood, (state) => state === "healthy")
    console.log(`Healthy after ${Date.now() - asked} ms`)
    assert.equal(await hasProject(), true)
    assert.equal(await modeOfChat(), "read-only")
    assert.equal(buildIn(current()), blood)
    assert.equal(buildIn(previous), last)
  }
)

test("somebody goes back, and keeps what the Blood server wrote", { skip }, async () => {
  await ask("/v1/projects", { name: "Orchard", folderPath: data })
  await ask(`${carefulChat}/config`, { configId: "mode", value: "agent" })
  const asked = Date.now()
  const env = { ...process.env, ...serverEnvironment() }
  execFileSync(guard, ["restore", record], { env, stdio: "ignore" })
  await answersAs(last)
  console.log(`Back after ${Date.now() - asked} ms`)
  assert.equal(await hasProject("Orchard"), true)
  assert.equal(await modeOfChat(), "agent")
  assert.equal(buildIn(current()), last)
})

for (const [index, damage] of DAMAGES.entries()) {
  const build = blood + 1 + index
  test(`data that a version damages comes back: ${damage}`, { skip }, async () => {
    await publish(damagingServer(build, damage))
    const asked = Date.now()
    await ask("/v1/update/apply?channel=stable", {})
    if (!windows) await renameBeforeItEnds(build, GARDENS[index], GARDENS[index + 1])
    await becomes(build, (state) => state.restored?.why === "damaged_data")
    await answersAs(last)
    console.log(`Back after ${Date.now() - asked} ms`)
    assert.equal(JSON.parse(recordText()).copies, "complete")
    assert.equal(await hasProject(GARDENS[windows ? 0 : index + 1]), true)
    assert.equal(await hasProject("Orchard"), true)
    assert.equal(stateOfData(), "ok")
  })
}

test("a version that doesn't start gives its place back", { skip }, async () => {
  await publish(brokenServer(blood + 4))
  const asked = Date.now()
  await ask("/v1/update/apply?channel=stable", {})
  await becomes(blood + 4, (state) => state.restored?.why === "crashed")
  await answersAs(last)
  console.log(`Back after ${Date.now() - asked} ms`)
  assert.equal(await hasProject("Orchard"), true)

  const info = await offer()
  assert.equal(info.updateAvailable, false)
  assert.match(info.lastApply.message, /did not work on this machine/)
  assert.deepEqual(copies(), [])
})

test("the next version still gets in, and the old one goes after a week", { skip }, async () => {
  await publish(serverLike(blood + 5))
  await ask("/v1/update/apply?channel=stable", {})
  await answersAs(blood + 5)
  await becomes(blood + 5, (state) => state === "healthy")
  assert.equal(await hasProject("Orchard"), true)
  assert.equal(buildIn(previous), last)

  const weekAgo = { ...JSON.parse(recordText()), since_ms: Date.now() - 7 * 86_400_000 }
  writeFileSync(record, JSON.stringify(weekAgo))
  for (let left = 900; left > 0 && existsSync(record); left--) await wait(100)
  assert.ok(!existsSync(record), "The record is still there")
  assert.ok(!existsSync(previous), "The old version is still there")
  if (windows) assert.equal(buildIn(installed), buildIn(PUBLISHED_SERVER))
  assert.deepEqual(copies(), [])
  assert.equal((await health()).buildNumber, blood + 5)
})

const skipSigned = windows ? "needs the feed under its real name" : skip

test(
  "the Blood server takes its next version from the signed feed",
  { skip: skipSigned },
  async () => {
    await publishSigned(serverLike(blood + 6), keyPair())
    assert.equal(
      (await offer()).updateAvailable,
      false,
      "It takes a feed that somebody else signed"
    )

    await publishSigned(serverLike(blood + 6), ours)
    const { updateAvailable, latestBuildNumber } = await offer()
    assert.deepEqual([updateAvailable, latestBuildNumber], [true, blood + 6])
    const asked = Date.now()
    await ask("/v1/update/apply?channel=stable", {})
    await answersAs(blood + 6)
    await becomes(blood + 6, (state) => state === "healthy")
    console.log(`Healthy after ${Date.now() - asked} ms`)
    assert.equal(await hasProject("Orchard"), true)
    assert.equal(buildIn(previous), blood + 5)
  }
)

test("the Blood server comes back from one that doesn't start", { skip: skipSigned }, async () => {
  await publishSigned(brokenServer(blood + 7), ours)
  await ask("/v1/update/apply?channel=stable", {})
  await becomes(blood + 7, (state) => state.restored?.why === "crashed")
  await answersAs(blood + 6)
  assert.equal(await hasProject("Orchard"), true)
  const { updateAvailable, lastApply } = await offer()
  assert.equal(updateAvailable, false)
  assert.match(lastApply.message, /did not work on this machine/)
  assert.equal(stateOfData(), "ok")
})

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  return { publicKey: rawKey(publicKey, "spki"), privateKey: rawKey(privateKey, "pkcs8") }
}

function rawKey(key, type) {
  return key.export({ type, format: "der" }).subarray(-32).toString("base64")
}

async function publishSigned(folder, { publicKey, privateKey }) {
  const { version, buildNumber, targets } = await release(folder)
  const { archiveURL } = targets[target]
  const archive = join(FEED_FOLDER, archiveURL.split("/rehearsal/")[1])
  const packages = [describePackage(`${target}-server=${archive}=${archiveURL}`)]
  const feed = signedFeed({ version, build: buildNumber, packages }, privateKey, publicKey)
  writeFileSync(join(FEED_FOLDER, "blood.json"), feed)
}

function offer() {
  return ask("/v1/update?refresh=1&channel=stable")
}

async function publish(next) {
  lastRelease ??= await release(LAST_SERVER)
  const manifest = { ...lastRelease, next: { crossesFrom: last, ...(await release(next)) } }
  writeFileSync(join(FEED_FOLDER, "server.json"), JSON.stringify(manifest))
}

async function release(folder) {
  const { version, buildNumber } = infoIn(folder)
  const name = `${buildNumber}/codevisor-server-${target}.tar.gz`
  const archive = join(FEED_FOLDER, name)
  mkdirSync(join(FEED_FOLDER, String(buildNumber)), { recursive: true })
  await promisify(execFile)("tar", ["-C", folder, "-czf", archive, "."])
  const sum = createHash("sha256").update(readFileSync(archive)).digest("hex")
  writeFileSync(`${archive}.sha256`, `${sum}\n`)
  const archiveURL = `https://updates.codevisor.dev/rehearsal/${name}`
  const targets = { [target]: { archiveURL, checksumURL: `${archiveURL}.sha256` } }
  return { version, buildNumber, targets }
}

function serverLike(buildNumber) {
  const folder = join(root, `build-${buildNumber}`)
  cpSync(NEW_SERVER, folder, { recursive: true, verbatimSymlinks: true })
  const metadata = JSON.stringify({
    version: "2.0.0",
    buildNumber,
    target,
    updateKey: ours.publicKey
  })
  writeFileSync(join(folder, "BUILD.json"), metadata)
  if (windows) writeFileSync(join(folder, "apps/server/dist/BUILD.json"), metadata)
  return folder
}

function brokenServer(build) {
  const folder = serverLike(build)
  if (windows) {
    writeFileSync(join(folder, "apps/server/dist/main.js"), "process.exit(1)")
    return folder
  }
  const program = join(folder, "bin/codevisor-server")
  rmSync(program)
  writeFileSync(program, "#!/bin/sh\nexit 1\n")
  chmodSync(program, 0o755)
  return folder
}

function damagingServer(build, kind) {
  const folder = serverLike(build)
  const damage = join(folder, "damage.mjs")
  cpSync(new URL("./scripts/damage.mjs", import.meta.url), damage)
  if (windows) {
    const main = join(folder, "apps/server/dist/main.js")
    const given = JSON.stringify({ DAMAGED_DATABASE: database, DAMAGE: kind })
    const words = `Object.assign(process.env, ${given})`
    const start = `${words}\nawait import(${JSON.stringify(pathToFileURL(damage).href)})\n`
    writeFileSync(main, start + readFileSync(main, "utf8"))
    return folder
  }
  const program = join(folder, "bin/codevisor-server")
  renameSync(program, join(folder, "bin/real-server"))
  const lines = [
    "#!/bin/sh",
    'folder="$(dirname "$0")"',
    `DAMAGED_DATABASE="${database}" DAMAGE="${kind}" "$folder/node" "$folder/../damage.mjs"`,
    'exec "$folder/real-server" "$@"'
  ]
  writeFileSync(program, `${lines.join("\n")}\n`)
  chmodSync(program, 0o755)
  return folder
}

async function renameBeforeItEnds(build, from, to) {
  await becomes(build, () => true, 2)
  const { old_process: old, state } = JSON.parse(recordText())
  process.kill(old, "SIGSTOP")
  try {
    assert.equal(state, "waiting_for_exit")
    const projects = new DatabaseSync(database)
    const { changes } = projects
      .prepare("update projects set name = ? where name = ?")
      .run(to, from)
    projects.close()
    assert.equal(changes, 1)
  } finally {
    process.kill(old, "SIGCONT")
  }
}

function stateOfData() {
  const db = new DatabaseSync(database, { readOnly: true })
  const { integrity_check: said } = db.prepare("pragma integrity_check").get()
  db.close()
  return said
}

function copies() {
  return readdirSync(update).filter((name) => name.startsWith("codevisor-server.sqlite"))
}

function serverWords() {
  const words = ["serve", "--host", "127.0.0.1", "--port", String(port), "--auth", "none"]
  const command = windows
    ? [
        join(installed, "runtime/node/node.exe"),
        join(installed, "apps/server/dist/windows-launcher.js"),
        "main"
      ]
    : [join(installed, "bin/codevisor-server")]
  return [...command, ...words, "--db", database]
}

function serverEnvironment() {
  const home = { HOME: root, NODE_EXTRA_CA_CERTS: FEED_AUTHORITY, CURL_CA_BUNDLE: FEED_AUTHORITY }
  if (!windows) return home
  return {
    ...home,
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    USERPROFILE: root,
    LOCALAPPDATA: root,
    APPDATA: root,
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    CODEVISOR_DATA_DIR: data,
    CODEVISOR_LOGS_DIR: join(root, "logs"),
    CODEVISOR_NATIVE_MESSAGING_DIRS: join(root, "hosts"),
    CODEVISOR_CLOUD_URL: "http://127.0.0.1:1",
    CODEVISOR_DEV_INSTANCE_ID: "windows-rehearsal",
    CODEVISOR_SENTRY_DSN: "",
    CODEVISOR_POSTHOG_HOST: "",
    SENTRY_ENVIRONMENT: "development",
    NODE_OPTIONS: `--import=${new URL("./scripts/windows-feed.cjs", import.meta.url).href}`
  }
}

function startPublished() {
  if (!isService) {
    const [program, ...words] = serverWords()
    const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ...serverEnvironment() }
    spawn(program, words, {
      detached: true,
      env,
      stdio: windows ? ["ignore", "inherit", "inherit"] : "ignore",
      windowsHide: true
    }).unref()
    return
  }
  const given = Object.entries(serverEnvironment()).map(([name, value]) => `${name}=${value}`)
  const service = [
    "[Service]",
    `ExecStart=${serverWords().join(" ")}`,
    ...given.map((each) => `Environment=${each}`),
    "Restart=on-failure",
    "RestartSec=2"
  ]
  mkdirSync(join(homedir(), ".config/systemd/user"), { recursive: true })
  writeFileSync(unitFile, `${service.join("\n")}\n`)
  systemctl("daemon-reload")
  systemctl("start", unit)
}

function systemctl(...words) {
  execFileSync("systemctl", ["--user", ...words], { stdio: "inherit" })
}

async function endServer() {
  const { processId } = await health()
  if (processId !== undefined) process.kill(processId)
  for (let left = 100; left > 0 && (await health()).processId !== undefined; left--) await wait(100)
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1")
  await new Promise((resolve) => listener.once("listening", resolve))
  const { port: free } = listener.address()
  await new Promise((resolve) => listener.close(resolve))
  return free
}

async function ask(path, body) {
  const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    headers: { "content-type": "application/json" }
  })
  const text = await answer.text()
  assert.ok(answer.ok, `${path} answered ${answer.status}: ${text}`)
  return JSON.parse(text)
}

async function health() {
  return ask("/v1/health").catch(() => ({}))
}

async function hasProject(name = "Garden") {
  const projects = await ask("/v1/projects")
  return projects.some((project) => project.name === name)
}

async function modeOfChat() {
  const { session } = await ask(carefulChat)
  return session.configSelections?.mode
}

function current() {
  if (!windows || !existsSync(join(data, "windows-build"))) return installed
  const build = Number(readFileSync(join(data, "windows-build"), "utf8"))
  return join(data, "server-updates", "windows-" + build)
}

function infoIn(folder) {
  const info = join(folder, windows ? "apps/server/dist/BUILD.json" : "BUILD.json")
  return JSON.parse(readFileSync(info, "utf8"))
}

function buildIn(folder) {
  return infoIn(folder).buildNumber
}

async function answersAs(build) {
  let answer = {}
  for (let left = 900; left > 0; left--) {
    answer = await health()
    if (answer.buildNumber === build && answer.database === "ready") return
    await wait(100)
  }
  assert.fail(`It answers ${JSON.stringify(answer)}, not as build ${build}. ${recordText()}`)
}

async function becomes(build, isIt, every = 100) {
  for (let left = 90_000 / every; left > 0; left--) {
    const text = recordText()
    const change = text.startsWith("{") ? JSON.parse(text) : {}
    if (change.new_build === build && isIt(change.state)) return
    await wait(every)
  }
  assert.fail(`It stays ${recordText()}`)
}

function recordText() {
  return existsSync(record) ? readFileSync(record, "utf8") : "There is no record"
}

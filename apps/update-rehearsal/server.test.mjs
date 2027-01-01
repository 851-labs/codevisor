import assert from "node:assert/strict"
import { execFile, execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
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
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, before, test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

const { OLD_SERVER, NEW_SERVER, FEED_FOLDER, FEED_AUTHORITY } = process.env
const skip =
  OLD_SERVER && NEW_SERVER && FEED_FOLDER && FEED_AUTHORITY
    ? false
    : "needs two built servers and the made-up feed, see README.md"
const windows = process.platform === "win32"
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
const previous = windows ? join(data, "server-updates", "windows-7") : installed + ".previous"
const guard = join(update, windows ? "codevisor-update.exe" : "codevisor-update")
let port

before(async () => {
  if (skip) return
  if (isService && existsSync(unitFile)) throw new Error("This machine has a Codevisor of its own")
  mkdirSync(data, { recursive: true })
  cpSync(OLD_SERVER, installed, { recursive: true, verbatimSymlinks: true })
  if (windows) {
    cpSync(OLD_SERVER, previous, { recursive: true, verbatimSymlinks: true })
    const original = join(installed, "apps/server/dist/BUILD.json")
    writeFileSync(
      original,
      JSON.stringify({ ...JSON.parse(readFileSync(original, "utf8")), buildNumber: 6 })
    )
    writeFileSync(join(data, "windows-build"), "7")
  }
  port = await freePort()
  startOld()
  await answersAs(7)
  await ask("/v1/projects", { name: "Garden", folderPath: root })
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

test(
  "the TypeScript server becomes the Blood server, with everything in it",
  { skip },
  async () => {
    await publish(NEW_SERVER)
    const asked = Date.now()
    await ask("/v1/update/apply?channel=stable", {})
    await answersAs(8)
    await becomes(8, (state) => state === "healthy")
    console.log(`Healthy after ${Date.now() - asked} ms`)
    assert.equal(await hasProject(), true)
    assert.equal(buildIn(current()), 8)
    assert.equal(buildIn(previous), 7)
  }
)

test("somebody goes back, and keeps what the Blood server wrote", { skip }, async () => {
  await ask("/v1/projects", { name: "Orchard", folderPath: data })
  const asked = Date.now()
  const env = { ...process.env, ...serverEnvironment() }
  execFileSync(guard, ["restore", record], { env, stdio: "ignore" })
  await answersAs(7)
  console.log(`Back after ${Date.now() - asked} ms`)
  assert.equal(await hasProject("Orchard"), true)
  assert.equal(buildIn(current()), 7)
})

test("what the old server wrote at its end comes back with the data", { skip }, async () => {
  await publish(damagingServer(9))
  const asked = Date.now()
  await ask("/v1/update/apply?channel=stable", {})
  if (!windows) await renameBeforeItEnds(9, "Garden", "Late harvest")
  await becomes(9, (state) => state.restored?.why === "damaged_data")
  await answersAs(7)
  console.log(`Back after ${Date.now() - asked} ms`)
  assert.equal(JSON.parse(recordText()).copies, "complete")
  assert.equal(await hasProject(windows ? "Garden" : "Late harvest"), true)
  assert.equal(await hasProject("Orchard"), true)
})

test("a version that doesn't start gives its place back", { skip }, async () => {
  await publish(brokenServer(10))
  const asked = Date.now()
  await ask("/v1/update/apply?channel=stable", {})
  await becomes(10, (state) => state.restored?.why === "crashed")
  await answersAs(7)
  console.log(`Back after ${Date.now() - asked} ms`)
  assert.equal(await hasProject("Orchard"), true)

  const info = await ask("/v1/update?refresh=1&channel=stable")
  assert.equal(info.updateAvailable, false)
  assert.match(info.lastApply.message, /did not work on this machine/)
  assert.deepEqual(copies(), [])
})

test("the next version still gets in, and the old one goes after a week", { skip }, async () => {
  await publish(serverLike(11))
  await ask("/v1/update/apply?channel=stable", {})
  await answersAs(11)
  await becomes(11, (state) => state === "healthy")
  assert.equal(await hasProject("Orchard"), true)
  assert.equal(buildIn(previous), 7)

  const weekAgo = { ...JSON.parse(recordText()), since_ms: Date.now() - 7 * 86_400_000 }
  writeFileSync(record, JSON.stringify(weekAgo))
  for (let left = 900; left > 0 && existsSync(record); left--) await wait(100)
  assert.ok(!existsSync(record), "The record is still there")
  assert.ok(!existsSync(previous), "The old version is still there")
  if (windows) assert.equal(buildIn(installed), 6)
  assert.deepEqual(copies(), [])
  assert.equal((await health()).buildNumber, 11)
})

async function publish(folder) {
  const { version, buildNumber: build } = JSON.parse(
    readFileSync(join(folder, "BUILD.json"), "utf8")
  )
  const name = windows
    ? `${build}/codevisor-server-windows-x64.tar.gz`
    : `codevisor-server-${build}.tar.gz`
  if (windows) mkdirSync(join(FEED_FOLDER, String(build)), { recursive: true })
  const archive = join(FEED_FOLDER, name)
  await promisify(execFile)("tar", ["-C", folder, "-czf", archive, "."])
  const archiveURL = `https://updates.codevisor.dev/rehearsal/${name}`
  const asset = { archiveURL }
  if (windows) {
    const hash = createHash("sha256").update(readFileSync(archive)).digest("hex")
    writeFileSync(archive + ".sha256", hash + "\n")
    asset.checksumURL = archiveURL + ".sha256"
  }
  const manifest = { version, buildNumber: build, targets: { [target]: asset } }
  writeFileSync(join(FEED_FOLDER, "server.json"), JSON.stringify(manifest))
}

function serverLike(buildNumber) {
  const folder = join(root, `build-${buildNumber}`)
  cpSync(NEW_SERVER, folder, { recursive: true, verbatimSymlinks: true })
  const metadata = JSON.stringify({ version: "2.0.0", buildNumber, target })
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

function damagingServer(build) {
  const folder = serverLike(build)
  const damage = join(folder, "damage.mjs")
  cpSync(new URL("./scripts/damage.mjs", import.meta.url), damage)
  if (windows) {
    const main = join(folder, "apps/server/dist/main.js")
    const words = `process.env.DAMAGED_DATABASE = ${JSON.stringify(database)}`
    const start = `${words}\nawait import(${JSON.stringify(pathToFileURL(damage).href)})\n`
    writeFileSync(main, start + readFileSync(main, "utf8"))
    return folder
  }
  const program = join(folder, "bin/codevisor-server")
  renameSync(program, join(folder, "bin/real-server"))
  const lines = [
    "#!/bin/sh",
    'folder="$(dirname "$0")"',
    `DAMAGED_DATABASE="${database}" "$folder/node" "$folder/../damage.mjs"`,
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
  const home = { HOME: root, NODE_EXTRA_CA_CERTS: FEED_AUTHORITY }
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

function startOld() {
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

function current() {
  if (!windows || !existsSync(join(data, "windows-build"))) return installed
  const build = Number(readFileSync(join(data, "windows-build"), "utf8"))
  return join(data, "server-updates", "windows-" + build)
}

function buildIn(folder) {
  return JSON.parse(
    readFileSync(join(folder, windows ? "apps/server/dist/BUILD.json" : "BUILD.json"), "utf8")
  ).buildNumber
}

async function answersAs(build) {
  let last = {}
  for (let left = 900; left > 0; left--) {
    last = await health()
    if (last.buildNumber === build && last.database === "ready") return
    await wait(100)
  }
  assert.fail(`It answers ${JSON.stringify(last)}, not as build ${build}. ${recordText()}`)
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

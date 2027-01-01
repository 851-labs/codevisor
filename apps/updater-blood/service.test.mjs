import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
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
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"

const isExpected = process.env.CODEVISOR_TRIAL_SERVICE === "1"
const skip = isExpected || managerAnswers() ? false : "needs systemd for this account"
const root = skip ? "" : realpathSync(mkdtempSync(join(tmpdir(), "codevisor-service-")))
const unit = `codevisor-trial-${process.pid}.service`
const unitFile = join(homedir(), ".config/systemd/user", unit)
const updater = join(root, "updater")
const record = join(root, "update/update.json")
const report = join(root, "update/first-launch.json")
const installed = join(root, "installed")

before(() => {
  if (skip) return
  const given = process.env.CODEVISOR_UPDATER
  if (given === undefined) buildUpdater()
  else copyFileSync(given, updater)
  mkdirSync(join(root, "update"))
  writeFileSync(join(root, "data.sqlite"), "precious")
  makeVersion(installed, 1, "works")
  mkdirSync(join(homedir(), ".config/systemd/user"), { recursive: true })
  const start = [join(installed, "program"), join(installed, "script")].join(" ")
  const settings = [
    "[Unit]",
    "StartLimitIntervalSec=600",
    "StartLimitBurst=5",
    "[Service]",
    `ExecStart=${start}`,
    "Restart=on-failure",
    "RestartSec=2"
  ]
  writeFileSync(unitFile, `${settings.join("\n")}\n`)
  systemctl("daemon-reload")
  systemctl("start", unit)
})

after(() => {
  if (skip) return
  spawnSync("systemctl", ["--user", "stop", unit])
  rmSync(unitFile, { force: true })
  systemctl("daemon-reload")
  rmSync(root, { recursive: true, force: true })
})

test("the guard goes on when the service it came from ends", { skip }, async () => {
  await updateTo(2, "works")
  await becomes(2, (state) => state === "healthy")
  assert.equal(currentBuild(), 2)
  assert.equal(systemctl("is-active", unit), "active")
})

test("a service that crashes goes back to the version before", { skip }, async () => {
  await updateTo(3, "crashes")
  await becomes(3, (state) => state.restored?.why === "crashed")
  assert.equal(currentBuild(), 2)
  assert.equal(systemctl("is-active", unit), "active")
  assert.equal(readFileSync(join(root, "data.sqlite"), "utf8"), "precious")
})

test("a service that never says a word goes back too, and runs", { skip }, async () => {
  await updateTo(4, "says nothing")
  await becomes(4, (state) => state.restored?.why === "crashed")
  assert.equal(currentBuild(), 2)
  assert.equal(systemctl("is-active", unit), "active")
})

function managerAnswers() {
  if (process.platform !== "linux") return false
  const { stdout } = spawnSync("systemctl", ["--user", "is-system-running"], { encoding: "utf8" })
  return ["running", "degraded"].includes(stdout?.trim())
}

function systemctl(...words) {
  return execFileSync("systemctl", ["--user", ...words], { encoding: "utf8" }).trim()
}

function buildUpdater() {
  execFileSync(
    process.execPath,
    [join(import.meta.dirname, "../../scripts/blood.mjs"), "build", "-o", updater, "."],
    { cwd: import.meta.dirname, stdio: "inherit" }
  )
}

function makeVersion(folder, build, behavior) {
  mkdirSync(folder)
  writeFileSync(join(folder, "BUILD.json"), JSON.stringify({ buildNumber: build }))
  copyFileSync(existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh", join(folder, "program"))
  const say = (progress, step) =>
    `printf '{"build":${build},"process":%s,"progress":"${progress}","step":${step}}' $$ > "${report}.new"; mv "${report}.new" "${report}"`
  const updateItself = `[ ! -e "${root}/go" ] || { rm "${root}/go"; "${updater}" prepare "${root}/plan.json" "${record}" && exit 0; }`
  const rest =
    behavior === "works"
      ? [say("healthy", 1), `while :; do ${updateItself}; sleep 0.1; done`]
      : ["exit 1"]
  const first = behavior === "says nothing" ? [] : [say("starting", 0)]
  writeFileSync(join(folder, "script"), [...first, ...rest, ""].join("\n"))
}

async function updateTo(build, behavior) {
  const staged = join(root, `staged-${build}`)
  makeVersion(staged, build, behavior)
  const plan = {
    old_build: currentBuild(),
    new_build: build,
    place: { folder: { path: installed } },
    staged,
    kept: join(root, "installed.previous"),
    databases: [
      { path: join(root, "data.sqlite"), copy: join(root, "update/data.sqlite"), existed: false }
    ],
    report,
    runs: { unit: { name: unit, is_system: false } },
    old_process: Number(systemctl("show", "--property=MainPID", "--value", unit)),
    state: "waiting_for_exit",
    begun_ms: 0,
    since_ms: 0
  }
  writeFileSync(join(root, "plan.json"), JSON.stringify(plan))
  writeFileSync(join(root, "go"), "")
}

function currentBuild() {
  return JSON.parse(readFileSync(join(installed, "BUILD.json"), "utf8")).buildNumber
}

async function becomes(build, isIt) {
  let text = "without a record"
  for (let left = 700; left > 0; left--) {
    if (existsSync(record)) text = readFileSync(record, "utf8")
    const change = text.startsWith("{") ? JSON.parse(text) : {}
    if (change.new_build === build && isIt(change.state)) return
    await wait(100)
  }
  const log = spawnSync("journalctl", ["--user", "-n", "40", "--no-pager"], { encoding: "utf8" })
  assert.fail(`It stays ${text}\n${log.stdout}`)
}

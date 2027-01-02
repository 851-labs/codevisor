import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const here = import.meta.dirname
const repo = resolve(here, "../..")
const programs = join(repo, "tmp/blood-server/bin")
const vitest = join(here, "node_modules/vitest/vitest.mjs")

const KITS = {
  app: { folder: "apps/server", config: "app", only: "../server-conformance/app/" },
  server: { folder: "apps/server", config: "app", only: "src/" },
  database: { folder: "packages/db", config: "db", only: "src/" },
  browser: { folder: "packages/automation", config: "browser", only: "src/" },
  sandbox: { folder: "packages/automation", config: "sandbox", only: "" }
}

const PROGRAMS = {
  CODEVISOR_BLOOD_SERVER: "codevisor-server",
  CODEVISOR_BLOOD_RUNNER: "codevisor-runner",
  CODEVISOR_BLOOD_TOOL_DESK: "codevisor-tooldesk",
  CODEVISOR_BLOOD_DESK: "codevisor-desk"
}

const ON_NODE = "--on-node"
const EVERY_TEST = "--every-test"
const [kit = "", ...asked] = process.argv.slice(2)
const given = asked.filter((word) => word !== ON_NODE && word !== EVERY_TEST)
const skips = !asked.includes(ON_NODE) && !asked.includes(EVERY_TEST)
if (asked.includes(ON_NODE)) process.env.CODEVISOR_BLOOD_SERVER = join(here, "app/node-server.mjs")
process.exitCode = runKit(kit, given)

function runKit(name, options) {
  if (name === "runner") return runnerKit(options)
  if (name === "compare")
    return start(process.execPath, [join(here, "compare/compare.mjs"), ...options], process.cwd())
  if (KITS[name] === undefined) return explain()
  return vitestKit(KITS[name], options)
}

function vitestKit({ folder, config, only }, options) {
  const flags = options.filter((option, at) => isFlag(options, at))
  const names = options.filter((option, at) => !isFlag(options, at))
  const files = names.length > 0 ? names.map((name) => fileFor(only, name)) : [only]
  const settings = ["run", "--config", join(here, config, "vitest.config.mjs")]
  return start(process.execPath, [vitest, ...settings, ...files, ...flags], join(repo, folder))
}

function runnerKit(names) {
  const folder = join(here, "runner")
  const tests = readdirSync(folder).filter((file) => file.endsWith(".test.mjs"))
  const chosen = names.length > 0 ? names.map((name) => `${name}.test.mjs`) : tests
  const flags = ["--test", "--test-force-exit", "--test-timeout=120000", "--test-concurrency=3"]
  return start(process.execPath, [...flags, ...chosen.map((file) => join(folder, file))], here)
}

function fileFor(only, name) {
  return name.includes("/") ? name : `${only}${name}`
}

function isFlag(options, at) {
  return options[at].startsWith("-") || options[at - 1] === "-t"
}

function start(command, words, cwd) {
  const scratch = mkdtempSync(join(tmpdir(), "blood-kit-"))
  const env = {
    ...environment(),
    BLOOD_KIT: kit,
    BLOOD_KIT_SCRATCH: scratch,
    BLOOD_KIT_SKIPS: skips ? "1" : ""
  }
  const { status } = spawnSync(command, words, { cwd, stdio: "inherit", env })
  rmSync(scratch, { recursive: true, force: true })
  return status ?? 1
}

function environment() {
  const chosen = Object.entries(PROGRAMS).map(([variable, file]) => [
    variable,
    process.env[variable] ??
      join(programs, `${file}-dev${process.platform === "win32" ? ".exe" : ""}`)
  ])
  return { ...process.env, ...Object.fromEntries(chosen) }
}

function explain() {
  console.error(
    `Say which kit to run: runner, compare, ${Object.keys(KITS).join(", ")}. See README.md in this folder.`
  )
  return 1
}

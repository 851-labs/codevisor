import { execFileSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { rootCertificates } from "node:tls"

import { ensureBlood } from "../../../packages/devtools/src/blood-artifact.ts"
import { updateKey } from "../../../scripts/release/blood-app/update-key.mjs"
import { writeLaunchers } from "./launchers.mjs"
import { writeNotices } from "./notices.mjs"
import { stagePageTool } from "./pages.mjs"
import { stagePlugins } from "./plugins.mjs"
import { reportingChannel } from "./reporting.mjs"
import { smokeTest } from "./smoke.mjs"

const PROGRAMS = { "codevisor-server": "bin", "codevisor-runner": "libexec" }
const server = resolve(import.meta.dirname, "..")
const repo = resolve(server, "../..")

const [version, folder, target = `${process.platform}-${process.arch}`] = process.argv.slice(2)
if (version === undefined || folder === undefined) {
  throw new Error("usage: node release/stage.mjs <version> <runtime-dir> [target]")
}
await stage(resolve(folder))

async function stage(root) {
  checkTarget()
  rmSync(root, { recursive: true, force: true })
  for (const name of ["bin", "libexec"]) mkdirSync(join(root, name), { recursive: true })

  stageHelpers(root)
  stagePrograms(root)
  if (process.env.CODEVISOR_UPDATE_GUARD === "1") stageGuard(root)
  const inputs = await stagePlugins(repo, root)
  if (process.platform === "linux") inputs.push(...stagePageTool(repo, server, root))
  const { tool } = await ensureBlood("server")
  await writeNotices({ repo, server, root, inputs, toolchain: dirname(tool) })
  writeLaunchers(root)
  writeBuild(root)
  await smokeTest(root, version)
}

function checkTarget() {
  const host = `${process.platform}-${process.arch}`
  if (target !== host) throw new Error(`Build ${target} on a ${target} machine, not on ${host}`)
}

function stagePrograms(root) {
  const programs = builtPrograms() ?? buildPrograms()
  for (const [name, program] of Object.entries(programs)) {
    addProgram(join(root, PROGRAMS[name], name), program)
  }
}

function stageGuard(root) {
  const program = join(root, "libexec/codevisor-update")
  run(process.execPath, [join(repo, "scripts/release/blood-app/build-updater.mjs"), program])
}

function builtPrograms() {
  const { CODEVISOR_BLOOD_SERVER, CODEVISOR_BLOOD_RUNNER } = process.env
  if (!CODEVISOR_BLOOD_SERVER || !CODEVISOR_BLOOD_RUNNER) return undefined
  return { "codevisor-server": CODEVISOR_BLOOD_SERVER, "codevisor-runner": CODEVISOR_BLOOD_RUNNER }
}

function buildPrograms() {
  const names = Object.keys(PROGRAMS)
  run(process.execPath, [join(server, "dev.mjs"), "programs", "--release", ...names])
  return Object.fromEntries(names.map((name) => [name, join(repo, "tmp/blood-server/bin", name)]))
}

function stageHelpers(root) {
  addProgram(join(root, "bin/node"), nodeProgram())
  checkNodeStandsAlone(root)
  addProgram(join(root, "bin/ffmpeg"), videoTool())
  cpSync(join(repo, "packages/terminal/resources"), join(root, "terminal"), { recursive: true })
  if (process.platform === "linux") writeCertificates(root)
  run(process.execPath, [join(repo, "scripts/release/installed-oauth-clients.mjs"), root])
}

function writeCertificates(root) {
  writeFileSync(join(root, "certificates.pem"), `${rootCertificates.join("\n")}\n`)
}

function addProgram(file, source) {
  copyFileSync(source, file)
  chmodSync(file, 0o755)
}

function nodeProgram() {
  const program = process.env.CODEVISOR_RELEASE_NODE ?? process.execPath
  const found = versionOf(program)
  const major = readFileSync(join(repo, ".node-version"), "utf8").trim().split(".")[0]
  if (!found.startsWith(`v${major}.`)) throw new Error(`Bundle Node ${major}, not ${found}`)
  return program
}

function checkNodeStandsAlone(root) {
  try {
    versionOf(join(root, "bin/node"))
  } catch {
    throw new Error(
      "This Node needs files from its own installation. Set CODEVISOR_RELEASE_NODE to the node program from nodejs.org."
    )
  }
}

function versionOf(program) {
  return execFileSync(program, ["--version"], { encoding: "utf8", stdio: "pipe" }).trim()
}

function videoTool() {
  const load = createRequire(join(repo, "packages/files/package.json"))
  const tool = load("ffmpeg-static")
  if (typeof tool !== "string" || !existsSync(tool)) throw new Error("ffmpeg-static is missing")
  return tool
}

function writeBuild(root) {
  const build = {
    version,
    buildNumber: Number(process.env.CODEVISOR_BUILD_NUMBER ?? process.env.GITHUB_RUN_NUMBER ?? 1),
    sourceRevision: process.env.CODEVISOR_SOURCE_REVISION ?? process.env.GITHUB_SHA ?? "unknown",
    target,
    updateKey: updateKey(process.env)
  }
  build.reportingChannel = reportingChannel(build, process.env)
  writeFileSync(join(root, "VERSION"), `${version}\n`)
  writeFileSync(join(root, "TARGET"), `${target}\n`)
  writeFileSync(join(root, "BUILD.json"), `${JSON.stringify(build)}\n`)
}

function run(program, words) {
  execFileSync(program, words, { cwd: repo, stdio: "inherit" })
}

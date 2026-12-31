import { spawnSync } from "node:child_process"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { ensureBlood } from "../../packages/devtools/src/blood-artifact.ts"
import { bloodPace, queueThisScript } from "../../packages/devtools/src/cpu-queue.ts"
import { ghosttyLibrary } from "./native/ghostty.mjs"
import { netLibrary } from "./native/net.mjs"
import { quickjsSources } from "./native/quickjs.mjs"

await queueThisScript({ pace: bloodPace(process.argv.slice(2)) })

const cwd = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(cwd, "../..")
const output = join(repo, "tmp/blood-server")
const { tool, environment: blooded } = await ensureBlood("server")

const PROGRAMS = {
  "codevisor-server": "server.app.main",
  "codevisor-runner": "server.runner.main",
  "codevisor-tooldesk": "server.tooldesk.main",
  "codevisor-desk": "server.desk.main"
}

const [command = "test", ...given] = process.argv.slice(2)
const environment = await environmentFor(command)
run(["pkg", "fetch"], "ignore")
if (command === "programs") buildPrograms(given)
else blood([command, ...given])

function buildPrograms(options) {
  const isRelease = options.includes("--release")
  const names = options.filter((option) => !option.startsWith("--"))
  for (const name of names.length > 0 ? names : Object.keys(PROGRAMS)) buildProgram(name, isRelease)
}

function buildProgram(name, isRelease) {
  const entry = PROGRAMS[name]
  if (entry === undefined) throw new Error(`Unknown program ${name}`)
  const program = isRelease ? name : `${name}-dev`
  const file = join(output, "bin", process.platform === "win32" ? `${program}.exe` : program)
  blood(["build", entry, ...(isRelease ? [] : ["--dev"]), "-o", file])
}

function blood(words) {
  run(["--frozen", ...words], "inherit")
}

function run(words, spoken) {
  const child = spawnSync(tool, words, {
    cwd,
    stdio: ["inherit", spoken, "inherit"],
    env: environment
  })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}

async function environmentFor(name) {
  if (name === "check") return { ...process.env, ...blooded }
  return nativeEnvironment()
}

async function nativeEnvironment() {
  if (process.platform === "win32") {
    const { windowsEnvironment } = await import("./native/windows/library.mjs")
    return windowsEnvironment(repo, output, blooded)
  }
  const { nativeLibrary } = await import("./native/library.mjs")
  const ghostty = await ghosttyLibrary(repo, output)
  const net = netLibrary(repo, output)
  const quickjs = await quickjsSources(output)
  const native = await nativeLibrary({ cwd, repo, output, ghostty, net, quickjs })
  const libraries = [native, ghostty, net, process.env.LIBRARY_PATH]
  return { ...process.env, ...blooded, LIBRARY_PATH: libraries.filter(Boolean).join(":") }
}

import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { delay, waitForExit } from "../../packages/devtools/src/child-processes.ts"
import { developmentLayout } from "../../packages/devtools/src/dev-layout.ts"
import { tours } from "./scenes.mjs"
import { serveMachine } from "./server.mjs"
import { openStage } from "./stage.mjs"
import { appVersion, latestAppVersion, machines } from "./world.mjs"

const readyTimeoutSeconds = 90
const settleMilliseconds = 2500
const stepMilliseconds = 2000

const { values: options, positionals: wanted } = parseArgs({
  allowPositionals: true,
  options: {
    output: { type: "string", default: "tmp/reference/pictures" },
    appearance: { type: "string", default: "all" },
    scale: { type: "string", default: "1" },
    app: { type: "string" },
    tree: { type: "boolean", default: false },
    help: { type: "boolean", default: false }
  }
})
const root = await realpath(fileURLToPath(new URL("../..", import.meta.url)))

if (options.help) {
  console.log(`Usage: bun scripts/reference/capture.mjs [NAME...] [--appearance light|dark|all] [--output FOLDER] [--scale 1|2] [--app PATH] [--tree]

Takes pictures of the Swift Mac app on made-up data. Build it first with bun run build:macos,
or give the app that another Mac built with --app.
Its window stays behind all others and never takes the keyboard.

Tours, each with its pictures:
${Object.entries(tours)
  .map(([name, tour]) => `  ${name}: ${Object.keys(tour.shots).join(", ")}`)
  .join("\n")}`)
  process.exit(0)
}

const shotNames = new Set(Object.values(tours).flatMap((tour) => Object.keys(tour.shots)))
const unknown = wanted.filter((name) => tours[name] === undefined && !shotNames.has(name))
if (unknown.length > 0) throw new Error(`There is no tour or picture called ${unknown.join(", ")}`)

const isWanted = (tourName, shotName) =>
  wanted.length === 0 || wanted.includes(tourName) || wanted.includes(shotName)
const appearances = options.appearance === "all" ? ["light", "dark"] : [options.appearance]
const output = resolve(root, options.output)
await mkdir(output, { recursive: true })
const stage = await openStage(root)
try {
  for (const appearance of appearances) {
    for (const name of Object.keys(tours)) await takeTour(name, appearance)
  }
} finally {
  await stage.close()
}

async function takeTour(name, appearance) {
  const tour = tours[name]
  const shots = Object.entries(tour.shots)
  const last = shots.findLastIndex(([shot]) => isWanted(name, shot))
  if (last < 0) return

  const scratch = await mkdtemp(join(tmpdir(), "codevisor-reference-"))
  const missing = join(scratch, "missing.log")
  const world = machines.map((machine) => ({ ...machine, ...tour.machines?.[machine.deviceId] }))
  const servers = world.map((machine) => serveMachine(machine, missing))
  const app = await launch(tour, appearance, world, servers, scratch)
  try {
    await waitUntilReady(join(scratch, "ready"), app)
    await delay(settleMilliseconds)
    for (const [shot, steps] of shots.slice(0, last + 1)) {
      await take(app, tour, steps)
      if (isWanted(name, shot)) await picture(app, tour, `${shot}-${appearance}`)
    }
    await reportMissing(missing)
  } finally {
    app.kill("SIGTERM")
    await waitForExit(app)
    for (const server of servers) server.stop(true)
    await rm(scratch, { recursive: true, force: true })
  }
}

async function take(app, tour, steps) {
  for (const step of steps) {
    await stage.run(app.pid, step)
    await delay(stepMilliseconds)
  }
}

async function picture(app, tour, name) {
  const file = join(output, `${name}.png`)
  await stage.picture(app.pid, file, options.scale, tour.window)
  console.log(file)
  if (options.tree) await writeFile(join(output, `${name}.txt`), await stage.tree(app.pid))
}

async function launch(tour, appearance, world, servers, scratch) {
  const configuration = join(scratch, "run.json")
  const home = join(scratch, "home")
  await mkdir(home)
  const [width, height] = tour.size ?? [1280, 820]
  await writeFile(
    configuration,
    JSON.stringify({
      machines: world.map(({ deviceId, name, icon, os, online }, index) => ({
        deviceId,
        name,
        icon,
        os,
        online,
        url: `http://127.0.0.1:${servers[index].port}`
      })),
      preferences: tour.preferences ?? {},
      appearance,
      width,
      height,
      readyFile: join(scratch, "ready"),
      appVersion,
      latestAppVersion,
      completedOnboarding: tour.completedOnboarding ?? true
    })
  )
  return spawn(
    join(builtApp(), "Contents/MacOS/Codevisor"),
    [
      "-AppleLanguages",
      "(en)",
      "-AppleLocale",
      "en_US@hours=h23",
      "-ApplePersistenceIgnoreState",
      "YES",
      "-AppleReduceDesktopTinting",
      "YES",
      "--use-mock-keychain"
    ],
    {
      env: {
        ...process.env,
        CFFIXED_USER_HOME: home,
        CODEVISOR_REFERENCE: configuration,
        CODEVISOR_DEV_PORT: String(servers[0].port)
      },
      stdio: ["ignore", "ignore", "inherit"]
    }
  )
}

function builtApp() {
  if (options.app !== undefined) return options.app
  return join(developmentLayout(root).build.macos.derivedData, "Build/Products/Debug/Codevisor.app")
}

async function waitUntilReady(file, app) {
  for (let waited = 0; waited < readyTimeoutSeconds * 10; waited++) {
    if (app.exitCode !== null) throw new Error(`The app ended with ${app.exitCode}`)
    const isReady = await stat(file).then(
      () => true,
      () => false
    )
    if (isReady) return
    await delay(100)
  }
  throw new Error("The app's window did not appear")
}

async function reportMissing(file) {
  const lines = await readFile(file, "utf8").catch(() => "")
  const requests = [...new Set(lines.split("\n").filter(Boolean))]
  if (requests.length > 0) console.log(`No answer for:\n  ${requests.join("\n  ")}`)
}

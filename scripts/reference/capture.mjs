import { execFile, spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { parseArgs, promisify } from "node:util"

import { delay, waitForExit } from "../../packages/devtools/src/child-processes.ts"
import { developmentLayout } from "../../packages/devtools/src/dev-layout.ts"
import { tours } from "./scenes.mjs"
import { interruptSessions, serveMachine } from "./server.mjs"
import { openStage } from "./stage.mjs"
import { appVersion, latestAppVersion, machines, started } from "./world.mjs"

const bundleId = "com.851labs.Codevisor.Reference"
const run = promisify(execFile)
const readyTimeoutSeconds = 90
const streamRecoveryMilliseconds = 3000
const settleMilliseconds = 2500
const stepMilliseconds = 3000
const lostMilliseconds = 12_000
const visibleTimeoutMilliseconds = 45_000

const { values: options, positionals: wanted } = parseArgs({
  allowPositionals: true,
  options: {
    output: { type: "string", default: "tmp/reference/pictures" },
    appearance: { type: "string", default: "all" },
    scale: { type: "string", default: "1" },
    app: { type: "string" },
    tree: { type: "boolean", default: false },
    inactive: { type: "boolean", default: false },
    desktop: { type: "string", default: "gray" },
    help: { type: "boolean", default: false }
  }
})
const root = await realpath(fileURLToPath(new URL("../..", import.meta.url)))

if (options.help) {
  console.log(`Usage: bun scripts/reference/capture.mjs [NAME...] [--appearance light|dark|all] [--output FOLDER] [--scale 1|2] [--app PATH] [--tree] [--inactive] [--desktop gray|colorful]

Takes pictures of the Swift Mac app on made-up data. Build it first with bun run build:macos,
or give the app that another Mac built with --app.
Its window stays behind all others and never takes the keyboard.
--inactive shows it as somebody sees it who works in another app. --desktop colorful puts a colorful picture behind it,
and leaves the tint that macOS takes from the desktop.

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
const stage = await openStage(root, options.desktop)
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
  const bundle = await ownCopy(join(scratch, "Codevisor.app"))
  const missing = join(scratch, "missing.log")
  const world = machines.map((machine) => ({
    ...machine,
    appearance,
    fleet: tour.fleet,
    ...tour.machines?.[machine.deviceId]
  }))
  const servers = world.map((machine) => serveMachine(machine, missing))
  for (const [index, machine] of world.entries()) {
    if (machine.panes)
      machine.previewURL = "http://127.0.0.1:" + servers[index].port + "/reference/browser"
  }
  const expectedUpdates =
    !tour.device && tour.window !== "second" && world.every((machine) => machine.online)
      ? 7
      : undefined
  const app = await launch(bundle, tour, appearance, world, servers, scratch, expectedUpdates)
  try {
    await waitUntilReady(join(scratch, "ready"), app)
    if (expectedUpdates) {
      const report = await readFile(join(scratch, "ready.updates"), "utf8").catch((error) => {
        if (error.code !== "ENOENT") throw error
        throw new Error("Rebuild the Swift app to check reference updates", { cause: error })
      })
      if (!report.startsWith(expectedUpdates + " updates available\n"))
        throw new Error("Reference update check failed: " + report)
    }
    await delay(settleMilliseconds)
    for (const [shot, steps] of shots.slice(0, last + 1)) {
      if (tour.independent && !isWanted(name, shot)) continue
      await take(app, servers, world, steps)
      if (!isWanted(name, shot)) continue
      const checked = join(scratch, "ready.checked")
      await rm(checked, { force: true })
      await stage.run(app.pid, ["say", "check"])
      await waitUntilReady(checked, app)
      await picture(app, tour, `${shot}-${appearance}`)
    }
    await reportMissing(missing)
  } finally {
    app.kill("SIGTERM")
    await waitForExit(app)
    for (const server of servers) server.stop(true)
    await rm(scratch, { recursive: true, force: true })
    await forgetPreferences()
  }
}

async function take(app, servers, world, steps) {
  for (const step of steps) {
    if (step[0] === "cut") await cutOff(step[1], servers, world)
    else if (step[0] === "interrupt")
      interruptSessions(world.find((machine) => machine.deviceId === step[1]))
    else if (step[0] === "await") {
      const deadline = Date.now() + visibleTimeoutMilliseconds
      while (!(await stage.tree(app.pid)).includes(step[1])) {
        if (Date.now() >= deadline) throw new Error("Not visible: " + step[1])
        await delay(500)
      }
    } else await stage.run(app.pid, step)
    await delay(stepMilliseconds)
  }
}

async function cutOff(deviceId, servers, world) {
  await servers[world.findIndex((machine) => machine.deviceId === deviceId)].stop(true)
  await delay(lostMilliseconds)
}

async function picture(app, tour, name) {
  const file = join(output, `${name}.png`)
  const capture = () => stage.picture(app.pid, file, options.scale, tour.window)
  try {
    await capture()
  } catch (error) {
    if (!error.stderr?.includes("SCStreamErrorDomain Code=-3811")) throw error
    await delay(streamRecoveryMilliseconds)
    await capture()
  }
  console.log(file)
  if (options.tree) await writeFile(join(output, `${name}.txt`), await stage.tree(app.pid))
}

async function launch(bundle, tour, appearance, world, servers, scratch, expectedUpdates) {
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
      device: tour.device,
      localMachine: tour.window === "second",
      preferences: tour.preferences ?? {},
      appearance,
      width,
      height,
      readyFile: join(scratch, "ready"),
      referenceTime: started,
      hoverTitles: tour.hoverTitles,
      expectedUpdates,
      appVersion,
      latestAppVersion,
      completedOnboarding: tour.completedOnboarding ?? true,
      isInactive: options.inactive,
      keepsDesktopTint: options.desktop === "colorful"
    })
  )
  return spawn(
    join(bundle, "Contents/MacOS/Codevisor"),
    [
      "-AppleLanguages",
      "(en)",
      "-AppleLocale",
      "en_US@hours=h23",
      "-ApplePersistenceIgnoreState",
      "YES",
      "--use-mock-keychain"
    ],
    {
      env: {
        ...process.env,
        ...(tour.previewPermissions && { XCODE_RUNNING_FOR_PREVIEWS: "1" }),
        CFFIXED_USER_HOME: home,
        CODEVISOR_REFERENCE: configuration,
        CODEVISOR_DEV_PORT: String(servers[0].port)
      },
      stdio: ["ignore", "ignore", "inherit"]
    }
  )
}

async function ownCopy(bundle) {
  await run("/bin/cp", ["-Rc", builtApp(), bundle])
  const information = join(bundle, "Contents/Info.plist")
  await run("/usr/bin/plutil", ["-replace", "CFBundleIdentifier", "-string", bundleId, information])
  return bundle
}

async function forgetPreferences() {
  await run("/usr/bin/defaults", ["delete", bundleId]).catch(() => undefined)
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

import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { alpha, defaultProfile, developmentBundle } from "./dev-bundle.mjs"
import { buildEnvironment, developmentCloud, softwareRendering } from "./dev-config.mjs"
import { frameBinary, renderFrame } from "./dev-frame.mjs"
import { localBuild, localEnvironment, validateLocalOptions } from "./dev-local.mjs"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(cwd, "../..")
const [command = "run", ...args] = process.argv.slice(2)
if (command === "run" || command === "run-ui") await launch()
else if (command === "frame") {
  renderFrame(args, developmentServer(), cwd, binaryPath(false), buildUi)
} else if (command === "test-ui") {
  const packages = [
    "codevisor-desktop",
    "desktop-ui",
    "desktop-chat",
    "desktop-browser",
    "desktop-transcript",
    "desktop-inspector"
  ]
  run(
    "cargo",
    [
      "test",
      "--locked",
      "--all-features",
      "--bins",
      "--lib",
      ...packages.flatMap((name) => ["-p", name]),
      ...args
    ],
    buildEnvironment(process.env)
  )
} else if (command === "bundle") await bundle()
else if (command === "run-package") {
  const { packageLaunch } = await import("./dev-package.mjs")
  const { executable, env } = packageLaunch(args)
  run(executable, [], env, process.cwd())
} else if (command === "package")
  run(
    process.execPath,
    [join(cwd, "packaging/package.mjs"), ...args],
    buildEnvironment(process.env),
    process.cwd()
  )
else run("cargo", [command, ...args], buildEnvironment(process.env))

function run(program, parameters, env = process.env, directory = cwd) {
  const result = spawnSync(program, parameters, { cwd: directory, stdio: "inherit", env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

async function launch() {
  const { values } = parseArgs({
    args,
    options: {
      server: { type: "string" },
      connect: { type: "boolean" },
      welcome: { type: "boolean" },
      "local-server": { type: "boolean" },
      "software-rendering": { type: "boolean" },
      "live-layout": { type: "boolean" },
      "no-build": { type: "boolean" },
      profile: { type: "string" },
      release: { type: "boolean" },
      features: { type: "string" }
    }
  })
  validateLocalOptions(values)
  if (command === "run-ui") {
    if (values.release || values.features !== undefined)
      throw new Error("run-ui shares the debug features of frame. Choose run for custom builds.")
    values["live-layout"] = true
  }
  if (values["live-layout"] && values.release)
    throw new Error("--live-layout requires a debug build.")
  if (values.welcome && (values.server || values.connect)) {
    throw new Error("Choose one of --welcome, --connect or --server.")
  }
  const product = developmentBinary(values)
  if (values["local-server"]) {
    if (!values["no-build"]) await prepareLocalServer()
    const environment = localEnvironment(repo, process.env)
    configureRendering(values, environment)
    return startDesktop(product, environment, true)
  }
  const server = values.server ?? process.env.CODEVISOR_DESKTOP_SERVER ?? ""
  const environment = { ...process.env }
  delete environment.CODEVISOR_DESKTOP_LOCAL_NODE
  const record = developmentServer()
  const dev = record?.origin
  if (record) {
    environment.CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN = record.origin
    environment.CODEVISOR_DESKTOP_DEVELOPMENT_BOOT = JSON.stringify(record)
  } else {
    delete environment.CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN
    delete environment.CODEVISOR_DESKTOP_DEVELOPMENT_BOOT
  }
  const localCloud = dev && developmentCloud(repo)
  environment.CODEVISOR_DESKTOP_CLOUD ??= localCloud ?? ""
  if (localCloud) environment.CODEVISOR_DESKTOP_DEVELOPMENT_CLOUD = localCloud
  else delete environment.CODEVISOR_DESKTOP_DEVELOPMENT_CLOUD
  const anchor = join(repo, "tmp/net/ca.pem")
  if (localCloud && environment.CODEVISOR_DESKTOP_CLOUD === localCloud && existsSync(anchor)) {
    environment.CODEVISOR_NET_CA_FILE ??= anchor
  }
  configureRendering(values, environment)
  let profile = defaultProfile(repo)
  if (values.profile) profile = resolve(process.cwd(), values.profile)
  environment.CODEVISOR_DESKTOP_DATA = profile
  environment.CODEVISOR_DESKTOP_WORKTREE = basename(repo) || "Development"
  environment.CODEVISOR_DESKTOP_REPO = repo
  configureConnection(values, environment, server, dev)
  await startDesktop(product, environment)
}

async function prepareLocalServer() {
  const missing = localBuild(repo)
  if (missing.net) {
    const { ensureNodeAddon } = await import("../../packages/devtools/src/net-artifact.ts")
    await ensureNodeAddon(repo)
  }
  if (missing.server)
    run("bun", ["run", "--cwd", join(repo, "apps/server"), "build"], process.env, repo)
  if (missing.windows)
    run(process.execPath, [join(repo, "scripts/build-windows-helpers.mjs")], process.env, repo)
}

function buildUi() {
  return build(false, "ui-frames,relay,screen,voice")
}

function developmentBinary(values) {
  if (command === "run-ui")
    return frameBinary(binaryPath(false), values["no-build"] ? undefined : buildUi)
  if (values["no-build"] && values.features) {
    throw new Error("Build your selected features first, then relaunch with --no-build alone.")
  }
  if (!values["no-build"]) return build(values.release, values.features)
  return binaryPath(values.release)
}

function configureRendering(values, environment) {
  delete environment.CODEVISOR_DESKTOP_LIVE_LAYOUT
  if (values["live-layout"])
    environment.CODEVISOR_DESKTOP_LIVE_LAYOUT = join(cwd, "dimensions.json")
  if (!values["software-rendering"]) return
  if (process.platform !== "linux") throw new Error("--software-rendering requires Linux")
  Object.assign(environment, softwareRendering(environment))
}

async function startDesktop(product, environment, local = false) {
  if (!existsSync(product))
    throw new Error("No matching desktop binary found. Run without --no-build first.")

  let executable = product
  const parameters = []
  if (process.platform === "darwin") {
    const appBundle = developmentBundle(
      repo,
      environment.CODEVISOR_DESKTOP_DATA,
      environment.CODEVISOR_DESKTOP_CLOUD
    )
    environment.CODEVISOR_DESKTOP_CALLBACK = appBundle.scheme
    if (local) appBundle.launch.localNode = environment.CODEVISOR_DESKTOP_LOCAL_NODE
    const { stageMacApp } = await import("./dev-stage.mjs")
    executable = stageMacApp(join(cwd, ".artifacts"), product, appBundle, { sign: true })
    parameters.push("--codevisor-desktop-development")
  }
  if (local) parameters.push("--codevisor-desktop-local-server")
  console.log("Rust desktop executable", executable)
  console.log("Profile", environment.CODEVISOR_DESKTOP_DATA)
  run(executable, parameters, environment)
}

function configureConnection(values, environment, server, dev) {
  if (values.welcome) environment.CODEVISOR_DESKTOP_WELCOME = "1"
  else delete environment.CODEVISOR_DESKTOP_WELCOME
  if (values.connect || values.welcome) {
    if (values.connect) environment.CODEVISOR_DESKTOP_PICK_SERVER = "1"
    else delete environment.CODEVISOR_DESKTOP_PICK_SERVER
    delete environment.CODEVISOR_DESKTOP_SERVER
    delete environment.CODEVISOR_DESKTOP_TOKEN
  } else if (server) {
    environment.CODEVISOR_DESKTOP_SERVER = server
    if (values.server && server !== process.env.CODEVISOR_DESKTOP_SERVER) {
      delete environment.CODEVISOR_DESKTOP_TOKEN
    }
  } else {
    delete environment.CODEVISOR_DESKTOP_TOKEN
    if (dev) environment.CODEVISOR_DESKTOP_SERVER = dev
  }
}

function build(release, features) {
  const options = ["build", "--locked", "-p", "codevisor-desktop"]
  if (features) options.push("--features", features)
  if (release) options.push("--release")
  run("cargo", options, buildEnvironment(process.env))
  return binaryPath(release)
}

function binaryPath(release) {
  const target = resolve(cwd, process.env.CARGO_TARGET_DIR ?? "target")
  const binary = process.platform === "win32" ? "codevisor-desktop.exe" : "codevisor-desktop"
  return join(target, release ? "release" : "debug", binary)
}

function developmentServer() {
  const file = join(repo, "tmp/.codevisor/data/server-port.json")
  if (!existsSync(file)) return undefined
  try {
    const { port, pid, bootId } = JSON.parse(readFileSync(file, "utf8"))
    if (typeof bootId !== "string" || !bootId.trim()) return undefined
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
    if (!Number.isSafeInteger(pid) || pid < 1) return undefined
    process.kill(pid, 0)
    return { origin: "http://127.0.0.1:" + port, pid, bootId }
  } catch {
    return undefined
  }
}

async function bundle() {
  const { stageMacApp, stageResources } = await import("./dev-stage.mjs")
  const binary = build(
    true,
    parseArgs({ args, options: { features: { type: "string" } } }).values.features
  )
  if (process.platform === "darwin") {
    console.log(stageMacApp(join(cwd, ".artifacts"), binary, alpha))
    return
  }
  const dir = join(cwd, ".artifacts", process.platform + "-" + process.arch)
  mkdirSync(dir, { recursive: true })
  stageResources(dir, process.platform)
  copyFileSync(binary, join(dir, basename(binary)))
  console.log(dir)
}

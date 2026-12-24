import { spawnSync } from "node:child_process"
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { alpha, defaultProfile, developmentBundle } from "./dev-bundle.mjs"
import { buildEnvironment, developmentCloud, softwareRendering } from "./dev-config.mjs"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(cwd, "../..")
const [command = "run", ...args] = process.argv.slice(2)
if (command === "run") await launch()
else if (command === "bundle") await bundle()
else if (command === "package")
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
      "software-rendering": { type: "boolean" },
      "no-build": { type: "boolean" },
      profile: { type: "string" },
      release: { type: "boolean" },
      features: { type: "string" }
    }
  })
  if (values.welcome && (values.server || values.connect)) {
    throw new Error("Choose one of --welcome, --connect or --server.")
  }
  const server = values.server ?? process.env.CODEVISOR_DESKTOP_SERVER ?? ""
  const environment = { ...process.env }
  const product = developmentBinary(values)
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
  if (values["software-rendering"]) {
    if (process.platform !== "linux") throw new Error("--software-rendering requires Linux")
    Object.assign(environment, softwareRendering(environment))
  }
  let profile = defaultProfile(repo)
  if (values.profile) profile = resolve(process.cwd(), values.profile)
  environment.CODEVISOR_DESKTOP_DATA = profile
  environment.CODEVISOR_DESKTOP_WORKTREE = basename(repo) || "Development"
  environment.CODEVISOR_DESKTOP_REPO = repo
  configureConnection(values, environment, server, dev)
  await startDesktop(product, environment)
}

function developmentBinary(values) {
  if (values["no-build"] && values.features) {
    throw new Error("Build your selected features first, then relaunch with --no-build alone.")
  }
  if (!values["no-build"]) return build(values.release, values.features)
  return binaryPath(values.release)
}

async function startDesktop(product, environment) {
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
    executable = await macApp(product, appBundle)
    parameters.push("--codevisor-desktop-development")
  }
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

async function includeDesktopResources(root, identity) {
  const { desktopResources } = await import("./packaging/resources.mjs")
  for (const [relative, contents] of desktopResources(process.platform, identity)) {
    const path = join(root, relative)
    mkdirSync(dirname(path), { recursive: true })
    replaceMetadata(path, contents)
  }
}

async function macApp(binary, { name, identifier, scheme, launch: metadata }) {
  const artifacts = join(cwd, ".artifacts")
  const app = join(artifacts, name + ".app", "Contents")
  const executable = join(app, "MacOS", name)
  mkdirSync(join(app, "MacOS"), { recursive: true })
  await includeDesktopResources(dirname(app), { name, identifier, scheme })
  const staged = executable + "." + process.pid
  copyFileSync(binary, staged, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
  if (metadata) replaceMetadata(join(artifacts, identifier + ".json"), JSON.stringify(metadata))
  renameSync(staged, executable)
  return executable
}

function replaceMetadata(path, data) {
  const staged = path + "." + process.pid
  writeFileSync(staged, data, { flag: "wx" })
  renameSync(staged, path)
}

async function bundle() {
  const binary = build(
    true,
    parseArgs({ args, options: { features: { type: "string" } } }).values.features
  )
  if (process.platform === "darwin") {
    console.log(await macApp(binary, alpha))
    return
  }
  const dir = join(cwd, ".artifacts", process.platform + "-" + process.arch)
  mkdirSync(dir, { recursive: true })
  await includeDesktopResources(dir)
  copyFileSync(binary, join(dir, basename(binary)))
  console.log(dir)
}

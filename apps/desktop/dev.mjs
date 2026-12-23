import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, copyFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { developmentCloud, macInfoPlist } from "./dev-config.mjs"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(cwd, "../..")
const [command = "run", ...args] = process.argv.slice(2)
if (command === "run") launch()
else if (command === "bundle") bundle()
else run("cargo", [command, ...args])

function run(program, parameters, env = process.env) {
  const result = spawnSync(program, parameters, { cwd, stdio: "inherit", env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function launch() {
  const { values } = parseArgs({
    args,
    options: {
      server: { type: "string" },
      connect: { type: "boolean" },
      "software-rendering": { type: "boolean" },
      "no-build": { type: "boolean" },
      profile: { type: "string" },
      release: { type: "boolean" },
      features: { type: "string" }
    }
  })
  const server = values.server ?? process.env.CODEVISOR_DESKTOP_SERVER ?? ""
  const environment = { ...process.env }
  const dev = developmentServer()
  const localCloud = dev && developmentCloud(repo)
  environment.CODEVISOR_DESKTOP_CLOUD ??= localCloud ?? ""
  const anchor = join(repo, "tmp/net/ca.pem")
  if (localCloud && environment.CODEVISOR_DESKTOP_CLOUD === localCloud && existsSync(anchor)) {
    environment.CODEVISOR_NET_CA_FILE ??= anchor
  }
  const identity = createHash("sha256").update(repo).digest("hex").slice(0, 12)
  if (values["software-rendering"]) {
    if (process.platform !== "linux") throw new Error("--software-rendering requires Linux")
    environment.VK_DRIVER_FILES = "/dev/null"
    environment.VK_ICD_FILENAMES = "/dev/null"
    environment.LIBGL_ALWAYS_SOFTWARE = "1"
  }
  const instance = basename(repo) || "Development"
  const name = "Codevisor Rust (" + instance.replace(/[^\w .-]/g, "_") + ")"
  if (values["no-build"] && values.features) {
    throw new Error("Build your selected features first, then relaunch with --no-build alone.")
  }
  const product = values["no-build"]
    ? binaryPath(values.release)
    : build(values.release, values.features)
  if (!existsSync(product))
    throw new Error("No matching desktop binary found. Run without --no-build first.")
  let executable = product
  if (process.platform === "darwin") {
    const scheme =
      "codevisor-dev-" +
      createHash("sha256")
        .update("rust:" + repo)
        .digest("hex")
        .slice(0, 10)
    environment.CODEVISOR_DESKTOP_CALLBACK = scheme
    executable = macApp(product, name, "com.851labs.Codevisor.Rust.Development." + identity, scheme)
  }
  environment.CODEVISOR_DESKTOP_DATA = values.profile
    ? resolve(process.cwd(), values.profile)
    : join(repo, "tmp/desktop", identity)
  environment.CODEVISOR_DESKTOP_WORKTREE = instance
  if (values.connect) {
    environment.CODEVISOR_DESKTOP_PICK_SERVER = "1"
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
  console.log("Rust desktop executable", executable)
  console.log("Profile", environment.CODEVISOR_DESKTOP_DATA)
  run(executable, [], environment)
}

function build(release, features) {
  const options = ["build", "--locked", "-p", "codevisor-desktop"]
  if (features) options.push("--features", features)
  if (release) options.push("--release")
  run("cargo", options)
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
    const { port, pid } = JSON.parse(readFileSync(file, "utf8"))
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
    if (!Number.isSafeInteger(pid) || pid < 1) return undefined
    process.kill(pid, 0)
    return "http://127.0.0.1:" + port
  } catch {
    return undefined
  }
}

function macApp(binary, name, identifier, scheme = "codevisor-dev-d45f39c0ae") {
  const app = join(cwd, ".artifacts", name + ".app", "Contents")
  const executable = join(app, "MacOS", name)
  mkdirSync(join(app, "MacOS"), { recursive: true })
  writeFileSync(join(app, "Info.plist"), macInfoPlist(name, identifier, scheme))
  copyFileSync(binary, executable)
  return executable
}

function bundle() {
  const binary = build(
    true,
    parseArgs({ args, options: { features: { type: "string" } } }).values.features
  )
  if (process.platform === "darwin") {
    console.log(macApp(binary, "Codevisor Rust Alpha", "com.851labs.Codevisor.Rust.Alpha"))
    return
  }
  const dir = join(cwd, ".artifacts", process.platform + "-" + process.arch)
  mkdirSync(dir, { recursive: true })
  copyFileSync(binary, join(dir, basename(binary)))
  console.log(dir)
}

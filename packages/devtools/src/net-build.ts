import { copyFile, mkdir, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"

import { runWithProgress } from "./build-progress.ts"
import {
  cargoEnvironment,
  hostTarget,
  netArtifactsRoot,
  netNativeRoot,
  netRoot,
  readNetLock,
  rustToolchain
} from "./net-artifact.ts"

type Environment = Readonly<Record<string, string | undefined>>

const windowsTriple = "x86_64-pc-windows-msvc"
const windowsEnv = (env: NodeJS.ProcessEnv) => ({
  ...env,
  CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS: "-Ctarget-feature=+crt-static"
})

export async function buildNodeAddon(
  repoRoot: string,
  target: string,
  environment: Environment = process.env
): Promise<void> {
  const library = await compileNodeAddon(repoRoot, target, environment)
  await installAtomically(library, join(netNativeRoot(repoRoot), target, "codevisor_net.node"))
}

export async function buildSwiftFramework(
  repoRoot: string,
  environment: Environment = process.env
): Promise<void> {
  const destination = join(netNativeRoot(repoRoot), "apple")
  const staging = `${destination}.staging`
  await rm(staging, { recursive: true, force: true })
  await runWithProgress("bash", [join(repoRoot, "scripts", "build-net-swift.sh"), staging], {
    cwd: netRoot(repoRoot),
    env: await cargoEnvironment(repoRoot, environment)
  })
  await rm(destination, { recursive: true, force: true })
  await rename(staging, destination)
}

export function linuxContainerBuild(options: {
  readonly target: string
  readonly netRoot: string
  readonly cargoHome: string
  readonly rust: string
}): Array<string> {
  return [
    "run",
    "--rm",
    "--cpus",
    "4",
    "--memory",
    "6g",
    "--volume",
    `${options.netRoot}:/src`,
    "--volume",
    `${options.cargoHome}:/cargo-home`,
    "--env",
    "CARGO_HOME=/cargo-home",
    "--workdir",
    "/src",
    `rust:${options.rust}-bookworm`,
    "cargo",
    "build",
    "--release",
    "--locked",
    "-p",
    "codevisor-net-node",
    "--target-dir",
    `/src/target/${options.target}`
  ]
}

async function compileNodeAddon(
  repoRoot: string,
  target: string,
  environment: Environment
): Promise<string> {
  if (target === "win32-x64") return compileForWindows(repoRoot, environment)
  if (target === hostTarget()) return compileForHost(repoRoot, environment)
  if (target.startsWith("linux-")) return compileInLinuxContainer(repoRoot, target, environment)

  throw new Error(`can't build the codevisor-net addon for ${target} on ${hostTarget()}`)
}

async function compileForWindows(repoRoot: string, environment: Environment): Promise<string> {
  const cwd = netRoot(repoRoot)
  const env = windowsEnv(await cargoEnvironment(repoRoot, environment))
  const build = process.platform === "win32" ? ["build"] : ["xwin", "build"]
  await runWithProgress(
    "cargo",
    [...build, "--release", "--locked", "-p", "codevisor-net-node", "--target", windowsTriple],
    { cwd, env },
    "Compiling the Node addon for Windows"
  )
  return join(cwd, "target", windowsTriple, "release", "codevisor_net_node.dll")
}

export function rosettaTriple(
  platform: string = process.platform,
  arch: string = process.arch
): string | undefined {
  return platform === "darwin" && arch === "x64" ? "x86_64-apple-darwin" : undefined
}

async function compileForHost(repoRoot: string, environment: Environment): Promise<string> {
  const args = ["--release", "--locked", "-p", "codevisor-net-node"]
  const env = await cargoEnvironment(repoRoot, environment)
  const cwd = netRoot(repoRoot)
  const phase = `Compiling the Node addon for ${hostTarget()}`
  if (process.platform !== "linux") {
    const triple = rosettaTriple()
    const target = triple === undefined ? [] : ["--target", triple]
    await runWithProgress("cargo", ["build", ...args, ...target], { cwd, env }, phase)
    return join(cwd, "target", triple ?? "", "release", "libcodevisor_net_node.dylib")
  }

  const lock = await readNetLock(repoRoot)
  const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`
  await runWithProgress(
    "cargo",
    ["zigbuild", ...args, "--target", `${triple}.${lock.linuxGlibc}`],
    { cwd, env },
    phase
  )
  return join(cwd, "target", triple, "release", "libcodevisor_net_node.so")
}

async function compileInLinuxContainer(
  repoRoot: string,
  target: string,
  environment: Environment
): Promise<string> {
  const cargoHome = join(netArtifactsRoot(environment), "linux-cargo-home")
  await mkdir(cargoHome, { recursive: true })
  const engine = environment.CODEVISOR_CONTAINER_ENGINE === "apple" ? "container" : "docker"
  await runWithProgress(
    engine,
    linuxContainerBuild({
      target,
      netRoot: netRoot(repoRoot),
      cargoHome,
      rust: await rustToolchain(repoRoot)
    }),
    {},
    `Compiling the Node addon for ${target} in a container`
  )
  return join(netRoot(repoRoot), "target", target, "release", "libcodevisor_net_node.so")
}

async function installAtomically(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(source, `${destination}.tmp`)
  await rename(`${destination}.tmp`, destination)
}

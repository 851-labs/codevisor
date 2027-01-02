import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, win32 } from "node:path"

import { searchPath } from "@codevisor/processes/commands"

import type { HarnessDefinition, ProviderEnvironment } from "./types.js"

export const locateExecutableOnPath = (name: string, env: NodeJS.ProcessEnv): string | undefined =>
  executablePaths(name, env).next().value

export function* executablePaths(
  name: string,
  env: NodeJS.ProcessEnv
): Generator<string, undefined> {
  if (process.platform === "win32") {
    yield* windowsPaths(name, env)
    return
  }
  if (name.startsWith("/") || name.startsWith("~/")) {
    if (name.startsWith("~/") && env.HOME === undefined) return
    const candidate = name.startsWith("~/") ? env.HOME + name.slice(1) : name
    if (!isOutsideTrial(candidate, env) && executable(candidate)) yield candidate
    return
  }
  for (const directory of searchPath(env, process.platform)) {
    const candidate = join(directory, name)
    if (executable(candidate)) yield candidate
  }
}

const isOutsideTrial = (path: string, env: NodeJS.ProcessEnv): boolean =>
  env.CODEVISOR_DEV_EXACT_PATH === "1" &&
  !(env.HOME && path.startsWith(`${env.HOME}/`)) &&
  !searchPath(env, process.platform).includes(dirname(path))

export const harnessInvocation = (
  command: string,
  args: ReadonlyArray<string>,
  platform: NodeJS.Platform = process.platform
): [string, string[]] => {
  if (
    platform === "win32" &&
    (/\.(?:mjs|cjs|js)$/i.test(command) ||
      (win32.isAbsolute(command) && win32.extname(command) === ""))
  ) {
    return [process.execPath, [command, ...args]]
  }
  return [command, [...args]]
}

export const windowsShimTarget = (shim: string, script: string): string | undefined => {
  const wrapper = /"(?:%dp0%|%~dp0)[\\/]([^"\r\n]+)"\s+%\*/i.exec(script)?.[1]
  const npm =
    /(?:NPM|NPX)_CLI_JS=%~dp0[\\/](node_modules[\\/]npm[\\/]bin[\\/]np[mx]-cli.js)"/i.exec(
      script
    )?.[1]
  const target = wrapper ?? npm
  if (!target || target.includes("%") || win32.parse(target).root) return undefined
  return win32.join(win32.dirname(shim), target)
}

const executable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

const windowsTarget = (candidate: string): string | undefined => {
  if (!executable(candidate)) return undefined
  if (!/\.cmd$/i.test(candidate)) return candidate
  try {
    if (statSync(candidate).size > 64 * 1024) return undefined
    const script = readFileSync(candidate, "utf8")
    const target = windowsShimTarget(candidate, script) ?? vendorShimTarget(candidate, script)
    return target !== undefined && executable(target) ? target : undefined
  } catch {
    return undefined
  }
}

const vendorShimTarget = (shim: string, script: string): string | undefined => {
  const name = win32.basename(shim).toLowerCase()
  const directory = win32.dirname(shim)
  if (name === "cursor-agent.cmd" && script.includes('"%SCRIPT_DIR%\\cursor-agent.ps1" %*')) {
    const versions = win32.join(directory, "versions")
    return readdirSync(versions)
      .filter((entry) => /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/i.test(entry))
      .toSorted((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .map((entry) => win32.join(versions, entry, "index.js"))
      .find(executable)
  }
  if (name !== "muse.cmd" || !script.includes("%~dp0.muse-launcher.ps1")) return undefined
  const version = readFileSync(win32.join(directory, ".muse-version"), "utf8").trim()
  if (!/^[a-z0-9._+-]+$/i.test(version)) return undefined
  return win32.join(directory, `muse-bin-${version}.exe`)
}

function* windowsPaths(name: string, env: NodeJS.ProcessEnv): Generator<string, undefined> {
  const home = env.HOME ?? env.USERPROFILE
  let path = name
  const local = "%LOCALAPPDATA%/"
  if (name.startsWith(local)) {
    const root = env.LOCALAPPDATA
    if (!root || !win32.isAbsolute(root)) return
    path = win32.join(root, name.slice(local.length))
  }
  if (/^~[\\/]/.test(name)) {
    if (!home) return
    path = win32.join(home, name.slice(2))
  }
  if (path.startsWith("/")) return
  const candidates = win32.isAbsolute(path)
    ? [path]
    : searchPath(env, "win32").map((dir) => win32.join(dir, path))
  const suffixes = (env.PATHEXT ?? ".EXE;.COM;.CMD")
    .split(";")
    .filter((part) => /^\.(exe|com|cmd)$/i.test(part))
  for (const candidate of candidates) {
    if (win32.extname(candidate) !== "") {
      const exact = windowsTarget(candidate)
      if (exact !== undefined) yield exact
    }
    for (const suffix of suffixes) {
      const found = windowsTarget(candidate + suffix)
      if (found !== undefined) yield found
    }
  }
}

export const locateHarnessBinary = (
  definition: HarnessDefinition,
  environment: Pick<ProviderEnvironment, "env" | "locateExecutable">
): string | undefined => {
  for (const candidate of [...definition.detectBinaries, ...(definition.fallbackPaths ?? [])]) {
    const located = environment.locateExecutable(candidate, environment.env)
    if (located !== undefined) return located
  }
  return undefined
}

import { execFile } from "node:child_process"
import { accessSync, constants, readdirSync } from "node:fs"
import { homedir as osHomedir, userInfo } from "node:os"
import { win32 } from "node:path"

import { searchPath } from "@codevisor/processes/commands"

export interface ShellEnvOptions {
  readonly base?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homedir?: string
  readonly runShell?: (
    shell: string,
    args: ReadonlyArray<string>,
    timeoutMs: number,
    env: NodeJS.ProcessEnv,
    cwd?: string
  ) => Promise<string>
  readonly timeoutMs?: number
  readonly cwd?: string
  readonly userShell?: () => string | undefined
  readonly executableExists?: (path: string) => boolean
  readonly listDirectory?: (path: string) => ReadonlyArray<string>
}

export const fallbackPathDirectories = (home: string): ReadonlyArray<string> => [
  `${home}/.local/bin`,
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
  "/snap/bin",
  `${home}/.volta/bin`,
  `${home}/.asdf/shims`,
  `${home}/.bun/bin`,
  `${home}/.cargo/bin`,
  `${home}/.deno/bin`,
  `${home}/.npm-global/bin`,
  `${home}/.nix-profile/bin`,
  "/nix/var/nix/profiles/default/bin"
]

const listDirectoryOrEmpty = (path: string): ReadonlyArray<string> => {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

export const nvmBinDirectories = (
  home: string,
  listDirectory: (path: string) => ReadonlyArray<string> = listDirectoryOrEmpty
): ReadonlyArray<string> => {
  const root = `${home}/.nvm/versions/node`
  const versions = listDirectory(root).flatMap((name) => {
    const match = name.match(/^v(\d+)\.(\d+)\.(\d+)$/)
    if (match === null) return []
    return [{ name, parts: [Number(match[1]), Number(match[2]), Number(match[3])] as const }]
  })
  versions.sort(
    (a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]
  )
  const newest = versions[0]
  return newest === undefined ? [] : [`${root}/${newest.name}/bin`]
}

const executableExistsSync = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/* v8 ignore start */
const userShellFromPasswd = (): string | undefined => {
  try {
    const shell = userInfo().shell
    return shell === null || shell === "" ? undefined : shell
  } catch {
    return undefined
  }
}
/* v8 ignore stop */

export const runShellCommand = (
  shell: string,
  args: ReadonlyArray<string>,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
  cwd?: string
): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    execFile(shell, [...args], { cwd, env, timeout: timeoutMs }, (error, stdout) => {
      if (error === null) {
        resolve(stdout)
      } else {
        reject(error)
      }
    })
  })

const pathFromEnvOutput = (output: string): string | undefined => {
  let path: string | undefined
  for (const line of output.split("\n")) {
    if (line.startsWith("PATH=")) {
      path = line.slice("PATH=".length)
    }
  }
  return path
}

const splitPath = (path: string | undefined): ReadonlyArray<string> =>
  (path ?? "").split(":").filter((directory) => directory.length > 0)

const mergedPath = (groups: ReadonlyArray<ReadonlyArray<string>>): string => {
  const directories: string[] = []
  for (const group of groups) {
    for (const directory of group) {
      if (!directories.includes(directory)) {
        directories.push(directory)
      }
    }
  }
  return directories.join(":")
}

const chooseShell = (
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  userShell: () => string | undefined,
  executableExists: (path: string) => boolean
): string | undefined => {
  const platformDefault = platform === "darwin" ? "/bin/zsh" : "/bin/bash"
  const candidates = [base.SHELL, userShell(), platformDefault, "/bin/sh"]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== "" && executableExists(candidate)) {
      return candidate
    }
  }
  return undefined
}

export const resolveShellEnv = async (
  options: ShellEnvOptions = {}
): Promise<NodeJS.ProcessEnv> => {
  const base = options.base ?? process.env
  const platform = options.platform ?? process.platform
  if (platform === "win32") {
    const home = base.HOME || base.USERPROFILE || options.homedir || osHomedir()
    const directories = searchPath(base, "win32")
    const prefix = base.npm_config_prefix ?? base.NPM_CONFIG_PREFIX
    const fallbacks = [
      ...(prefix && win32.isAbsolute(prefix) ? [prefix] : []),
      win32.join(base.APPDATA || win32.join(home, "AppData", "Roaming"), "npm"),
      win32.join(home, ".local", "bin")
    ]
    for (const path of fallbacks) {
      if (!directories.some((entry) => entry.toLowerCase() === path.toLowerCase()))
        directories.push(path)
    }
    const normalized = { ...base }
    delete normalized.Path
    delete normalized.path
    return { ...normalized, HOME: home, PATH: directories.join(win32.delimiter) }
  }
  const home = base.HOME || options.homedir || osHomedir() || userInfo().homedir
  const env = { ...base, HOME: home }
  if (base.CODEVISOR_DEV_EXACT_PATH === "1") return env
  const runShell = options.runShell ?? runShellCommand
  const timeoutMs = options.timeoutMs ?? 5000
  const shell = chooseShell(
    base,
    platform,
    options.userShell ?? userShellFromPasswd,
    options.executableExists ?? executableExistsSync
  )
  let probed: ReadonlyArray<string> = []
  if (shell !== undefined) {
    try {
      const output = await runShell(shell, ["-ilc", "/usr/bin/env"], timeoutMs, env, options.cwd)
      probed = splitPath(pathFromEnvOutput(output))
    } catch {}
  }
  return {
    ...env,
    PATH: mergedPath([
      probed,
      splitPath(base.PATH),
      fallbackPathDirectories(home),
      nvmBinDirectories(home, options.listDirectory)
    ])
  }
}

export const makeShellEnvCache = (resolve: () => Promise<NodeJS.ProcessEnv>) => {
  let latest: Promise<NodeJS.ProcessEnv> | undefined
  const refresh = () => (latest = resolve())
  return { refresh, current: () => latest ?? refresh() }
}

const DIRECTORY_ENV_MAX_AGE_MS = 10 * 60_000
const DIRECTORY_ENV_LIMIT = 200

interface DirectoryEnvEntry {
  readonly env: Promise<NodeJS.ProcessEnv>
  readonly resolvedAt: number
  revalidating: boolean
}

export interface DirectoryShellEnvCacheOptions {
  readonly fallback?: () => Promise<NodeJS.ProcessEnv>
  readonly maxAgeMs?: number
  readonly limit?: number
  readonly now?: () => number
}

export const makeDirectoryShellEnvCache = (
  resolve: (directory: string) => Promise<NodeJS.ProcessEnv>,
  options: DirectoryShellEnvCacheOptions = {}
) => {
  const maxAgeMs = options.maxAgeMs ?? DIRECTORY_ENV_MAX_AGE_MS
  const limit = options.limit ?? DIRECTORY_ENV_LIMIT
  const now = options.now ?? Date.now
  const entries = new Map<string, DirectoryEnvEntry>()

  const store = (
    directory: string,
    env: Promise<NodeJS.ProcessEnv>,
    resolvedAt = now()
  ): DirectoryEnvEntry => {
    const entry = { env, resolvedAt, revalidating: false }
    entries.delete(directory)
    entries.set(directory, entry)
    for (const oldest of entries.keys()) {
      if (entries.size <= limit) break
      entries.delete(oldest)
    }
    return entry
  }

  const load = (directory: string): Promise<NodeJS.ProcessEnv> => {
    const entry = store(directory, resolve(directory))
    entry.env.catch(() => {
      if (entries.get(directory) === entry) entries.delete(directory)
    })
    return entry.env
  }

  const revalidate = (directory: string, entry: DirectoryEnvEntry): void => {
    entry.revalidating = true
    resolve(directory).then(
      (env) => {
        if (entries.get(directory) === entry) store(directory, Promise.resolve(env))
      },
      () => {
        entry.revalidating = false
      }
    )
  }

  return {
    current: (directory: string): Promise<NodeJS.ProcessEnv> => {
      const entry = entries.get(directory)
      if (entry === undefined && options.fallback !== undefined) {
        const placeholder = store(directory, options.fallback(), Number.NEGATIVE_INFINITY)
        revalidate(directory, placeholder)
        return placeholder.env
      }
      if (entry === undefined) return load(directory)
      if (!entry.revalidating && now() - entry.resolvedAt >= maxAgeMs) revalidate(directory, entry)
      return entry.env
    },
    clear: (): void => entries.clear()
  }
}

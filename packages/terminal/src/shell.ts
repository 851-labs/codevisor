import { accessSync, constants } from "node:fs"
import { userInfo } from "node:os"
import { fileURLToPath } from "node:url"

import { windowsPowerShell } from "@codevisor/processes/commands"

import type { TerminalManagerConfig } from "./types.js"

export const GHOSTTY_TERM = "xterm-ghostty"
export const PORTABLE_TERM = "xterm-256color"
export const BUNDLED_GHOSTTY_TERMINFO_DIRECTORY = fileURLToPath(
  new URL("../resources/terminfo", import.meta.url)
)

const executableExists = (path: string): boolean => {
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

export const resolveDefaultShell = (
  config: TerminalManagerConfig,
  env: NodeJS.ProcessEnv
): string => {
  if (config.defaultShell !== undefined) return config.defaultShell
  if ((config.platform ?? process.platform) === "win32") return windowsPowerShell(env)

  const canExecute = config.executableExists ?? executableExists
  const candidates = [env.SHELL, (config.userShell ?? userShellFromPasswd)()]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== "" && canExecute(candidate)) {
      return candidate
    }
  }
  return "/bin/sh"
}

export const resolveUserId = (config: TerminalManagerConfig): number | undefined =>
  config.userId ?? process.getuid?.()

export const resolveTerminalName = (platform: NodeJS.Platform): string =>
  platform === "darwin" ? GHOSTTY_TERM : PORTABLE_TERM

export const withDefaultLocale = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv =>
  platform !== "darwin" || env.LC_ALL || env.LC_CTYPE || env.LANG
    ? env
    : { ...env, LANG: "en_US.UTF-8" }

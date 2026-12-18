import { posix, win32 } from "node:path"
import { fileURLToPath } from "node:url"

export const windowsProcessHelper = fileURLToPath(
  new URL("../dist/codevisor-processes.exe", import.meta.url)
)

export const searchPath = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] => {
  if (platform !== "win32") return (env.PATH ?? "").split(posix.delimiter).filter(Boolean)

  return (env.PATH ?? env.Path ?? env.path ?? "")
    .split(win32.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean)
}

const systemDirectory = (env: NodeJS.ProcessEnv): string =>
  win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows", "System32")

export const windowsPowerShell = (env: NodeJS.ProcessEnv): string =>
  win32.join(systemDirectory(env), "WindowsPowerShell", "v1.0", "powershell.exe")

export const tarExecutable =
  process.platform === "win32" ? win32.join(systemDirectory(process.env), "tar.exe") : "tar"

export const commandShell = (env: NodeJS.ProcessEnv): string => {
  if (process.platform === "win32") return windowsPowerShell(env)
  return env.SHELL || "/bin/sh"
}

export const shellInvocation = (shell: string, command: string): [string, string[]] => {
  if (process.platform !== "win32") return [shell, ["-lc", command]]
  const source = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" + command
  return [windowsProcessHelper, ["--shell", shell, source]]
}

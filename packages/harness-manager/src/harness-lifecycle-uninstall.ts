import { realpathSync, existsSync } from "node:fs"
import { join, dirname, win32 } from "node:path"

import { locateExecutableOnPath } from "@codevisor/agent-runtime"
import type { Harness } from "@codevisor/api"
import { detectBrewPackage } from "@codevisor/updater"

import type { HarnessLifecycleCore } from "./harness-lifecycle-core.js"
import type { HarnessOperationRunner } from "./harness-lifecycle-execution.js"
import { run, windowsHarnessCommand } from "./harness-lifecycle-support.js"

type UninstallPlan =
  | { available: false; detail: string }
  | {
      available: true
      target: string
      command: string
      extraEnv?: Readonly<Record<string, string>>
    }

class UninstallUnavailable extends Error {}

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

export const makeHarnessUninstall = (
  core: HarnessLifecycleCore,
  runner: HarnessOperationRunner
) => {
  const resolvePlan = async (id: string): Promise<UninstallPlan> =>
    planFor(
      id,
      (await run(core.config.agents.discoverHarnesses)).find((item) => item.id === id)
    )

  const planFor = async (id: string, harness: Harness | undefined): Promise<UninstallPlan> => {
    const definition = core.definitionOrThrow(id)
    const path = harness?.readiness.path
    if (path === undefined || harness?.readiness.state !== "ready") {
      return { available: false, detail: "Not installed" }
    }
    const resolve = core.config.realpath ?? realpathSync
    let target: string
    try {
      target = resolve(path)
    } catch {
      return { available: false, detail: "Installation not found" }
    }
    const env = await core.resolveEnv()
    const commandFor = (
      tool: string,
      args: string[],
      extraEnv?: Readonly<Record<string, string>>
    ): UninstallPlan => {
      const executable = locateExecutableOnPath(tool, env)
      return executable === undefined
        ? { available: false, detail: `${tool} is required to uninstall this installation` }
        : {
            available: true,
            command:
              process.platform === "win32"
                ? windowsHarnessCommand(executable, args)
                : [executable, ...args].map(quote).join(" "),
            target,
            ...(extraEnv === undefined ? {} : { extraEnv })
          }
    }
    const brew = detectBrewPackage(path, { realpath: resolve })
    if (brew !== undefined) {
      const base = brew.formula.split("@")[0]
      const owned = definition.installMethods?.some(
        (method) => method.kind === "brew" && method.formula?.split("@")[0] === base
      )
      if (owned)
        return commandFor("brew", ["uninstall", ...(brew.cask ? ["--cask"] : []), brew.formula])
    }
    const normalized = process.platform === "win32" ? target.replaceAll("\\", "/") : target
    for (const method of definition.installMethods ?? []) {
      if (method.kind === "npm" && method.packageName !== undefined) {
        const prefix = npmGlobalPrefix(normalized, method.packageName, env)
        if (prefix !== undefined)
          return commandFor("npm", [
            "uninstall",
            "--global",
            "--ignore-scripts",
            "--prefix",
            prefix,
            method.packageName
          ])
      }
      if (method.kind === "uv" && method.packageName !== undefined) {
        const marker = `/uv/tools/${method.packageName}/`
        const index = normalized.indexOf(marker)
        if (index >= 0)
          return commandFor("uv", ["tool", "uninstall", method.packageName], {
            UV_TOOL_DIR: target.slice(0, index) + "/uv/tools"
          })
      }
    }
    if (process.platform === "win32" && id === "codex") {
      const plan = windowsCodexUninstall(path, target, env, resolve)
      if (plan) return { available: true, target, ...plan }
    }
    const home = core.config.home ?? env.HOME
    if (id === "codex" && home !== undefined) {
      const root = join(env.CODEX_HOME ?? join(home, ".codex"), "packages/standalone")
      const bin = join(env.CODEX_INSTALL_DIR ?? join(home, ".local/bin"), "codex")
      if (path === bin && target.startsWith(`${root}/releases/`) && resolve(root) === root) {
        const links = [path]
        const companion = join(dirname(path), "codex-code-mode-host")
        if (
          (core.config.pathExists ?? existsSync)(companion) &&
          resolve(companion).startsWith(`${root}/releases/`)
        ) {
          links.push(companion)
        }
        return {
          available: true,
          target,
          command: `/bin/rm -f -- ${links.map(quote).join(" ")} && /bin/rm -rf -- ${quote(root)}`
        }
      }
    }
    if (id === "claude-code" && home !== undefined && path === join(home, ".local/bin/claude")) {
      const versions = join(home, ".local/share/claude")
      if (target.startsWith(`${versions}/versions/`) && resolve(versions) === versions) {
        return {
          available: true,
          target,
          command: `/bin/rm -f -- ${quote(path)} && /bin/rm -rf -- ${quote(versions)}`
        }
      }
    }
    return {
      available: false,
      detail: target.includes(".app/")
        ? "Included with a desktop app. Disable this harness or uninstall the app separately."
        : "Uninstall this installation with its original installer."
    }
  }

  const recordFailure = (id: string, cause: unknown): void => {
    core.setOperation(id, {
      phase: "failed",
      failedPhase: "uninstalling",
      error: cause instanceof Error ? cause.message : String(cause)
    })
  }

  const release = (id: string): void => {
    core.uninstallRequests.delete(id)
    for (const listener of core.gateListeners) listener(id)
  }
  return {
    canUninstall: async (harness: Harness): Promise<boolean> =>
      (await planFor(harness.id, harness)).available,
    beginUninstall: async (id: string): Promise<void> => {
      if ((core.busyCounts.get(id) ?? 0) > 0)
        throw new Error("Finish or stop active chats before uninstalling")
      const phase = core.operations.get(id)?.phase
      if (core.uninstallRequests.has(id) || (phase !== undefined && phase !== "failed")) {
        throw new Error("Another operation is in progress")
      }
      core.uninstallRequests.add(id)
      try {
        const plan = await resolvePlan(id)
        if (!plan.available) throw new UninstallUnavailable(plan.detail)
        const target = plan.target
        await runner.runOperation({
          harnessId: id,
          phase: "uninstalling",
          command: plan.command,
          ...(plan.extraEnv === undefined ? {} : { extraEnv: plan.extraEnv }),
          verify: async () => {
            if ((core.config.pathExists ?? existsSync)(target))
              throw new Error("The installation is still present")
          },
          onSettled: () => release(id)
        })
      } catch (cause) {
        if (!(cause instanceof UninstallUnavailable)) recordFailure(id, cause)
        release(id)
        throw cause
      }
    }
  }
}

export const windowsCodexUninstall = (
  path: string,
  target: string,
  env: NodeJS.ProcessEnv,
  resolve: (path: string) => string
) => {
  if (!env.LOCALAPPDATA || !env.USERPROFILE) return undefined
  const root = win32.join(
    env.CODEX_HOME ?? win32.join(env.USERPROFILE, ".codex"),
    "packages/standalone"
  )
  const bin = win32.join(env.LOCALAPPDATA, "Programs/OpenAI/Codex/bin")
  if (win32.relative(bin, path).toLowerCase() !== "codex.exe") return undefined
  const installed = win32.relative(root, target)
  if (!/^releases\\[^\\]+\\bin\\codex\.exe$/i.test(installed)) return undefined
  if (!win32.isAbsolute(root) || win32.relative(root, resolve(root))) return undefined
  return {
    extraEnv: { CODEVISOR_CODEX_BIN: bin, CODEVISOR_CODEX_STANDALONE: root },
    command: String.raw`$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($env:CODEVISOR_CODEX_STANDALONE)
$bin = Get-Item -LiteralPath $env:CODEVISOR_CODEX_BIN -Force
$current = Get-Item -LiteralPath (Join-Path $root 'current') -Force
if ($bin.LinkType -ne 'Junction' -or $current.LinkType -ne 'Junction' -or
    $bin.Target[0] -ne (Join-Path $root 'current\bin')) { throw 'Unrecognized Codex installation' }
[IO.Directory]::Delete($bin.FullName)
[IO.Directory]::Delete($current.FullName)
[IO.Directory]::Delete($root, $true)`
  }
}

export const npmGlobalPrefix = (
  target: string,
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string | undefined => {
  if (platform !== "win32") {
    const index = target.indexOf(`/lib/node_modules/${name}/`)
    return index > 0 ? target.slice(0, index) : undefined
  }
  const prefix =
    env.npm_config_prefix ??
    env.NPM_CONFIG_PREFIX ??
    (env.APPDATA && win32.join(env.APPDATA, "npm"))
  if (!prefix) return undefined
  const root = win32.join(prefix, "node_modules", name)
  const relative = win32.relative(root, target)
  if (!relative || relative.startsWith("..") || win32.isAbsolute(relative)) return undefined
  return prefix
}

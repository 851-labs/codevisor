import type { HarnessDefinition, HarnessInstallMethodSpec } from "./types.js"
import { windowsInstallers } from "./windows-harness-install.js"

const windowsLaunchEnvironment: Partial<Record<string, Record<string, string>>> = {
  blackbox: { BLACKBOX_CLI_NO_RELAUNCH: "true" },
  vtcode: { VT_ACP_ENABLED: "1", VT_ACP_ZED_ENABLED: "1" }
}

export const harnessForWindows = (definition: HarnessDefinition): HarnessDefinition => {
  const { installHint: _hint, installMethods, ...base } = definition
  const env = windowsLaunchEnvironment[base.id]
  const harness =
    env && base.launch?.kind === "executable"
      ? { ...base, launch: { ...base.launch, env: { ...base.launch.env, ...env } } }
      : base
  if (harness.id === "openhands") {
    return {
      ...harness,
      disabledReason: "OpenHands requires WSL. Run Codevisor Server inside WSL."
    }
  }
  if (harness.id === "construct") {
    return { ...harness, disabledReason: "Construct only provides macOS and Linux builds." }
  }
  const installer = windowsInstallers[harness.id]
  if (installer !== undefined) {
    const { command, executable, interactive } = installer
    const alternatives =
      harness.id === "codex" ? installMethods?.filter(({ kind }) => kind === "npm") : undefined
    return {
      ...harness,
      fallbackPaths: [...new Set([...(harness.fallbackPaths ?? []), executable])],
      installHint: command,
      ...(interactive
        ? {}
        : { installMethods: [{ kind: "curl", command }, ...(alternatives ?? [])] })
    }
  }
  const methods: ReadonlyArray<HarnessInstallMethodSpec> | undefined =
    harness.id === "blackbox"
      ? [{ kind: "npm", packageName: "@blackbox_ai/blackbox-cli" }]
      : installMethods?.filter(({ kind }) => kind === "npm" || kind === "uv")
  const first = methods?.[0]
  if (methods === undefined || first === undefined) return harness
  return { ...harness, installMethods: methods, installHint: installCommand(first, "win32") }
}

export const installCommand = (
  spec: HarnessInstallMethodSpec,
  platform: NodeJS.Platform = process.platform
): string => {
  switch (spec.kind) {
    case "brew":
      return `brew install ${spec.cask === true ? "--cask " : ""}${spec.formula ?? ""}`.trim()
    case "npm":
      return npmInstall(spec, platform, "")
    case "uv":
      return `uv tool install ${spec.packageName ?? ""}${spec.python === undefined ? "" : ` --python ${spec.python}`}`.trim()
    default:
      return spec.command ?? ""
  }
}

export const upgradeCommand = (
  spec: HarnessInstallMethodSpec,
  platform: NodeJS.Platform = process.platform
): string => {
  switch (spec.kind) {
    case "brew":
      return `brew upgrade ${spec.cask === true ? "--cask " : ""}${spec.formula ?? ""}`.trim()
    case "npm":
      return npmInstall(spec, platform, "@latest")
    case "uv":
      return `uv tool upgrade ${spec.packageName ?? ""}`.trim()
    default:
      return spec.command ?? ""
  }
}

const npmInstall = (
  spec: HarnessInstallMethodSpec,
  platform: NodeJS.Platform,
  suffix: string
): string => {
  const command = platform === "win32" ? "npm.cmd" : "npm"
  const packages = [spec.packageName, ...(spec.additionalPackages ?? [])]
    .filter(Boolean)
    .map((name) => `${name}${suffix}`)
  const install = [
    command,
    "install",
    "-g",
    ...(spec.ignoreScripts === true ? ["--ignore-scripts"] : []),
    ...packages
  ].join(" ")
  if (platform !== "win32" || spec.packageName !== "amp-acp") return install
  return `${install}
if ($LASTEXITCODE -ne 0) { throw 'Amp installation failed' }
amp.cmd --version
if ($LASTEXITCODE -ne 0) { throw 'Amp failed to start. Check the Microsoft Visual C++ x64 runtime at https://aka.ms/vc14/vc_redist.x64.exe' }`
}

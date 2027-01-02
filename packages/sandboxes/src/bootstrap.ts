import {
  SandboxProviderError,
  type SandboxProvider,
  type SandboxReleaseChannel,
  type ExecRequest,
  type ExecResult,
  type MachinePlatform,
  type OutputStream
} from "./provider.js"
import { alphaRelease, stableImageRelease } from "./sandbox-release.js"
import { windowsArchive, windowsInstall, type WindowsArchive } from "./windows-archive.js"
import { joinWindowsServer, startWindowsServer } from "./windows-bootstrap.js"

export { alphaInstallEnvironment, serverArchiveBase, serverManifestUrl } from "./sandbox-release.js"
export { windowsArchive, waitForWindowsInstall, type WindowsArchive } from "./windows-archive.js"
export { SANDBOX_SERVER_PORT } from "./windows-bootstrap.js"

export const DEFAULT_INSTALL_URL = "https://www.codevisor.dev/install.sh"
export const SIGN_IN_MARKER = "::codevisor-stage::signIn"
export const APP_LAUNCHER = "~/.codevisor/open-app"

export interface BootstrapRequest {
  readonly linuxServerVersion?: string | undefined
  readonly releaseChannel?: SandboxReleaseChannel | undefined
  readonly platform?: MachinePlatform | undefined
  readonly inviteCode: string
  readonly machineName: string
  readonly installUrl?: string
  readonly installEnvironment?: Readonly<Record<string, string>>
  readonly serverEnvironment?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly preinstalled?: boolean
}

const bootstrapTimeoutMs = 15 * 60 * 1000
const timeoutExitCode = 124
const outputTailLines = 30
const swapFloorKb = 2 * 1024 * 1024

export const bootstrapMachine = async (
  provider: SandboxProvider,
  providerMachineId: string,
  request: BootstrapRequest,
  onOutput?: (stream: OutputStream, text: string) => void
): Promise<ExecResult> => {
  const windows = request.platform === "win32"
  const release = await resolveSandboxRelease(request)
  if (release.archive) {
    onOutput?.(
      "stdout",
      "Downloading and unpacking Codevisor for Windows and its bundled dependencies.\n"
    )
    await installWindowsMachine(provider, providerMachineId, release.archive, onOutput)
    onOutput?.("stdout", "Starting Codevisor on the Windows desktop.\n")
  }

  const command = windows
    ? joinWindowsServer(request.machineName, request.serverEnvironment, SIGN_IN_MARKER)
    : { script: bootstrapScript({ ...request, ...release }, provider.ephemeralInstallDir) }
  const result = await provider.exec(providerMachineId, {
    ...command,
    stdin: `${request.inviteCode}\n`,
    timeoutMs: request.timeoutMs ?? bootstrapTimeoutMs,
    ...(onOutput === undefined ? {} : { onOutput })
  })
  if (result.exitCode !== 0 && windows)
    throw windowsJoinFailure(provider, result, request.inviteCode)
  if (result.exitCode !== 0) throw bootstrapFailure(provider, result, request.inviteCode)

  return result
}

export interface SandboxRelease {
  readonly managedServer?: true
  readonly runnerArchiveBase?: string
  readonly linuxServerVersion?: string | undefined
  readonly archive?: WindowsArchive
  readonly installEnvironment?: Readonly<Record<string, string>>
}

interface LinuxReleaseOptions {
  readonly linuxImage?: boolean
  readonly runner?: boolean
}

export const resolveSandboxRelease = async (
  request: Pick<
    BootstrapRequest,
    "platform" | "preinstalled" | "releaseChannel" | "installEnvironment" | "installUrl"
  >,
  options: LinuxReleaseOptions = {}
): Promise<SandboxRelease> => {
  if (request.preinstalled) return {}
  const env = request.installEnvironment
  if (request.platform === "win32")
    return { archive: await windowsArchive(env, request.releaseChannel) }
  if (env?.CODEVISOR_SERVER_ARCHIVE_BASE || env?.CODEVISOR_VERSION) return {}
  const publicRelease = !request.installUrl && !env
  const publicImage = publicRelease && options.linuxImage
  const runner = publicRelease && options.runner
  if (request.releaseChannel === "alpha") {
    const release = await alphaRelease()
    if (publicImage) return release
    return {
      ...runnerArchive(release, runner),
      installEnvironment: { ...env, ...release.installEnvironment }
    }
  }
  if (!publicImage && !runner) return {}
  const release = await stableImageRelease()
  if (!release) return {}
  if (!publicImage) return runnerArchive(release, runner)
  return { ...release, installEnvironment: { CODEVISOR_VERSION: release.linuxServerVersion } }
}

const runnerArchive = (release: SandboxRelease, enabled: boolean | undefined) =>
  enabled && release.runnerArchiveBase
    ? {
        runnerArchiveBase: release.runnerArchiveBase,
        ...(release.managedServer && { managedServer: true as const })
      }
    : {}

export const installWindowsMachine = async (
  provider: SandboxProvider,
  id: string,
  archive: WindowsArchive,
  onOutput?: (stream: OutputStream, text: string) => void
): Promise<ExecResult> => {
  const result = await provider.exec(id, {
    ...windowsInstall(archive),
    ...(onOutput === undefined ? {} : { onOutput })
  })
  if (result.exitCode === timeoutExitCode)
    throw new SandboxProviderError(
      provider.definition.id,
      `${provider.definition.displayName} timed out downloading or unpacking Codevisor for Windows. The server has not started yet.`
    )
  if (result.exitCode !== 0) throw bootstrapFailure(provider, result)
  return result
}

type InstallOptions = Pick<
  BootstrapRequest,
  "installUrl" | "installEnvironment" | "preinstalled" | "linuxServerVersion"
>

export const startServerRequest = (
  platform: MachinePlatform | undefined,
  environment?: Readonly<Record<string, string>>,
  ephemeralInstallDir?: string,
  install: InstallOptions = {}
): ExecRequest => {
  if (platform === "win32") return startWindowsServer(environment)
  if (!ephemeralInstallDir) return { script: startServerScript(environment) }

  const binary = shellQuote(ephemeralInstallDir + "/bin/codevisor")
  const script = [
    "set -eu",
    `if [ ! -x ${binary} ]; then`,
    ...installLines(install, ephemeralInstallDir),
    "fi",
    ...serverStartLines(environment),
    ""
  ].join("\n")
  return { script, timeoutMs: bootstrapTimeoutMs }
}

export const bootstrapScript = (request: BootstrapRequest, ephemeralInstallDir?: string): string =>
  [
    "set -eu",
    ...installLines(request, ephemeralInstallDir),
    `printf '%s\\n' ${shellQuote(SIGN_IN_MARKER)}`,
    ...serverStartLines(request.serverEnvironment),
    `as_server "$home/.local/bin/codevisor" auth login --invite - --name ${shellQuote(request.machineName)}`,
    ""
  ].join("\n")

const installLines = (
  request: InstallOptions,
  ephemeralInstallDir?: string
): ReadonlyArray<string> => {
  if (request.preinstalled === true) return []

  const environment = { ...request.installEnvironment }
  if (ephemeralInstallDir) environment.CODEVISOR_INSTALL_DIR = ephemeralInstallDir
  const install = [
    "export CODEVISOR_NO_SETUP=1 CODEVISOR_NO_SERVICE=1 CODEVISOR_INSTALL_SERVER=1",
    "unset SUDO_USER",
    'installer="$(mktemp)"',
    `curl -fsSL ${shellQuote(request.installUrl ?? DEFAULT_INSTALL_URL)} -o "$installer"`,
    `${environmentAssignments(environment)}sh "$installer"`
  ]
  if (!request.linuxServerVersion || ephemeralInstallDir) return [...swapLines, ...install]
  return [
    ...swapLines,
    `if (${linuxRuntimeInstalled(request.linuxServerVersion)}); then`,
    `  echo ${shellQuote(`Using Codevisor ${request.linuxServerVersion} from the sandbox image`)}`,
    "else",
    ...install,
    "fi"
  ]
}

const swapLines: ReadonlyArray<string> = [
  `if [ "$(id -u)" = 0 ] && [ -r /proc/meminfo ] && [ "$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)" -lt ${swapFloorKb} ] && [ -z "$(swapon --noheadings 2>/dev/null)" ]; then`,
  "  { fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo 'Added 2 GB of swap'; } || rm -f /swapfile",
  "fi"
]

export const startServerScript = (serverEnvironment?: Readonly<Record<string, string>>): string =>
  ["set -eu", ...serverStartLines(serverEnvironment), ""].join("\n")

const codevisorHome = "home=$(getent passwd codevisor | cut -d: -f6)"

export const linuxRuntimeInstalled = (version: string): string =>
  [
    `if [ "$(id -u)" = 0 ]; then ${codevisorHome}; else home="$HOME"; fi;`,
    'runtime="$home/.codevisor/server";',
    '[ -n "$home" ] && [ -x "$home/.local/bin/codevisor" ] && [ -x "$runtime/bin/node" ] &&',
    '[ -s "$runtime/main.js" ] && [ -x "$runtime/bin/codevisor-server" ] &&',
    '[ "$home/.local/bin/codevisor" -ef "$runtime/bin/codevisor" ] &&',
    `[ "$(cat "$runtime/VERSION" 2>/dev/null)" = ${shellQuote(version)} ]`
  ].join(" ")

export const serverUserLines: ReadonlyArray<string> = [
  'if [ "$(id -u)" = 0 ]; then',
  codevisorHome,
  '  as_server() { runuser -u codevisor -- env HOME="$home" USER=codevisor "$@"; }',
  "else",
  '  home="$HOME"',
  '  as_server() { env "$@"; }',
  "fi"
]

export const sandboxMark = { CODEVISOR_SANDBOX: "1" }

const serverStartLines = (
  serverEnvironment: Readonly<Record<string, string>> | undefined
): ReadonlyArray<string> => [
  ...serverUserLines,
  `as_server ${environmentAssignments({ ...sandboxMark, ...serverEnvironment })}"$home/.local/bin/codevisor" start </dev/null`,
  `if [ -x "$home/${APP_LAUNCHER.slice(2)}" ]; then "$home/${APP_LAUNCHER.slice(2)}"; fi`
]

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

export const environmentAssignments = (
  environment: Readonly<Record<string, string>> | undefined
): string =>
  Object.entries(environment ?? {})
    .map(([key, value]) => `${key}=${shellQuote(value)} `)
    .join("")

const windowsJoinFailure = (
  provider: SandboxProvider,
  result: ExecResult,
  inviteCode: string
): SandboxProviderError => {
  const { id, displayName } = provider.definition
  const reason =
    result.exitCode === timeoutExitCode
      ? `${displayName} timed out while starting Codevisor on Windows and connecting it to your account.`
      : `Codevisor couldn't start on Windows or connect to your account on ${displayName} (exit ${result.exitCode}).`
  const details = outputTail(result, inviteCode).replace(SIGN_IN_MARKER, "").trim()
  return new SandboxProviderError(id, details ? reason + "\n" + details : reason)
}

const bootstrapFailure = (
  provider: SandboxProvider,
  result: ExecResult,
  inviteCode?: string
): SandboxProviderError =>
  new SandboxProviderError(
    provider.definition.id,
    `Installing Codevisor on the ${provider.definition.displayName} machine failed (exit ${result.exitCode}):\n${outputTail(result, inviteCode)}`
  )

const outputTail = (result: ExecResult, inviteCode?: string): string => {
  const text = `${result.stdout}${result.stderr}`
  const redacted = inviteCode ? text.replaceAll(inviteCode, "[invite]") : text
  return redacted.trimEnd().split("\n").slice(-outputTailLines).join("\n")
}

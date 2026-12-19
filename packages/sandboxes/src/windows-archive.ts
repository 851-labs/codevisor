import type { ExecRequest, SandboxReleaseChannel } from "./provider.js"
import { serverManifestUrl } from "./sandbox-release.js"
import { powerShellValue } from "./windows-exec.js"

const archiveName = "codevisor-server-windows-x64.tar.gz"
const timeoutMs = 30_000
const installTimeoutMs = 15 * 60_000

export interface WindowsArchive {
  readonly url: string
  readonly sha256: string
}

export const windowsArchive = async (
  environment?: Readonly<Record<string, string>>,
  channel: SandboxReleaseChannel = "stable"
): Promise<WindowsArchive> => {
  const url = await archiveUrl(channel, environment?.CODEVISOR_SERVER_ARCHIVE_BASE)
  const checksum = await download(url + ".sha256")
  const sha256 = (await checksum.text()).trim().split(/\s+/)[0]
  if (!sha256 || !/^[a-fA-F0-9]{64}$/.test(sha256))
    throw new Error("The Windows server archive has an invalid checksum.")
  return { url, sha256 }
}

const archiveUrl = async (channel: SandboxReleaseChannel, base?: string): Promise<string> => {
  if (base) return base.replace(/\/+$/, "") + "/" + archiveName
  const manifestUrl = serverManifestUrl(channel)
  const manifest: unknown = await (await download(manifestUrl)).json()
  const target = field(field(manifest, "targets"), "windows-x64")
  const url = field(target, "archiveURL")
  if (typeof url !== "string" || !url.endsWith("/" + archiveName))
    throw new Error(`The ${channel} release doesn't include a Windows x64 server yet.`)
  if (new URL(url).origin !== new URL(manifestUrl).origin)
    throw new Error("The Windows server archive isn't on the Codevisor update server.")
  return url
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

const download = async (url: string): Promise<Response> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok)
    throw new Error(
      "Cannot download the Windows server release information (HTTP " + response.status + ")."
    )
  return response
}

export const windowsRoot = String.raw`$root = Join-Path $env:ProgramData 'CodevisorSandbox'`

export const windowsInstall = (archive: WindowsArchive): ExecRequest => ({
  shell: "powershell",
  timeoutMs: installTimeoutMs,
  script: String.raw`
${windowsRoot}
$archive = [IO.Path]::GetTempFileName()
try {
    & "$env:SystemRoot\System32\curl.exe" --fail --silent --show-error --location --retry 3 --output $archive ${powerShellValue(archive.url)}
    if ($LASTEXITCODE -ne 0) { throw 'Unable to download the Windows server.' }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne ${powerShellValue(archive.sha256)}) {
        throw 'The Windows server archive failed checksum verification.'
    }
    New-Item -ItemType Directory -Path $root | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xzf $archive -C $root
    if ($LASTEXITCODE -ne 0) { throw 'Unable to extract the Windows server.' }
} finally {
    Remove-Item -LiteralPath $archive -Force
}
& (Join-Path $root 'scripts\setup-windows.ps1')
`
})

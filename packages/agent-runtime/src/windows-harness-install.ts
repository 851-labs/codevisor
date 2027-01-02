interface WindowsInstaller {
  readonly command: string
  readonly executable: string
  readonly interactive?: boolean
}

const vendor = (url: string, executable: string, setup = ""): WindowsInstaller => ({
  executable,
  command: `${setup ? setup + "\n" : ""}$ProgressPreference = 'SilentlyContinue'
$installer = curl.exe -qfsSL --proto '=https' '${url}'
if ($LASTEXITCODE -ne 0) { throw 'Installer download failed' }
& ([scriptblock]::Create($installer -join [Environment]::NewLine))`
})

const keptDownload = (id: string, ending: string): string => `\
if ($sha256 -notmatch '^[a-f0-9]{64}$') { throw 'Missing release checksum' }
$kept = Join-Path $env:LOCALAPPDATA 'Codevisor/downloads/${id}'
New-Item -Type Directory -Path $kept -Force | Out-Null
$download = Join-Path $kept "$sha256${ending}"
Get-ChildItem -LiteralPath $kept -File | Where-Object { $_.FullName -ne $download } | Remove-Item -Force
if (!(Test-Path -LiteralPath $download) -or (Get-FileHash -LiteralPath $download).Hash -ne $sha256) {
  curl.exe -qfsSL --proto '=https' -o $download $url
  if ($LASTEXITCODE -ne 0) { throw 'Release download failed' }
  if ((Get-FileHash -LiteralPath $download).Hash -ne $sha256) { throw 'Release checksum mismatch' }
}`

const archive = (id: string, executable: string, release: string, strip = 0): WindowsInstaller => ({
  executable: `%LOCALAPPDATA%/Codevisor/harnesses/${id}/${executable}`,
  command: `$ErrorActionPreference = 'Stop'
${release}
${keptDownload(id, ".zip")}
$dest = Join-Path $env:LOCALAPPDATA 'Codevisor/harnesses/${id}'
$stage = "$dest-$([guid]::NewGuid())"
New-Item -Type Directory -Path $stage -Force | Out-Null
try {
  tar.exe --strip-components=${strip} -xf $download -C $stage
  if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $stage '${executable}') -PathType Leaf)) { throw 'Invalid release archive' }
  if (Test-Path -LiteralPath $dest) { Move-Item -LiteralPath $dest -Destination "$stage.old" }
  try { Move-Item -LiteralPath $stage -Destination $dest }
  catch {
    if (Test-Path -LiteralPath "$stage.old") { Move-Item -LiteralPath "$stage.old" -Destination $dest }
    throw
  }
  if (Test-Path -LiteralPath "$stage.old") { Remove-Item -LiteralPath "$stage.old" -Recurse -Force }
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
Remove-Item -LiteralPath $kept -Recurse -Force
Write-Output "Installed ${id} in $dest"`
})

const WINDOWS_ALLOWS_PACKAGES = `\
$rule = (Get-ItemProperty 'HKLM:/SOFTWARE/Policies/Microsoft/Windows/Installer' -ErrorAction SilentlyContinue).DisableMSI
if ($null -eq $rule) { $rule = [int]((Get-CimInstance Win32_OperatingSystem).ProductType -ne 1) }
$person = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if ($rule -ge 2 -or ($rule -eq 1 -and !$person.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)))`

const kiro: WindowsInstaller = {
  executable: "%LOCALAPPDATA%/Kiro-Cli/kiro-cli.exe",
  command: `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
${WINDOWS_ALLOWS_PACKAGES} {
  throw 'This Windows lets only administrators install packages, as Windows Server does. Install Kiro CLI as an administrator from https://kiro.dev/cli.'
}
$site = 'https://prod.download.cli.kiro.dev/stable'
$package = @((Invoke-RestMethod "$site/latest/manifest.json").packages | Where-Object { $_.os -eq 'windows' -and $_.architecture -eq 'x86_64' -and $_.kind -eq 'msi' -and $_.variant -eq 'full' })
if ($package.Count -ne 1) { throw 'Windows release not found' }
$url = "$site/$($package[0].download)"
$sha256 = $package[0].sha256
${keptDownload("kiro", ".msi")}
$installer = Start-Process msiexec.exe -ArgumentList ('/i "' + $download + '" /quiet /norestart') -Wait -PassThru
if ($installer.ExitCode -notin 0, 3010) { throw "Windows Installer ended with code $($installer.ExitCode)" }
Remove-Item -LiteralPath $kept -Recurse -Force
Write-Output 'Installed Kiro CLI'`
}

const github = (id: string, repo: string, asset: string, executable: string): WindowsInstaller =>
  archive(
    id,
    executable,
    `$release = Invoke-RestMethod 'https://api.github.com/repos/${repo}/releases/latest'
$asset = @($release.assets | Where-Object { $_.name -like '${asset}' })
if ($asset.Count -ne 1) { throw 'Windows release not found' }
$url = $asset[0].browser_download_url
$sha256 = $asset[0].digest -replace '^sha256:', ''`
  )

export const windowsInstallers: Readonly<Partial<Record<string, WindowsInstaller>>> = {
  codex: vendor(
    "https://chatgpt.com/codex/install.ps1",
    "%LOCALAPPDATA%/Programs/OpenAI/Codex/bin/codex.exe",
    "$env:CODEX_NON_INTERACTIVE='1'"
  ),
  "muse-code": vendor("https://dev.meta.ai/install.ps1", "%LOCALAPPDATA%/Programs/muse/muse.cmd"),
  antigravity: vendor(
    "https://antigravity.google/cli/install.ps1",
    "%LOCALAPPDATA%/agy/bin/agy.exe"
  ),
  goose: github(
    "goose",
    "aaif-goose/goose",
    "goose-x86_64-pc-windows-msvc.zip",
    "goose-package/goose.exe"
  ),
  cursor: vendor(
    "https://cursor.com/install?win32=true",
    "%LOCALAPPDATA%/cursor-agent/cursor-agent"
  ),
  devin: archive(
    "devin",
    "bin/devin.exe",
    `$manifest = Invoke-RestMethod 'https://static.devin.ai/cli/current/manifest.json'
$package = $manifest.platforms.'x86_64-pc-windows'
$url = $package.url
$sha256 = $package.sha256`
  ),
  "cortex-code": archive(
    "cortex-code",
    "cortex.exe",
    `$base = 'https://sfc-repo.snowflakecomputing.com/cortex-code-cli/a4643c4278'
$version = (Invoke-RestMethod "$base/stable_version.txt").Trim().Replace('+', '%2B')
$package = (Invoke-RestMethod "$base/$version/manifest.json").packages.windows.amd64
$url = "$base/$version/" + $package.name.Replace('+', '%2B')
$sha256 = $package.checksum`,
    1
  ),
  harn: vendor("https://harnlang.com/install.ps1", "%LOCALAPPDATA%/Programs/harn/harn.exe"),
  junie: github(
    "junie",
    "JetBrains/junie-acp-release",
    "junie-release-*-windows-amd64.zip",
    "junie/junie.exe"
  ),
  kimchi: github("kimchi", "getkimchi/kimchi", "kimchi_windows_amd64.zip", "bin/kimchi.exe"),
  poolside: {
    ...vendor(
      "https://downloads.poolside.ai/pool/install.ps1",
      "%LOCALAPPDATA%/Programs/pool/bin/pool.exe"
    ),
    interactive: true
  },
  stakpak: github("stakpak", "stakpak/agent", "stakpak-windows-x86_64.zip", "stakpak.exe"),
  vtcode: github("vtcode", "vinhnx/VTCode", "vtcode-*-x86_64-pc-windows-msvc.zip", "vtcode.exe"),
  kiro
}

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

const archive = (id: string, executable: string, release: string, strip = 0): WindowsInstaller => ({
  executable: `%LOCALAPPDATA%/Codevisor/harnesses/${id}/${executable}`,
  command: `$ErrorActionPreference = 'Stop'
${release}
if ($sha256 -notmatch '^[a-f0-9]{64}$') { throw 'Missing release checksum' }
$dest = Join-Path $env:LOCALAPPDATA 'Codevisor/harnesses/${id}'
$stage = "$dest-$([guid]::NewGuid())"
New-Item -Type Directory -Path $stage -Force | Out-Null
try {
  curl.exe -qfsSL --proto '=https' -o "$stage.download" $url
  if ($LASTEXITCODE -ne 0) { throw 'Release download failed' }
  if ((Get-FileHash -LiteralPath "$stage.download").Hash -ne $sha256) { throw 'Release checksum mismatch' }
  tar.exe --strip-components=${strip} -xf "$stage.download" -C $stage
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
  if (Test-Path -LiteralPath "$stage.download") { Remove-Item -LiteralPath "$stage.download" -Force }
}
Write-Output "Installed ${id} in $dest"`
})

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
  kiro: vendor("https://cli.kiro.dev/install.ps1", "%LOCALAPPDATA%/Kiro-Cli/kiro-cli.exe")
}

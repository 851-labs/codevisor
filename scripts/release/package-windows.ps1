param([Parameter(Mandatory=$true)][string]$InputsArchive)
$ErrorActionPreference = 'Stop'
$stage = Join-Path ([IO.Path]::GetTempPath()) ('cv-' + [guid]::NewGuid().ToString('N'))
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$output = Join-Path (Split-Path -Parent $InputsArchive) 'codevisor-server-windows-x64.tar.gz'
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    & $tar -xzf $InputsArchive -C $stage
    if ($LASTEXITCODE -ne 0) { throw 'Unable to stage the Windows server.' }
    & (Join-Path $stage 'scripts\release\prepare-windows.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Unable to prepare the Windows runtime.' }
    & node (Join-Path $PSScriptRoot 'bundle-windows.mjs') $stage $output
    if ($LASTEXITCODE -ne 0) { throw 'Unable to package the Windows runtime.' }
    $hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText("$output.sha256", "$hash  $([IO.Path]::GetFileName($output))`n")
    Write-Output "Windows server archive at $output"
} finally {
    [IO.Directory]::Delete("\\?\$stage", $true)
}

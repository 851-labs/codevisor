$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitProcess -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Run setup in 64-bit PowerShell on x64 Windows.'
}

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$runtime = Join-Path $root 'runtime'
$node = (Get-Content -LiteralPath (Join-Path $root '.node-version') -Raw).Trim()
$bun = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).packageManager.Split('@')[1]

function Install-PortableTool($Name, $Url, $Hash, $Folder, $Program) {
    $target = Join-Path $runtime $Name
    if (Test-Path -LiteralPath (Join-Path $target $Program) -PathType Leaf) { return }
    if (Test-Path -LiteralPath $target) { throw "Use a fresh install directory. $target already exists." }
    $stage = Join-Path $runtime ([guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $stage | Out-Null
    try {
        Write-Output "Installing $Name"
        $archive = Join-Path $stage 'download.zip'
        $unpacked = Join-Path $stage 'unpacked'
        & "$env:SystemRoot\System32\curl.exe" --fail --silent --show-error --location --retry 3 --retry-connrefused --output $archive $Url
        if ($LASTEXITCODE -ne 0) { throw "Unable to download $Name" }
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $Hash) {
            throw "Checksum mismatch for $Name"
        }
        New-Item -ItemType Directory -Path $unpacked | Out-Null
        & "$env:SystemRoot\System32\tar.exe" -xf $archive -C $unpacked
        if ($LASTEXITCODE -ne 0) { throw "Unable to extract $Name" }
        $source = Join-Path $unpacked $Folder
        if (!(Test-Path -LiteralPath (Join-Path $source $Program) -PathType Leaf)) {
            throw "Missing $Program in the $Name archive"
        }
        [IO.Directory]::Move($source, $target)
    }
    finally {
        Remove-Item -LiteralPath $stage -Force -Recurse
    }
}

$originalPath = $env:Path
Push-Location -LiteralPath $root
try {
    New-Item -ItemType Directory -Force -Path $runtime | Out-Null
    Install-PortableTool 'node' "https://nodejs.org/dist/v$node/node-v$node-win-x64.zip" `
        '158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541' "node-v$node-win-x64" 'node.exe'
    $npmConfig = Join-Path $runtime 'node\node_modules\npm\npmrc'
    if (!(Test-Path -LiteralPath $npmConfig)) {
        [IO.File]::WriteAllText($npmConfig, 'prefix=${APPDATA}\npm' + [Environment]::NewLine)
    }
    Install-PortableTool 'bun' "https://github.com/oven-sh/bun/releases/download/bun-v$bun/bun-windows-x64.zip" `
        'ce4c17497b2f29712a99d3d53f028de28cd42e3bacb8589599e7f000e49b6405' 'bun-windows-x64' 'bun.exe'
    Install-PortableTool 'git' 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip' `
        'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28' '.' 'cmd\git.exe'
    $env:Path = "$runtime\node;$runtime\bun;$runtime\git\cmd;$env:Path"
    & "$runtime\node\node.exe" scripts/windows-server.mjs prepare
    if ($LASTEXITCODE -ne 0) { throw 'Windows server setup failed.' }
}
finally {
    $env:Path = $originalPath
    Pop-Location
}

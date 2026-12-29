$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Get-BloodVisualStudio {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $tools = 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64'
    $root = & $vswhere -latest -products '*' -version '[17.0,)' -requires $tools -property installationPath
    if ($LASTEXITCODE -ne 0 -or !$root) { throw 'Visual Studio 2022 or later with x64 C++ tools is required.' }
    return $root
}

function Import-BloodDeveloperEnvironment([string]$VisualStudio) {
    $vcvars = "$VisualStudio\VC\Auxiliary\Build\vcvars64.bat"
    $names = @(
        'PATH', 'INCLUDE', 'LIB', 'LIBPATH', 'VCToolsInstallDir', 'VSINSTALLDIR', 'WindowsSdkDir',
        'WindowsSDKVersion', 'UniversalCRTSdkDir', 'UCRTVersion', 'VCINSTALLDIR'
    )
    $queries = ($names | ForEach-Object { "set $_" }) -join '&'
    $lines = & "$env:SystemRoot\System32\cmd.exe" /d /s /c "call `"$vcvars`" && ($queries)"
    if ($LASTEXITCODE -ne 0) { throw "vcvars64.bat failed with exit code $LASTEXITCODE." }

    $values = @{}
    foreach ($line in $lines) {
        $name, $value = $line -split '=', 2
        if ($name -in $names) { $values[$name] = $value }
    }
    foreach ($name in $names) {
        if ([string]::IsNullOrWhiteSpace($values[$name])) { throw "vcvars64.bat did not set $name." }
        [Environment]::SetEnvironmentVariable($name, $values[$name])
    }
    Get-Command cl.exe -CommandType Application -ErrorAction Stop | Out-Null
}

function Find-BloodClangDirectory([string]$VisualStudio) {
    $candidates = @(
        Get-Command clang.exe -CommandType Application -All -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty Path
        "$env:ProgramFiles\LLVM\bin\clang.exe"
        "$VisualStudio\VC\Tools\Llvm\x64\bin\clang.exe"
        "$VisualStudio\VC\Tools\Llvm\bin\clang.exe"
    )
    foreach ($compiler in $candidates | Select-Object -Unique) {
        if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { continue }
        $version = & $compiler --version
        if ($LASTEXITCODE -ne 0) { continue }
        if ("$version" -notmatch '\bTarget:\s+x86_64-\S*windows-msvc') { continue }
        if ("$version" -match '\bclang version (\d+)\.' -and [int]$Matches[1] -ge 18) {
            return [IO.Path]::GetDirectoryName($compiler)
        }
    }
    throw 'Blood requires Clang 18 or newer on PATH or in the LLVM or Visual Studio installation.'
}

$visualStudio = Get-BloodVisualStudio
Import-BloodDeveloperEnvironment $visualStudio
$clangDirectory = Find-BloodClangDirectory $visualStudio
$env:PATH = "$clangDirectory;$env:PATH"
$env:BLOOD_CPU = 'x86-64'

node apps/blood/ci/build.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& (Join-Path $PSScriptRoot 'titlebar.ps1') -Binary 'dist/reopened/dist/blood/Codevisor Blood.exe' -Capture (Join-Path $PWD 'dist/blood-window.png')

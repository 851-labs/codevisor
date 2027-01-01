# Use only with an isolated -Trial installer. Exercise the installed launcher across updates.
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
$out = (Resolve-Path -LiteralPath $Folder).Path
$nonce = [IO.File]::ReadAllText("$out\trial")
if ($nonce -notmatch '^[a-f0-9]{32}$') { throw 'Expected an isolated trial package' }
$app = "$out\Programs\Codevisor"
$setup = "$out\CodevisorSetup.exe"
$key = "HKCU:\Software\CodevisorTrial-$nonce"
$build = [int](Get-Content "$out\windows-build")
$next = $build + 1
function Invoke-Package([string]$File, [string]$Options = '/S') {
    (Start-Process -FilePath $File -WindowStyle Hidden -ArgumentList $Options -Wait -PassThru).ExitCode
}
function Test-Launch([int]$Version, [switch]$Samples, [switch]$GuardStart) {
    $arguments = @($out,$nonce,$Version)
    if ($Samples) { $arguments += '-Samples' }
    if ($GuardStart) { $arguments += '-GuardStart' }
    & powershell.exe -NoProfile -File "$PSScriptRoot/trial.ps1" @arguments
    if ($LASTEXITCODE) { throw "Launch failed for $Version" }
}
function Test-SecondLaunch {
    # A headless drive session has no HWND for the second launcher to contact.
    $fixture = (New-Item -ItemType Directory "$out\second-$nonce").FullName
    $exe = "$app\Codevisor.exe"
    $env:CODEVISOR_LOCAL_REHEARSAL = "$fixture\launched.txt"
    $env:CODEVISOR_REHEARSAL_SAMPLES = '1'
    $env:CODEVISOR_TRIAL_WINDOW = '1'
    try {
        $first = Start-Process -WindowStyle Hidden -FilePath $exe -PassThru
        if (!$first.WaitForExit(15000) -or $first.ExitCode) { throw 'First launch failed' }
        $ids = Get-Content "$fixture\launched.txt"
        $client = Get-Process -Id ([int]$ids[0])
        $server = Get-Process -Id ([int]$ids[1])
        $bin = "$app\versions\windows-$build\bin"
        if ($client.Path -ne "$bin\Codevisor.exe" -or $server.Path -ne "$bin\codevisor-server.exe") {
            throw 'Unexpected process in trial'
        }
        try {
            $second = Start-Process -WindowStyle Hidden -FilePath $exe -ArgumentList '--url codevisor://workspace/add-skin-tones-to-the-picker' -PassThru
            if (!$second.WaitForExit(15000) -or $second.ExitCode) { throw 'Second launch failed' }
            for ($i=0; $i -lt 100; ++$i) {
                $client.Refresh()
                if ($client.MainWindowTitle -eq 'Add skin tones to the picker') { return }
                Start-Sleep -Milliseconds 100
            }
            throw 'The existing window did not open the requested workspace'
        } finally {
            if (!$client.HasExited) { Stop-Process -InputObject $client }
            if (!$server.WaitForExit(25000)) { throw 'App-owned server did not exit' }
        }
    } finally {
        $env:CODEVISOR_LOCAL_REHEARSAL = $env:CODEVISOR_REHEARSAL_SAMPLES = $env:CODEVISOR_TRIAL_WINDOW = $null
    }
}
if ((Invoke-Package $setup '/S /STARTATLOGIN') -ne 0) { throw 'Setup failed' }
try {
    if ([IO.File]::ReadAllText("$app\windows-build") -cne "$build") { throw 'Incorrect initial pointer' }
    $installed = "$app\versions\windows-$build"
    $manifest = Get-Content "$installed\BUILD.json" -Raw | ConvertFrom-Json
    $arp = Get-ItemProperty "$key\Microsoft\Windows\CurrentVersion\Uninstall\Codevisor.Desktop"
    if (!$manifest.version -or $manifest.version -ne $arp.DisplayVersion -or $manifest.buildNumber -is [string] -or
        $manifest.buildNumber -ne $build) { throw 'Incorrect version manifest' }
    if (Test-Path "$installed\bin\codevisor-update.exe") { throw 'Duplicate guard' }
    foreach ($path in 'Codevisor.exe','vcruntime140.dll','libexec\codevisor-update.exe','libexec\vcruntime140.dll','bin\vcruntime140.dll') {
        if (!(Test-Path -LiteralPath "$installed\$path" -PathType Leaf)) { throw "Missing $path" }
    }
    if ((Invoke-Package $setup) -eq 0) { throw 'Duplicate install accepted' }
    Test-Launch $build
    $folderNext = "$app\versions\windows-$next"
    Copy-Item -LiteralPath "$out\payload" -Destination $folderNext -Recurse
    [IO.File]::WriteAllText("$app\windows-build","$next")
    # Point at a version with a mismatching manifest. Stay on the installed version.
    Test-Launch $build -Samples
    $manifest.buildNumber = $next
    [IO.File]::WriteAllText("$folderNext\BUILD.json",($manifest | ConvertTo-Json -Compress))
    Test-Launch $next -Samples
    Test-Launch $next -GuardStart
    Remove-Item -LiteralPath "$app\windows-build"
    Test-Launch $build -Samples
    Test-SecondLaunch
} finally {
    if ((Invoke-Package "$app\Uninstall.exe") -ne 0) { throw 'Uninstall failed' }
}
foreach ($path in @($app,$key,"$out\Codevisor.lnk")) {
    if (Test-Path -LiteralPath $path) { throw "Left behind $path" }
}
if (!(Test-Path "$out\fixture-*\data\DesktopCache\seen.json")) { throw 'Lost the local workspace data' }
Write-Output 'Verified duplicate refusal, fallback, switch, rollback, removal and data retention'

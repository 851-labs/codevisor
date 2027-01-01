param([string]$Folder,[string]$Nonce,[int]$Expected,[switch]$Samples,[switch]$GuardStart)
$ErrorActionPreference='Stop'
$o=(Resolve-Path $Folder).Path
$root=(New-Item -ItemType Directory -Path "$o\fixture-$Expected-$([guid]::NewGuid().ToString('N'))").FullName
$base="$o\Programs\Codevisor\versions\windows-$Expected"
$exe="$o\Programs\Codevisor\Codevisor.exe"
$start="$o\Codevisor.lnk"
$protocol="HKCU:\Software\CodevisorTrial-$Nonce\Classes\codevisor\shell\open\command"
$tools=(New-Item -ItemType Directory -Path "$root/tools").FullName
Copy-Item -LiteralPath 'build/tools/drive.exe',"$base/bin/vcruntime140.dll" -Destination $tools
$driver=Join-Path $tools 'drive.exe'
$data=(New-Item -ItemType Directory -Path "$root/data").FullName
$env:Path = "$env:SystemRoot\System32;$env:SystemRoot"
function Test-InstalledModules($process, $directory) {
    $process.Refresh()
    $modules = $process.Modules
    if (!$modules.Count) { throw 'Could not inspect loaded modules' }
    foreach ($module in $modules) {
        $path = $module.FileName
        if ($module.ModuleName -match '^(vcruntime|msvcp|concrt)\d+.*\.dll$' -and
            (Split-Path -Parent $path) -ne $directory) { throw "External runtime $($module.ModuleName)" }
        if (!$path.StartsWith("$directory\", [StringComparison]::OrdinalIgnoreCase) -and
            !$path.StartsWith("$env:SystemRoot\", [StringComparison]::OrdinalIgnoreCase)) {
            throw "External module $($module.ModuleName)"
        }
    }
    if ($modules.ModuleName -notcontains 'vcruntime140.dll') { throw 'Expected the bundled VC runtime' }
    Write-Output "$($process.ProcessName) loaded only installed or Windows modules"
}
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($start)
if ($shortcut.TargetPath -ne $exe) { throw 'Incorrect Start entry' }
$run = Get-ItemProperty "HKCU:\Software\CodevisorTrial-$Nonce\Microsoft\Windows\CurrentVersion\Run"
if ($run.Codevisor -ne ('"{0}"' -f $exe)) { throw 'Incorrect login entry' }
if ((Get-Item -LiteralPath $protocol).GetValue('') -ne ('"{0}" --url "%1"' -f $exe)) {
    throw 'Wrong protocol target'
}
$item = (New-Object -ComObject Shell.Application).Namespace((Split-Path $start)).ParseName('Codevisor.lnk')
if ($item.ExtendedProperty('System.AppUserModel.ID') -ne 'Codevisor.Desktop.Local') { throw 'Wrong shell identity' }
Write-Output "Build $Expected verified Start, login, app identity and protocol"
$rejected = Start-Process -WindowStyle Hidden -FilePath $exe -ArgumentList '--url "codevisor://workspace/../bad"' -Wait -PassThru
if ($rejected.ExitCode -ne 2) { throw 'Invalid protocol path accepted' }
$env:CODEVISOR_LOCAL_REHEARSAL = "$root\launched.txt"
# Deliberately point the parent at a different, empty installation.
$env:CODEVISOR_DATA_DIR = "$root\unused"
$env:CODEVISOR_PORT = 'invalid'
$env:CODEVISOR_REHEARSAL_SAMPLES = $null
$env:UI_GPU = 'software'
$env:MISO_BACKGROUND = '1'
$env:MISO_ROOT = $root
$env:TMPDIR = $root
$env:HOME = $env:USERPROFILE = $env:LOCALAPPDATA = $env:APPDATA = $env:TEMP = $env:TMP = $root
if ($GuardStart) {
    # Runs.Program starts a path relative to the selected version, with no arguments.
    $p = Start-Process -WindowStyle Hidden -FilePath "$base\Codevisor.exe" -PassThru
} elseif ($Samples) {
    $env:CODEVISOR_REHEARSAL_SAMPLES = '1'
    $url = 'codevisor://workspace/add-skin-tones-to-the-picker'
    $p = Start-Process -WindowStyle Hidden -FilePath $exe -ArgumentList @('--url', $url) -PassThru
} else {
    $p = Start-Process -WindowStyle Hidden -FilePath $start -PassThru
}
if (!$p.WaitForExit(15000)) { throw 'Launcher did not return' }
if ($p.ExitCode) { throw "Desktop start failed with $($p.ExitCode)" }
try {
    for ($i=0; $i -lt 60 -and !(Test-Path "$root/miso-drive/localbundle.lock"); ++$i) { Start-Sleep -Milliseconds 500 }
    [IO.File]::WriteAllText("$root/miso-drive/localbundle.json", (@{root=$root} | ConvertTo-Json))
    $tree = & $driver tree --name localbundle
    if ($Samples -and !($tree -match 'group "Add skin tones to the picker"')) { throw 'URL did not open the chat' }
    $started = Get-Content "$root/launched.txt"
    $client = Get-Process -Id ([int]$started[0])
    $server = Get-Process -Id ([int]$started[1])
    if ($client.Path -ne "$base\bin\Codevisor.exe" -or $server.Path -ne "$base\bin\codevisor-server.exe") {
        throw 'Wrong desktop or server binary'
    }
    for ($i=0; $i -lt 60 -and !(Test-Path "$data/server-port.json"); ++$i) {
        if ($server.HasExited) { throw 'Server quit before opening its listener' }
        Start-Sleep -Milliseconds 500
    }
    $record = Get-Content "$data/server-port.json" -Raw | ConvertFrom-Json
    if ($record.pid -ne $server.Id) { throw 'Server ownership mismatch' }
    $port = [int]$record.port
    if ($port -lt 1 -or $port -gt 65535) { throw 'No assigned port' }
    $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri "http://127.0.0.1:$port/v1/health"
    if ($response.StatusCode -ne 200) { throw 'Local health check failed' }
    Test-InstalledModules $client "$base\bin"
    Test-InstalledModules $server "$base\bin"
    if ($client.Modules.ModuleName -notcontains 'dwrite.dll') { throw 'DirectWrite was not loaded' }
    if (Test-Path "$root\unused") { throw 'Used the parent data directory' }
    if (!$Samples) {
        for ($i=0; $i -lt 40 -and !(Test-Path "$data/DesktopCache/seen.json"); ++$i) { Start-Sleep -Milliseconds 500 }
        $live = & $driver tree --name localbundle
        $live | Set-Content "$root/live-tree.txt"
        # An empty server has no workspace rows. Verify the received navigation snapshot itself.
        $seen = Get-Content "$data/DesktopCache/seen.json" -Raw | ConvertFrom-Json
        if ($seen.machines.Count -ne 1 -or $seen.machines[0].id -ne 'local' -or
            $seen.machines[0].name -ne 'Local Codevisor') {
            throw 'No workspace snapshot from the local server'
        }
        $git = foreach ($hive in 'HKCU','HKLM') {
            $folder = Get-ItemPropertyValue -LiteralPath "${hive}:\Software\GitForWindows" -Name InstallPath -ErrorAction SilentlyContinue
            if ($folder -and (Test-Path -LiteralPath "$folder\cmd\git.exe" -PathType Leaf)) { $folder }
        }
        $health = $response.Content | ConvertFrom-Json
        if (!(Test-Path -LiteralPath "$root/Profile/Desktop" -PathType Container)) { throw 'No desktop for file dialogs' }
        if ($git -and $health.git -ne 'ready') { throw 'The installed server missed Git for Windows' }
        if (!$git -and $health.git -eq 'missing' -and !($live -match 'dialog "Codevisor Needs Git"')) {
            throw 'Expected Git setup on a clean profile'
        }
    }
    Write-Output 'Client, server PID and loopback health verified'
} finally {
    & $driver stop localbundle
    if ($server -and !$server.WaitForExit(25000)) { throw 'App-owned server did not exit' }
    Start-Sleep -Seconds 1
}

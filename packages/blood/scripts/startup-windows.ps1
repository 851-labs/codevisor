# An opt-in interactive check. Measure the actual top-level window on WARP,
# including process creation and DWM. Keep the server and real profiles out.
param(
    [string]$Client = 'build/client.exe',
    [ValidateRange(1, 11)][int]$Runs = 5,
    [int]$MaxMilliseconds = 1300,
    [int]$MaxPrivateMB = 150
)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Client).Path
$base = (New-Item -ItemType Directory -Force 'build/startup-windows').FullName
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class StartupWindow {
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")]
    public static extern int DwmFlush();
    public static bool Visible(IntPtr window) {
        int cloaked;
        return window != IntPtr.Zero && DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked == 0;
    }
}
'@

function Measure-ClientLaunch {
    $folder = (New-Item -ItemType Directory "$base/$([guid]::NewGuid().ToString('N'))").FullName
    $start = [Diagnostics.ProcessStartInfo]::new($exe, '--samples --open add-skin-tones-to-the-picker')
    $start.WorkingDirectory = $folder
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.EnvironmentVariables.Clear()
    foreach ($name in 'HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMP','TEMP','TMPDIR','MISO_ROOT','MISO_PERSON_HOME') {
        $start.EnvironmentVariables[$name] = $folder
    }
    $start.EnvironmentVariables['SystemRoot'] = $env:SystemRoot
    $start.EnvironmentVariables['windir'] = $env:SystemRoot
    $start.EnvironmentVariables['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
    $start.EnvironmentVariables['UI_GPU'] = 'software'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $process = [Diagnostics.Process]::Start($start)
    try {
        while ($true) {
            $process.Refresh()
            if ($process.HasExited) { throw "Client exited before showing a window ($($process.ExitCode))" }
            if ($clock.ElapsedMilliseconds -gt 15000) { throw 'No usable window within 15 seconds' }
            if ([StartupWindow]::Visible($process.MainWindowHandle) -and $process.Responding) { break }
            Start-Sleep -Milliseconds 10
        }
        if ([StartupWindow]::DwmFlush() -ne 0) { throw 'DWM flush failed' }
        $elapsed = $clock.ElapsedMilliseconds
        Start-Sleep -Seconds 2
        $process.Refresh()
        if ($process.HasExited -or !$process.Responding) { throw 'The client failed to settle' }
        [pscustomobject]@{Milliseconds=$elapsed; PrivateMB=$process.PrivateMemorySize64 / 1e6}
    } finally {
        # Only the process handle returned by Start belongs to this test.
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
        if ((Split-Path $folder) -eq $base) { Remove-Item -LiteralPath $folder -Recurse -Force }
    }
}

$results = @(1..$Runs | ForEach-Object { Measure-ClientLaunch })
$results | Format-Table
$middle = [math]::Floor($Runs / 2)
$ms = @($results.Milliseconds | Sort-Object)[$middle]
$mb = @($results.PrivateMB | Sort-Object)[$middle]
"Median $ms ms, $([math]::Round($mb, 2)) MB private"
if ($ms -gt $MaxMilliseconds -or $mb -gt $MaxPrivateMB) { throw 'Windows startup regression' }

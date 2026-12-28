param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$Dev,
    [switch]$Settings
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $PSVersionTable.PSVersion -lt [version]'5.1') {
    throw 'Use PowerShell 5.1 or later on Windows.'
}

function Assert-LocalDirectory([IO.DirectoryInfo]$Directory) {
    if ($Directory.FullName -notmatch '^[A-Z]:\\' -or $Directory.Root.Name.StartsWith('\\')) {
        throw 'Use a local directory.'
    }
    for ($item = $Directory; $item; $item = $item.Parent) {
        if (!$item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Use an existing parent directory without links or junctions.'
        }
    }
}

function Get-CaptureDirectory {
    $path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
    $directory = [IO.DirectoryInfo]::new($path)
    $full = $directory.FullName.TrimEnd('\')
    $comparison = [StringComparison]::OrdinalIgnoreCase
    $inside = $full.StartsWith("$repo\", $comparison)
    $temporary = $full.StartsWith("$repo\tmp\", $comparison)
    if (($inside -and !$temporary) -or "$full\".StartsWith("$repo\tmp\blood\profile\", $comparison)) {
        throw 'Choose a capture directory outside the checkout or under tmp, away from the Blood profile.'
    }
    if (!$directory.Parent -or (Test-Path -LiteralPath $full)) {
        throw 'The capture directory must be new.'
    }
    Assert-LocalDirectory $directory.Parent
    return $full
}

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$destination = Get-CaptureDirectory
$build = 'tmp\blood\build'
if ($Dev) { $build += '-dev' }
$binary = [IO.FileInfo]::new((Join-Path $repo "$build\codevisor-blood.exe"))
if (!$binary.Exists -or ($binary.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Missing regular executable in $build. Build Blood first."
}
Assert-LocalDirectory $binary.Directory

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public sealed class BloodSmokeWindow
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool CreateDirectory(string path, IntPtr security);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr process, uint timeout);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(IntPtr obj, int index, out int value, int size, out int needed);
    [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int kind, out IntPtr data, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] static extern int GetWindowTextW(IntPtr window, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern bool GetKeyboardState([Out] byte[] keys);
    [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] keys);
    [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint key, uint mode);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr window, uint msg, IntPtr key, IntPtr data, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("gdi32.dll")] static extern int GetPixel(IntPtr dc, int x, int y);

    struct Rect { public int Left, Top, Right, Bottom; }
    struct Point { public int X, Y; }
    readonly IntPtr window, process;
    readonly int owner;
    readonly string title;
    readonly uint thread;
    readonly double scale;
    public readonly int Width, Height, LogicalWidth;

    public static void RequireDesktop()
    {
        int input, size;
        IntPtr state;
        var desktop = GetThreadDesktop(GetCurrentThreadId());
        if (!Environment.UserInteractive || !GetUserObjectInformationW(desktop, 6, out input, 4, out size) || input == 0 ||
            !WTSQuerySessionInformationW(IntPtr.Zero, -1, 8, out state, out size))
            throw new InvalidOperationException("Run on an unlocked interactive Windows desktop.");
        try {
            if (size != 4 || Marshal.ReadInt32(state) != 0 || GetForegroundWindow() == IntPtr.Zero)
                throw new InvalidOperationException("Windows desktop session is not active.");
        } finally { WTSFreeMemory(state); }
    }

    static bool Matches(IntPtr handle, int owner, string title)
    {
        int pid;
        if (GetWindowThreadProcessId(handle, out pid) == 0 || pid != owner) return false;
        var text = new StringBuilder(128);
        GetWindowTextW(handle, text, text.Capacity);
        return text.ToString() == title && IsWindowVisible(handle) && !IsIconic(handle);
    }

    public static BloodSmokeWindow Foreground(int owner, IntPtr process, string title)
    {
        var handle = GetForegroundWindow();
        if (!Matches(handle, owner, title)) return null;
        return new BloodSmokeWindow(handle, owner, process, title);
    }

    BloodSmokeWindow(IntPtr handle, int pid, IntPtr processHandle, string caption)
    {
        window = handle;
        owner = pid;
        process = processHandle;
        title = caption;
        thread = GetWindowThreadProcessId(window, out pid);
        scale = GetDpiForWindow(window) / 96.0;
        Rect rect;
        if (scale <= 0 || !GetClientRect(window, out rect) || rect.Right <= 0 || rect.Bottom <= 0 ||
            (long)rect.Right * rect.Bottom > 33554432) throw new InvalidOperationException("Invalid Blood client area.");
        Width = rect.Right;
        Height = rect.Bottom;
        LogicalWidth = (int)Math.Round(Width / scale);
        Check();
    }

    void Check(bool releasing = false)
    {
        RequireDesktop();
        int pid;
        Rect rect;
        var active = GetForegroundWindow();
        bool owned = active == window || (releasing && Matches(active, owner, "Settings"));
        if (WaitForSingleObject(process, 0) != 258 || !owned ||
            GetWindowThreadProcessId(window, out pid) != thread || !Matches(window, owner, title) ||
            !GetClientRect(window, out rect) || rect.Right != Width || rect.Bottom != Height ||
            GetDpiForWindow(window) / 96.0 != scale)
            throw new InvalidOperationException("Blood closed, changed size or lost focus.");
    }

    IntPtr Send(uint message, int key, int data)
    {
        Check(message == 0x101u);
        IntPtr result;
        if (SendMessageTimeoutW(window, message, new IntPtr(key), new IntPtr(data), 0x23, 2000, out result) == IntPtr.Zero)
            throw new InvalidOperationException("Blood did not respond to a window message.");
        return result;
    }

    public void TypeText(string text)
    {
        foreach (char ch in text) Send(0x102, ch, 1);
    }

    void Key(int key, bool down)
    {
        int scan = (int)MapVirtualKeyW((uint)key, 0) << 16;
        int flags = down ? 0 : unchecked((int)0xc0000000);
        Send(down ? 0x100u : 0x101u, key, scan | flags | 1);
    }

    public void Escape() { Key(27, true); Key(27, false); }

    public void Ctrl(int key)
    {
        Check();
        uint caller = GetCurrentThreadId();
        var saved = new byte[256];
        if (!GetKeyboardState(saved) || !AttachThreadInput(caller, thread, true))
            throw new InvalidOperationException("Cannot attach to the Blood input queue.");
        try {
            if (!GetKeyboardState(saved)) throw new InvalidOperationException("Cannot read key state.");
            var keys = (byte[])saved.Clone();
            keys[0x11] = keys[0xa2] = 0x80;
            if (!SetKeyboardState(keys)) throw new InvalidOperationException("Cannot set Ctrl.");
            try {
                Key(0x11, true);
                Key(key, true);
                Key(key, false);
            } finally {
                if (!SetKeyboardState(saved)) throw new InvalidOperationException("Cannot restore key state.");
            }
            Key(0x11, false);
        } finally {
            if (!AttachThreadInput(caller, thread, false)) throw new InvalidOperationException("Cannot detach input queue.");
        }
    }

    int Pixels(int points) { return (int)Math.Round(points * scale); }

    public void CheckTitlebar()
    {
        var point = new Point { X = Pixels(114), Y = Pixels(26) };
        if (!ClientToScreen(window, ref point) || point.X != (short)point.X || point.Y != (short)point.Y)
            throw new InvalidOperationException("Cannot map the sidebar button to screen coordinates.");
        int packed = (point.Y << 16) | (point.X & 0xffff);
        var hit = Send(0x84, 0, packed);
        if (hit.ToInt64() != 1) throw new InvalidOperationException("Expected HTCLIENT at (114,26), got " + hit);
    }

    int Count(IntPtr dc, int x, int y, int width, int height, Func<int, bool> matches)
    {
        int count = 0;
        for (int row = y; row < y + height && Pixels(row) < Height; row += 2)
        for (int col = x; col < x + width && Pixels(col) < Width; col += 2)
            if (matches(GetPixel(dc, Pixels(col), Pixels(row)))) count++;
        return count;
    }

    static bool Ink(int color) { return (color & 255) < 150 && ((color >> 8) & 255) < 150; }
    static bool Blue(int color) { return (color & 255) < 80 && ((color >> 16) & 255) > 200; }
    static bool Paper(int color) { return (color & 255) > 248; }

    bool Ready(IntPtr dc, string step)
    {
        int center = LogicalWidth / 2;
        int height = (int)(Height / scale);
        int side = LogicalWidth >= 720 ? 270 : 0;
        int draftX = Math.Max(side + 16, (LogicalWidth + side) / 2 - 360);
        int draftY = (int)(height * 0.4) + 28;
        if (Count(dc, LogicalWidth - 70, 70, 50, 40, Paper) < 250) return false;
        if (step == "settings") return Count(dc, 20, 60, 180, 200, Ink) > 50;
        if (step == "offline") return Count(dc, draftX, draftY - 86, 650, 72, Ink) > 50;
        if (step == "sidebar") {
            int white = Count(dc, 20, 100, 100, 70, Paper);
            return side == 0 ? white < 200 : white > 1500;
        }
        bool selected = Count(dc, center - 160, 174, 320, 42, Blue) > 500;
        if (step == "palette") return selected;
        if (step == "filtered") return selected && Count(dc, center - 186, 214, 150, 22, Ink) < 8;
        return !selected && Count(dc, draftX + 110, draftY, 140, 30, Ink) > 12;
    }

    public bool Capture(IntPtr dc, string step)
    {
        Check();
        if (!PrintWindow(window, dc, 3)) throw new InvalidOperationException("Blood window capture failed.");
        Check();
        return Ready(dc, step);
    }
}
'@

function Start-OfflineBlood {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = (Get-Command node.exe -CommandType Application -TotalCount 1).Source
    $start.WorkingDirectory = $repo
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.EnvironmentVariables.Remove('NODE_OPTIONS')
    $start.Arguments = @(
        '--permission', '--allow-child-process', '--allow-fs-read=apps', '--allow-fs-read=package.json',
        "--allow-fs-read=$build", "--allow-fs-write=$build", 'apps/blood/dev.mjs', 'run', '--no-build', '--light'
    ) -join ' '
    if ($Dev) { $start.Arguments += ' --dev' }
    return [Diagnostics.Process]::Start($start)
}

function Wait-BloodState([string]$Description, [scriptblock]$Probe) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($launcher.HasExited) { throw "Node exited with code $($launcher.ExitCode) while waiting for $Description." }
        $result = & $Probe
        if ($result) { return $result }
        Start-Sleep -Milliseconds 75
    } while ($clock.Elapsed.TotalSeconds -lt 20)
    throw "Timed out waiting for $Description. Keep the Blood window in the foreground."
}

function Get-OfflineClient {
    $filter = "ParentProcessId = $($launcher.Id) AND Name = 'codevisor-blood.exe'"
    $child = Get-CimInstance Win32_Process -Filter $filter
    if (!$child) { return }
    $path = $binary.FullName
    if (@($child).Count -ne 1) { throw 'Expected one Blood child process.' }
    if (!$child.ExecutablePath -or !$child.CommandLine) { return }
    if ($child.ExecutablePath -ne $path) { throw 'Unexpected Blood binary path.' }
    if ($child.CommandLine -notin @("$path --snapshot", ('"{0}" --snapshot' -f $path))) {
        throw 'Expected the offline --snapshot launch.'
    }

    $app = [Diagnostics.Process]::GetProcessById($child.ProcessId)
    $null = $app.Handle
    $age = $app.StartTime - $child.CreationDate
    if ($launcher.HasExited -or $app.SessionId -ne $launcher.SessionId -or $app.StartTime -lt $launcher.StartTime -or
        [Math]::Abs($age.TotalMilliseconds) -ge 1 -or $app.MainModule.FileName -ne $path) {
        $app.Dispose()
        throw 'Cannot verify the Blood process identity.'
    }
    return $app
}

function Wait-BloodWindow([string]$Title) {
    Wait-BloodState $Title { [BloodSmokeWindow]::Foreground($client.Id, $client.Handle, $Title) }
}

function Save-BloodFrame($Window, [string]$Step) {
    $bitmap = [Drawing.Bitmap]::new($Window.Width, $Window.Height, [Drawing.Imaging.PixelFormat]::Format32bppRgb)
    try {
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        try {
            $null = Wait-BloodState "$Step rendering" {
                $dc = $graphics.GetHdc()
                try { $Window.Capture($dc, $Step) }
                finally { $graphics.ReleaseHdc($dc) }
            }
        } finally { $graphics.Dispose() }

        $file = [IO.File]::Open((Join-Path $destination "$Step.png"), [IO.FileMode]::CreateNew)
        try { $bitmap.Save($file, [Drawing.Imaging.ImageFormat]::Png) }
        finally { $file.Dispose() }
    } finally { $bitmap.Dispose() }
}

function Invoke-BloodSmoke {
    $main = Wait-BloodWindow 'Codevisor Blood'
    Save-BloodFrame $main 'offline'
    $main.TypeText('Blood offline smoke test 12345')
    Save-BloodFrame $main 'draft'
    $main.Ctrl(0x4b)
    Save-BloodFrame $main 'palette'
    $main.TypeText('settings')
    Save-BloodFrame $main 'filtered'
    $main.Escape()
    Save-BloodFrame $main 'escaped'
    $main.Ctrl(0x42)
    Save-BloodFrame $main 'sidebar'
    if ($main.LogicalWidth -ge 960) { $main.CheckTitlebar() }
    else { Write-Warning 'Skipped titlebar hit test below 960 logical pixels.' }

    if ($Settings) {
        $main.Ctrl(0xbc)
        Save-BloodFrame (Wait-BloodWindow 'Settings') 'settings'
    }
}

function Stop-BloodProcess([Diagnostics.Process]$Process) {
    if (!$Process) { return }
    try {
        if (!$Process.HasExited) { $Process.Kill() }
        if (!$Process.WaitForExit(5000)) { throw "Process $($Process.Id) did not exit." }
    } finally { $Process.Dispose() }
}

[BloodSmokeWindow]::RequireDesktop()
if (![BloodSmokeWindow]::CreateDirectory($destination, [IntPtr]::Zero)) { throw 'Cannot create a fresh capture directory.' }
$dpi = [BloodSmokeWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
if ($dpi -eq [IntPtr]::Zero) { throw 'Per-monitor DPI awareness is required.' }
$launcher = $null
$client = $null
try {
    $launcher = Start-OfflineBlood
    $client = Wait-BloodState 'the offline Blood process' { Get-OfflineClient }
    Invoke-BloodSmoke
} finally {
    try { Stop-BloodProcess $client }
    finally {
        [void][BloodSmokeWindow]::SetThreadDpiAwarenessContext($dpi)
        Stop-BloodProcess $launcher
    }
}
Write-Output "Blood smoke passed. Captures in $destination"

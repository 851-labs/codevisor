param([Parameter(Mandatory)][string]$Binary, [string]$Capture)

$ErrorActionPreference = 'Stop'
$program = Get-Item -LiteralPath $Binary
if ($program.Name -ne 'Codevisor Blood.exe' -or $program.LinkType -or $program.PSIsContainer) {
    throw 'Expected the reopened Windows Blood preview.'
}

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public sealed class BloodTitlebarProbe
{
    const uint WM_NCHITTEST = 0x84;
    const uint SMTO_BLOCK = 1, SMTO_ABORTIFHUNG = 2, SMTO_ERRORONEXIT = 32;
    enum Hit { HTCLIENT = 1, HTCAPTION = 2, HTMINBUTTON = 8, HTMAXBUTTON = 9, HTTOP = 12, HTCLOSE = 20 }
    struct Point { public int X, Y; }
    struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, uint attribute, out uint value, uint size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message,
        IntPtr key, IntPtr data, uint flags, uint timeout, out IntPtr result);

    readonly Process app;
    readonly IntPtr window;
    readonly uint thread, dpi;
    readonly Rect client;
    readonly Point origin;

    BloodTitlebarProbe(Process process, IntPtr hwnd)
    {
        app = process;
        window = hwnd;
        int owner;
        thread = GetWindowThreadProcessId(window, out owner);
        if (thread == 0 || owner != app.Id || app.HasExited)
            throw new InvalidOperationException("The test process does not own this HWND.");

        var text = new StringBuilder(128);
        if (GetClassName(window, text, text.Capacity) == 0 || text.ToString() != "BloodUiWindowClass" ||
            GetWindowText(window, text, text.Capacity) == 0 || text.ToString() != "Codevisor Blood Preview")
            throw new InvalidOperationException("Expected the Blood Preview window.");

        const uint DWMWA_CLOAKED = 14;
        uint cloaked;
        if (DwmGetWindowAttribute(window, DWMWA_CLOAKED, out cloaked, sizeof(uint)) != 0 || cloaked != 0)
            throw new InvalidOperationException("Blood has not displayed the first frame.");
        dpi = GetDpiForWindow(window);
        origin = new Point();
        if (dpi == 0 || !GetClientRect(window, out client) || !ClientToScreen(window, ref origin))
            throw new InvalidOperationException("Cannot read the Blood window geometry.");
    }

    void CheckWindow()
    {
        int owner;
        Rect rect;
        var point = new Point();
        if (app.HasExited || GetWindowThreadProcessId(window, out owner) != thread || owner != app.Id ||
            !IsWindowVisible(window) || IsIconic(window) || GetDpiForWindow(window) != dpi ||
            !GetClientRect(window, out rect) || rect.Right != client.Right || rect.Bottom != client.Bottom ||
            !ClientToScreen(window, ref point) || point.X != origin.X || point.Y != origin.Y)
            throw new InvalidOperationException("Blood closed, moved, changed DPI or changed size.");
    }

    void Expect(string target, double x, double y, Hit expected)
    {
        CheckWindow();
        var point = new Point {
            X = (int)Math.Round(x * dpi / 96.0, MidpointRounding.AwayFromZero),
            Y = (int)Math.Round(y * dpi / 96.0, MidpointRounding.AwayFromZero)
        };
        if (point.X < 0 || point.Y < 0 || point.X >= client.Right || point.Y >= client.Bottom ||
            !ClientToScreen(window, ref point) || point.X != (short)point.X || point.Y != (short)point.Y)
            throw new InvalidOperationException("Cannot map " + target + " to WM_NCHITTEST coordinates.");

        int packed = (point.Y << 16) | (point.X & 0xffff);
        IntPtr result;
        if (SendMessageTimeoutW(window, WM_NCHITTEST, IntPtr.Zero, new IntPtr(packed),
            SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT, 2000, out result) == IntPtr.Zero)
            throw new InvalidOperationException("WM_NCHITTEST failed for " + target);
        CheckWindow();
        if (result.ToInt64() != (int)expected)
            throw new InvalidOperationException(String.Format(
                "{0} at ({1},{2}) logical points, {3} DPI expected {4}, got {5}.",
                target, x, y, dpi, expected, (Hit)result.ToInt32()));
    }

    string Verify()
    {
        double width = client.Right * 96.0 / dpi;
        if (width < 720) {
            Expect("Show Sidebar", 26, 26, Hit.HTCLIENT);
        } else {
            Expect("Bots", 36, 26, Hit.HTCLIENT);
            Expect("Code", 92, 26, Hit.HTCLIENT);
            Expect("Between Code and Hide Sidebar", 156, 26, Hit.HTCAPTION);
            Expect("Hide Sidebar", 244, 26, Hit.HTCLIENT);
        }
        Expect("Show Inspector", width - 164, 26, Hit.HTCLIENT);
        Expect("Drag zone", width / 2, 26, Hit.HTCAPTION);
        Expect("Bottom of drag zone", width / 2, 50, Hit.HTCAPTION);
        Expect("Content", width / 2, 54, Hit.HTCLIENT);
        if (!IsZoomed(window)) Expect("Resize", width / 2, 2, Hit.HTTOP);
        Expect("Minimize", width - 115, 16, Hit.HTMINBUTTON);
        Expect("Maximize or restore", width - 69, 16, Hit.HTMAXBUTTON);
        Expect("Close", width - 23, 16, Hit.HTCLOSE);
        return String.Format("Blood titlebar hit tests passed for HWND {0} at {1} DPI.", window, dpi);
    }

    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);

    public int Width { get { return client.Right; } }
    public int Height { get { return client.Bottom; } }

    public bool Capture(IntPtr dc)
    {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (previous == IntPtr.Zero) return false;
        try {
            CheckWindow();
            if (!PrintWindow(window, dc, 3)) return false;
            CheckWindow();
            return true;
        }
        finally { SetThreadDpiAwarenessContext(previous); }
    }

    public static BloodTitlebarProbe Run(Process app, IntPtr hwnd)
    {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (previous == IntPtr.Zero) throw new InvalidOperationException("Per-monitor V2 DPI awareness is required.");
        try {
            var probe = new BloodTitlebarProbe(app, hwnd);
            Console.WriteLine(probe.Verify());
            return probe;
        }
        finally {
            if (SetThreadDpiAwarenessContext(previous) == IntPtr.Zero)
                throw new InvalidOperationException("Could not restore the thread DPI context.");
        }
    }
}
'@

function Save-PreviewWindow($Probe, $Destination) {
    Add-Type -AssemblyName System.Drawing
    $bitmap = [Drawing.Bitmap]::new($Probe.Width, $Probe.Height, [Drawing.Imaging.PixelFormat]::Format32bppRgb)
    try {
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        try {
            $dc = $graphics.GetHdc()
            try { $rendered = $Probe.Capture($dc) }
            finally { $graphics.ReleaseHdc($dc) }
        } finally { $graphics.Dispose() }
        if (-not $rendered) { throw 'PrintWindow could not render the preview.' }
        $tones = [Collections.Generic.HashSet[int]]::new()
        for ($y = 0; $y -lt [Math]::Min(80, $Probe.Height); $y += 2) {
            for ($x = 0; $x -lt $Probe.Width; $x += 3) {
                $null = $tones.Add($bitmap.GetPixel($x, $y).ToArgb())
            }
        }
        if ($tones.Count -lt 24) { throw 'Preview capture has too few colors.' }
        $stream = [IO.File]::Open($Destination, [IO.FileMode]::CreateNew)
        try { $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png) }
        finally { $stream.Dispose() }
    } finally { $bitmap.Dispose() }
}

$folder = Join-Path ([IO.Path]::GetTempPath()) ("blood-caption-" + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $folder
$preview = [Diagnostics.Process]::new()
$started = $false
$verified = $false
try {
    $preview.StartInfo.UseShellExecute = $false
    $preview.StartInfo.FileName = $program.FullName
    $preview.StartInfo.WorkingDirectory = $folder
    foreach ($key in 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP') {
        $preview.StartInfo.EnvironmentVariables[$key] = $folder
    }
    $preview.StartInfo.EnvironmentVariables['BLOOD_UI_FORCE_WARP'] = '1'
    $started = $preview.Start()
    if (-not $started) { throw 'Blood did not start.' }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $reason = 'The window did not open.'
    while ($watch.Elapsed.TotalSeconds -lt 60) {
        if ($preview.WaitForExit(100)) { throw "Preview exited with code $($preview.ExitCode)." }
        $preview.Refresh()
        if ($preview.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        try {
            $probe = [BloodTitlebarProbe]::Run($preview, $preview.MainWindowHandle)
            if ($Capture) {
                Save-PreviewWindow $probe $Capture
            }
            $verified = $true
            return
        } catch {
            $reason = $_.Exception.GetBaseException().Message
        }
    }
    throw "Windows caption failed. $reason"
} finally {
    try {
        if ($started -and -not $preview.HasExited) {
            $null = $preview.CloseMainWindow()
            if (-not $preview.WaitForExit(8000)) {
                $preview.Kill()
                $null = $preview.WaitForExit(5000)
                if ($verified) { throw 'The preview did not close cleanly.' }
            }
        }
        if ($verified -and $preview.ExitCode -ne 0) { throw "Blood exited with code $($preview.ExitCode)." }
    } finally {
        $preview.Dispose()
        Remove-Item -LiteralPath $folder -Recurse -Force
    }
}

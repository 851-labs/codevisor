using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

sealed class AppWindow
{
    public IntPtr Handle;
    public int Pid;
    public long Started;
    public string Title, Executable, Name;
    public long Id { get { return Handle.ToInt64(); } }
    public Rectangle Bounds { get { return AppWindows.Bounds(Handle); } }

    public bool IsSame(AppWindow other)
    {
        return other.Handle == Handle && other.Pid == Pid && other.Started == Started;
    }

    public bool Matches(string query)
    {
        return String.Equals(query, Name, StringComparison.OrdinalIgnoreCase)
            || String.Equals(query, Executable, StringComparison.OrdinalIgnoreCase)
            || String.Equals(query, Path.GetFileName(Executable), StringComparison.OrdinalIgnoreCase);
    }

    public object Description()
    {
        return new { id = Executable, name = Name, path = Executable, pid = Pid, isRunning = true };
    }

    public object Preview()
    {
        if (!Available()) return null;
        try
        {
            var size = Bounds.Size;
            return new {
                id = Id, pid = Pid, started = Started.ToString(System.Globalization.CultureInfo.InvariantCulture),
                name = Name, width = size.Width, height = size.Height
            };
        }
        catch (InvalidOperationException) { return null; }
    }

    public bool Available()
    {
        int pid;
        AppWindows.GetWindowThreadProcessId(Handle, out pid);
        if (pid != Pid || !AppWindows.IsVisible(Handle) || AppWindows.IsIconic(Handle)) return false;
        try
        {
            using (var process = Process.GetProcessById(pid)) return process.StartTime.Ticks == Started;
        }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
    }
}

static class AppWindows
{
    static readonly string[] ProtectedApps = {
        "1password", "agilebits", "bitwarden", "lastpass", "dashlane", "keeper", "keepass",
        "credentialuibroker", "protonpass", "passwordsafe", "credentialmanager"
    };

    static bool Protected(string identity)
    {
        var normalized = identity.ToLowerInvariant().Replace(" ", "");
        return ProtectedApps.Any(normalized.Contains);
    }

    static void RequireAllowed(string identity)
    {
        if (Protected(identity)) throw new InvalidOperationException("This application is protected from Computer Use.");
    }

    delegate bool WindowCallback(IntPtr handle, IntPtr context);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(WindowCallback callback, IntPtr context);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out int processId);
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr handle, int attribute, out int value, int length);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr handle, out Rect rect);
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    public static Rectangle Bounds(IntPtr handle)
    {
        Rect rect;
        if (!GetWindowRect(handle, out rect)) throw new InvalidOperationException("Window closed");
        return Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
    }

    public static AppWindow Resolve(Arguments args, bool mayLaunch)
    {
        var app = args.Required("app").Trim();
        if (app.Length == 0) throw new ArgumentException("App name is required");
        RequireAllowed(app);
        var windows = Visible();
        var id = args.Number("window_id", 0);
        if (args.Has("window_id"))
        {
            var exact = windows.FirstOrDefault(w => w.Id == id && w.Matches(app));
            if (exact == null) throw new InvalidOperationException("The observed window is no longer available for this app.");
            return exact;
        }
        var existing = windows.FirstOrDefault(w => w.Matches(app));
        if (existing != null) return existing;
        var executable = Installed().FirstOrDefault(path =>
            String.Equals(Path.GetFileNameWithoutExtension(path), app, StringComparison.OrdinalIgnoreCase)
            || String.Equals(Path.GetFileName(path), app, StringComparison.OrdinalIgnoreCase)
            || String.Equals(Label(path), app, StringComparison.OrdinalIgnoreCase));
        if (executable == null && LocalExecutable(app)) executable = Path.GetFullPath(app);
        if (executable == null) throw new InvalidOperationException("Could not find a Windows app named " + app);
        RequireAllowed(executable);
        existing = windows.FirstOrDefault(w => w.Matches(executable));
        if (existing != null) return existing;
        if (!mayLaunch) throw new InvalidOperationException("Observe the app before sending input.");
        args.CheckBudget();
        using (Process.Start(new ProcessStartInfo(executable) { UseShellExecute = false }))
        {
            for (int i = 0; i < 100; i++)
            {
                Thread.Sleep(100);
                args.CheckBudget();
                var target = Visible().FirstOrDefault(w => w.Matches(executable) || w.Matches(app));
                if (target != null) return target;
            }
        }
        throw new InvalidOperationException("The application did not open a visible window.");
    }

    public static List<AppWindow> Visible()
    {
        var windows = new List<AppWindow>();
        EnumWindows(delegate(IntPtr handle, IntPtr context)
        {
            if (!IsVisible(handle)) return true;
            int pid;
            var title = new StringBuilder(1024);
            if (GetWindowText(handle, title, title.Capacity) == 0) return true;
            GetWindowThreadProcessId(handle, out pid);
            try
            {
                using (var process = Process.GetProcessById(pid))
                {
                    var path = process.MainModule.FileName;
                    if (Protected(path)) return true;
                    if (process.ProcessName == "explorer" && title.ToString() == "Program Manager") return true;
                    if (Bounds(handle).Width <= 0 || Bounds(handle).Height <= 0) return true;
                    windows.Add(new AppWindow {
                        Handle = handle, Pid = pid, Started = process.StartTime.Ticks,
                        Executable = path, Name = process.ProcessName, Title = title.ToString()
                    });
                }
            }
            catch (ArgumentException) {}
            catch (InvalidOperationException) {}
            catch (System.ComponentModel.Win32Exception) {}
            return true;
        }, IntPtr.Zero);
        return windows;
    }

    public static bool IsVisible(IntPtr handle)
    {
        int cloaked;
        return IsWindowVisible(handle) && (DwmGetWindowAttribute(handle, 14, out cloaked, 4) != 0 || cloaked == 0);
    }

    public static object Apps()
    {
        var running = new HashSet<string>(Visible().Select(w => w.Executable), StringComparer.OrdinalIgnoreCase);
        return Installed().Union(running, StringComparer.OrdinalIgnoreCase)
            .Where(path => !Protected(path))
            .Select(path => new { id = path, displayName = Label(path), path, isRunning = running.Contains(path) })
            .OrderBy(app => app.displayName).ToArray();
    }

    public static int WriteIcon(string path)
    {
        var app = Visible().FirstOrDefault(w => String.Equals(w.Executable, path, StringComparison.OrdinalIgnoreCase));
        if (app == null || !LocalExecutable(app.Executable)) return 1;
        using (var icon = Icon.ExtractAssociatedIcon(app.Executable))
        {
            if (icon == null) return 1;
            using (var bitmap = icon.ToBitmap())
            using (var bytes = new MemoryStream())
            {
                bitmap.Save(bytes, System.Drawing.Imaging.ImageFormat.Png);
                bytes.WriteTo(Console.OpenStandardOutput());
            }
        }
        return 0;
    }

    static bool LocalExecutable(string path)
    {
        return path != null && path.Length > 3 && Char.IsLetter(path[0]) && path[1] == ':' &&
            (path[2] == '\\' || path[2] == '/') && path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
            && File.Exists(path);
    }

    static string Label(string path)
    {
        try
        {
            var description = FileVersionInfo.GetVersionInfo(path).FileDescription;
            if (!String.IsNullOrWhiteSpace(description)) return description;
        }
        catch (IOException) {}
        catch (UnauthorizedAccessException) {}
        return Path.GetFileNameWithoutExtension(path);
    }

    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(int access, bool inherit, int processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int length);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    public static List<Rectangle> ProtectedAreas(Rectangle display)
    {
        var areas = new List<Rectangle>();
        var path = new StringBuilder(32768);
        EnumWindows(delegate(IntPtr handle, IntPtr context)
        {
            if (!IsWindowVisible(handle) || IsIconic(handle)) return true;
            Rect bounds;
            if (!GetWindowRect(handle, out bounds)) return true;
            var rect = Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom);
            if (!display.IntersectsWith(rect)) return true;
            int pid;
            GetWindowThreadProcessId(handle, out pid);
            var process = OpenProcess(0x1000, false, pid);
            try
            {
                int length = path.Capacity;
                if (process != IntPtr.Zero && QueryFullProcessImageName(process, 0, path, ref length)
                    && !Protected(path.ToString())) return true;
                rect.Offset(-display.Left, -display.Top);
                areas.Add(rect);
            }
            finally { if (process != IntPtr.Zero) CloseHandle(process); }
            return true;
        }, IntPtr.Zero);
        return areas;
    }

    static IEnumerable<string> Installed()
    {
        var apps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string name in new[] { "notepad", "calc", "mspaint", "taskmgr", "cmd", "WindowsPowerShell\\v1.0\\powershell" })
        {
            var path = Path.Combine(Environment.SystemDirectory, name + ".exe");
            if (LocalExecutable(path)) apps.Add(path);
        }
        foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
        foreach (var path in new[] { @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths", @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths" })
        using (var root = hive.OpenSubKey(path))
        {
            if (root == null) continue;
            foreach (var name in root.GetSubKeyNames())
            using (var entry = root.OpenSubKey(name))
            {
                if (entry == null) continue;
                var value = (entry.GetValue("") as string ?? "").Trim('"');
                if (LocalExecutable(value)) apps.Add(value);
            }
        }
        return apps;
    }
}

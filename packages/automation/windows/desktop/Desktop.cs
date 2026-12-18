using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

sealed class Desktop
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
    static readonly bool Interactive = Environment.UserInteractive && Process.GetCurrentProcess().SessionId > 0;
    readonly Recordings recordings = new Recordings();
    readonly Observations observations = new Observations();

    [DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
    [DllImport("user32.dll")]
    static extern bool CloseDesktop(IntPtr desktop);

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            RequireInteractiveDesktop();
            if (args.Length == 2 && args[0] == "icon") return AppWindows.WriteIcon(args[1]);
            if (args.Length == 1 && args[0] == "status")
            {
                var screen = SystemInformation.VirtualScreen;
                Console.WriteLine("{0}x{1}{2}", screen.Width, screen.Height, DesktopAudio.Available() ? "+audio" : "");
                return 0;
            }
            if (args.Length == 1 && args[0] == "audio")
            {
                DesktopAudio.Run();
                return 0;
            }
            if (args.Length == 1 && args[0] == "screen")
            {
                new ScreenSession().Run();
                return 0;
            }
            if (args.Length == 4 && args[0] == "preview")
            {
                var id = Int64.Parse(args[1], CultureInfo.InvariantCulture);
                var pid = Int32.Parse(args[2], CultureInfo.InvariantCulture);
                var started = Int64.Parse(args[3], CultureInfo.InvariantCulture);
                var window = AppWindows.Visible().Find(item => item.Id == id && item.Pid == pid && item.Started == started);
                if (window == null || !window.Available()) throw new InvalidOperationException("Window no longer available.");
                new ScreenSession(window).Run();
                return 0;
            }
            if (args.Length != 1 || (args[0] != "computer" && args[0] != "clipboard")) throw new ArgumentException("Unknown desktop mode");
            var desktop = new Desktop();
            using (desktop.recordings) desktop.Run(args[0] == "clipboard");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    public static void RequireInteractiveDesktop()
    {
        if (!Interactive)
            throw new InvalidOperationException("Start Codevisor in the signed-in Windows desktop session.");
        var input = OpenInputDesktop(0, false, 0x0100);
        if (input == IntPtr.Zero) throw new InvalidOperationException("Unlock the Windows desktop to continue.");
        CloseDesktop(input);
        if (Screen.AllScreens.Length == 0) throw new InvalidOperationException("No Windows display is connected.");
    }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint MsgWaitForMultipleObjectsEx(uint count, ref IntPtr handles, uint timeout, uint mask, uint flags);

    static string ReadRequest(StreamReader input)
    {
        const uint AllInput = 0x04FF, InputAvailable = 4;
        using (var line = input.ReadLineAsync())
        {
            var ready = ((IAsyncResult)line).AsyncWaitHandle;
            var handle = ready.SafeWaitHandle.DangerousGetHandle();
            while (!line.IsCompleted)
            {
                var result = MsgWaitForMultipleObjectsEx(1, ref handle, UInt32.MaxValue, AllInput, InputAvailable);
                if (result == 1) Application.DoEvents();
                else if (result != 0) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
            return line.GetAwaiter().GetResult();
        }
    }

    void Run(bool clipboard)
    {
        var utf8 = new UTF8Encoding(false);
        using (var input = new StreamReader(Console.OpenStandardInput(), utf8))
        using (var output = TextWriter.Synchronized(new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true }))
        using (var shared = clipboard ? new SharedClipboard(output) : null)
        {
            string line;
            while ((line = ReadRequest(input)) != null)
            {
                string id = null;
                try
                {
                    var message = Json.Deserialize<Dictionary<string, object>>(line);
                    id = (string)message["id"];
                    var type = (string)message["type"];
                    if (shared != null)
                    {
                        RequireInteractiveDesktop();
                        output.WriteLine(Json.Serialize(new { id, result = shared.Request(type, message) }));
                        continue;
                    }
                    if (type == "closeSession" || type == "finishTurn")
                    {
                        output.WriteLine(Json.Serialize(new { id, result = true }));
                        if (type == "closeSession") break;
                        continue;
                    }
                    RequireInteractiveDesktop();
                    var args = new Arguments((Dictionary<string, object>)message["arguments"]);
                    if (message.ContainsKey("budgetMs")) args.Budget = Convert.ToInt32(message["budgetMs"]);
                    var result = Tool((string)message["tool"], args);
                    output.WriteLine(Json.Serialize(new { id, result }));
                }
                catch (Exception error)
                {
                    output.WriteLine(Json.Serialize(new { id, error = error.Message }));
                }
            }
        }
    }

    object Tool(string tool, Arguments args)
    {
        if (tool == "list_apps") return Result(AppWindows.Apps());
        if (tool.Contains("recording")) return Result(recordings.Handle(tool, args));
        var window = AppWindows.Resolve(args, tool == "get_app_state" || tool == "find");
        if (tool == "get_app_state" || tool == "find")
        {
            recordings.Observed(window);
            return observations.Read(window, args, tool == "find");
        }
        return Result(Actions.Perform(tool, window, args, observations), null, window);
    }

    public static object Result(object value, byte[] png = null, AppWindow window = null)
    {
        var content = new List<object> { new { type = "text", text = Json.Serialize(value) } };
        if (png != null) content.Add(new { type = "image", mimeType = "image/png", data = Convert.ToBase64String(png) });
        return new { content, preview = window == null ? null : window.Preview() };
    }
}

sealed class Arguments
{
    readonly Dictionary<string, object> values;
    readonly Stopwatch watch = Stopwatch.StartNew();
    public int Budget = 25000;
    public Arguments(Dictionary<string, object> values) { this.values = values; }

    public void CheckBudget()
    {
        if (watch.ElapsedMilliseconds >= Budget) throw new TimeoutException("Windows desktop operation timed out.");
    }

    public bool Has(string key) { return values.ContainsKey(key) && values[key] != null; }

    public string Text(string key, string fallback = null)
    {
        if (!Has(key)) return fallback;
        var value = values[key] as string;
        if (value == null) throw new ArgumentException("Expected text for " + key);
        return value;
    }

    public string Required(string key)
    {
        var value = Text(key);
        if (value == null) throw new ArgumentException(key + " is required");
        return value;
    }

    public bool Flag(string key, bool fallback = false)
    {
        return Has(key) ? (bool)values[key] : fallback;
    }

    public double Number(string key, double fallback)
    {
        return Has(key) ? Convert.ToDouble(values[key], CultureInfo.InvariantCulture) : fallback;
    }

    public int Integer(string key, int fallback, int min, int max)
    {
        var value = Number(key, fallback);
        if (value < min || value > max || value != Math.Truncate(value))
            throw new ArgumentException("Invalid " + key);
        return (int)value;
    }

    public string[] Keys()
    {
        if (Has("key") == Has("keys")) throw new ArgumentException("Specify one key or a sequence of keys");
        if (Has("key")) return new[] { Required("key") };
        var keys = (object[])values["keys"];
        if (keys.Length < 1 || keys.Length > 32) throw new ArgumentException("Provide 1 to 32 keys");
        return Array.ConvertAll(keys, key => (string)key);
    }
}

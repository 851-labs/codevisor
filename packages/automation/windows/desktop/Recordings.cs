using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

sealed class Recordings : IDisposable
{
    readonly Dictionary<string, Recording> sessions = new Dictionary<string, Recording>();
    readonly Dictionary<long, AppWindow> windows = new Dictionary<long, AppWindow>();
    readonly Dictionary<int, string> displays = new Dictionary<int, string>();

    public void Observed(AppWindow window) { windows[window.Id] = window; }

    public object Handle(string tool, Arguments args)
    {
        switch (tool)
        {
            case "list_recording_targets": return Targets();
            case "start_recording": return Start(args);
            case "recording_status":
                if (!args.Has("recording_id"))
                    return new { recordings = sessions.Values.Select(r => r.Status()).ToArray() };
                return Lookup(args).Status();
            case "stop_recording":
                var session = Lookup(args);
                session.Stop();
                return session.Status();
            default: throw new ArgumentException("Unknown recording operation.");
        }
    }

    Recording Lookup(Arguments args)
    {
        Recording recording;
        if (!sessions.TryGetValue(args.Required("recording_id"), out recording))
            throw new InvalidOperationException("No such recording in this session.");
        return recording;
    }

    object Targets()
    {
        var available = AppWindows.Visible().Where(w => !AppWindows.IsIconic(w.Handle)).ToArray();
        foreach (var window in available) Observed(window);
        displays.Clear();
        return new {
            windows = available.Select(w => new { windowId = w.Id, title = w.Title, app = w.Name, pid = w.Pid,
                width = w.Bounds.Width, height = w.Bounds.Height }).ToArray(),
            displays = Screen.AllScreens.Select((d, i) => {
                displays[i + 1] = d.DeviceName;
                return new { displayId = i + 1, name = d.DeviceName, width = d.Bounds.Width,
                    height = d.Bounds.Height, isMain = d.Primary };
            }).ToArray()
        };
    }

    object Start(Arguments args)
    {
        if (args.Has("window_id") == args.Has("display_id"))
            throw new ArgumentException("Choose one window_id or display_id.");
        if (sessions.Values.Any(r => r.Running))
            throw new InvalidOperationException("Stop the current recording before starting another.");
        AppWindow window = null;
        Screen display = null;
        if (args.Has("window_id"))
        {
            if (!windows.TryGetValue((long)args.Number("window_id", 0), out window)
                || !AppWindows.Visible().Any(w => w.IsSame(window)))
                throw new InvalidOperationException("Observe this window before recording it.");
        }
        else
        {
            string name;
            displays.TryGetValue(args.Integer("display_id", 0, 1, Int32.MaxValue), out name);
            display = Screen.AllScreens.FirstOrDefault(d => d.DeviceName == name);
            if (display == null) throw new InvalidOperationException("List recording targets before recording this display.");
        }
        var recording = new Recording(window, display, args);
        try { recording.Start(); }
        catch { recording.Dispose(); throw; }
        sessions.Add(recording.Id, recording);
        return recording.Status();
    }

    public void Dispose()
    {
        foreach (var session in sessions.Values) session.Dispose();
    }
}

sealed class Recording : IDisposable
{
    public readonly string Id = Guid.NewGuid().ToString("N");
    readonly AppWindow window;
    readonly Screen display;
    readonly bool cursor;
    readonly int width, height, fps, duration;
    readonly string path;
    readonly Process encoder = new Process();
    readonly ManualResetEvent ready = new ManualResetEvent(false);
    readonly ManualResetEvent stop = new ManualResetEvent(false);
    readonly Thread worker;
    readonly Stopwatch elapsed = new Stopwatch();
    volatile string error, reason, encoderError;
    volatile int frames;
    const long MaxBytes = 100000000;
    const int FinalizeTimeoutMs = 15000;

    public Recording(AppWindow window, Screen display, Arguments args)
    {
        this.window = window;
        this.display = display;
        cursor = args.Flag("show_cursor", true);
        var max = args.Integer("max_dimension", 1920, 640, 3840);
        fps = args.Integer("fps", 30, 1, 60);
        duration = args.Integer("max_duration_seconds", 60, 1, 300);
        Rectangle bounds = Bounds();
        var scale = Math.Min(1, (double)max / Math.Max(bounds.Width, bounds.Height));
        width = Math.Max(2, (int)(bounds.Width * scale) & ~1);
        height = Math.Max(2, (int)(bounds.Height * scale) & ~1);
        var directory = Environment.GetEnvironmentVariable("CODEVISOR_RECORDING_DIRECTORY");
        Directory.CreateDirectory(directory);
        path = Path.Combine(directory, "Recording-" + Id + ".mp4");
        var executable = Environment.GetEnvironmentVariable("CODEVISOR_FFMPEG");
        if (!File.Exists(executable)) throw new InvalidOperationException("Install the Windows FFmpeg runtime to record.");
        var arguments = String.Format(CultureInfo.InvariantCulture,
            "-hide_banner -loglevel error -nostdin -f rawvideo -pixel_format bgra -video_size {0}x{1} " +
            "-framerate {2} -use_wallclock_as_timestamps 1 -i pipe:0 -an -c:v libx264 -preset veryfast " +
            "-threads 2 -pix_fmt yuv420p -movflags +faststart -fs {3} -n \"{4}\"", width, height, fps, MaxBytes - 1048576, path);
        encoder.StartInfo = new ProcessStartInfo(executable, arguments) {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardError = true,
            StandardErrorEncoding = System.Text.Encoding.UTF8
        };
        encoder.ErrorDataReceived += (sender, line) => {
            if (encoderError != null || String.IsNullOrWhiteSpace(line.Data)) return;
            var message = line.Data.Replace(path, "(recording)").Trim();
            if (message.StartsWith("[", StringComparison.Ordinal) && message.IndexOf(']') >= 0)
                message = message.Substring(message.IndexOf(']') + 1).TrimStart();
            if (message.Length == 0) return;
            encoderError = message.Substring(0, Math.Min(300, message.Length));
        };
        worker = new Thread(Encode) { IsBackground = true };
    }

    public bool Running { get { return worker.IsAlive; } }

    public void Start()
    {
        encoder.Start();
        encoder.BeginErrorReadLine();
        worker.Start();
        if (!ready.WaitOne(8000)) throw new TimeoutException("Could not start screen capture.");
        if (error != null) throw new InvalidOperationException(error);
    }

    public void Stop()
    {
        stop.Set();
        if (!Running || worker.Join(FinalizeTimeoutMs + 2000)) return;
        if (!encoder.HasExited) encoder.Kill();
        if (!worker.Join(2000)) throw new TimeoutException("Screen recording did not finish.");
    }

    public object Status()
    {
        var active = Running;
        var size = File.Exists(path) ? new FileInfo(path).Length : 0;
        var status = active ? "recording" : "stopped";
        if (!active && error != null) status = "failed";
        return new {
            recordingId = Id, status, error, reason,
            durationSeconds = elapsed.Elapsed.TotalSeconds, width, height, fps, frames,
            file = status != "stopped" ? null : new { path, name = Path.GetFileName(path), sizeBytes = size, mimeType = "video/mp4" }
        };
    }

    void Encode()
    {
        try
        {
            using (var input = encoder.StandardInput.BaseStream)
            {
                var bytes = new byte[width * height * 4];
                using (var target = new Bitmap(width, height, PixelFormat.Format32bppRgb))
                {
                    elapsed.Start();
                    while (!stop.WaitOne(0) && !encoder.HasExited)
                    {
                        if (elapsed.Elapsed.TotalSeconds >= duration) { reason = "duration"; break; }
                        Desktop.RequireInteractiveDesktop();
                        CaptureFrame(target, bytes);
                        input.Write(bytes, 0, bytes.Length);
                        frames++;
                        ready.Set();
                        var delay = frames * 1000 / fps - (int)elapsed.ElapsedMilliseconds;
                        if (delay > 0) stop.WaitOne(delay);
                    }
                }
            }
        }
        catch (Exception e) { reason = e.Message; }
        finally
        {
            elapsed.Stop();
            try
            {
                error = FinishEncoding();
                if (error != null) File.Delete(path);
            }
            catch (Exception e) { error = e.Message; }
            finally { ready.Set(); }
        }
    }

    string FinishEncoding()
    {
        var timedOut = !encoder.WaitForExit(FinalizeTimeoutMs);
        if (timedOut && !encoder.HasExited) encoder.Kill();
        encoder.WaitForExit();
        if (timedOut) return "FFmpeg timed out finishing the recording.";
        if (encoder.ExitCode != 0)
        {
            var failure = "FFmpeg exited with code " + encoder.ExitCode + ".";
            return encoderError == null ? failure : failure + " " + encoderError;
        }
        if (frames == 0) return reason ?? "No video frames were captured.";
        var file = new FileInfo(path);
        if (!file.Exists || file.Length == 0) return "FFmpeg produced no video file.";
        if (file.Length > MaxBytes) return "The recording exceeded the 100 MB limit.";
        return null;
    }

    void CaptureFrame(Bitmap target, byte[] bytes)
    {
        var bounds = Bounds();
        var hidden = window == null ? AppWindows.ProtectedAreas(bounds) : null;
        using (var image = Capture.Frame(window, bounds, cursor))
        {
            if (hidden != null)
            {
                hidden.AddRange(AppWindows.ProtectedAreas(bounds));
                using (var graphics = Graphics.FromImage(image))
                    foreach (var area in hidden) graphics.FillRectangle(Brushes.Black, area);
            }
            Draw(image, target, bytes);
        }
    }

    Rectangle Bounds()
    {
        if (window != null) return window.Bounds;
        var current = Screen.AllScreens.FirstOrDefault(d => d.DeviceName == display.DeviceName);
        if (current == null) throw new InvalidOperationException("Display disconnected.");
        return current.Bounds;
    }

    void Draw(Bitmap image, Bitmap target, byte[] bytes)
    {
        using (var g = Graphics.FromImage(target))
        {
            double scale = Math.Min((double)width / image.Width, (double)height / image.Height);
            var w = (int)Math.Round(image.Width * scale);
            var h = (int)Math.Round(image.Height * scale);
            g.Clear(Color.Black);
            g.DrawImage(image, (width - w) / 2, (height - h) / 2, w, h);
        }
        var bits = target.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try { Marshal.Copy(bits.Scan0, bytes, 0, bytes.Length); }
        finally { target.UnlockBits(bits); }
    }

    public void Dispose()
    {
        Stop();
        encoder.Dispose();
        ready.Dispose();
        stop.Dispose();
    }
}

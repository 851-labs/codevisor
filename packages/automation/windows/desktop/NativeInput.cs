using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;

static class NativeInput
{
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct Input
    {
        [FieldOffset(0)] public int Type;
        [FieldOffset(8)] public ushort Key;
        [FieldOffset(10)] public ushort Scan;
        [FieldOffset(12)] public int KeyFlags;
        [FieldOffset(8)] public int MouseX;
        [FieldOffset(12)] public int MouseY;
        [FieldOffset(16)] public int MouseData;
        [FieldOffset(20)] public int MouseFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct GuiThread
    {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rectangle CaretRect;
    }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern short VkKeyScan(char character);
    [DllImport("user32.dll")]
    static extern uint MapVirtualKey(uint key, int mode);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool PostMessage(IntPtr handle, int message, IntPtr wparam, IntPtr lparam);
    [DllImport("user32.dll")]
    static extern bool GetGUIThreadInfo(uint threadId, ref GuiThread info);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, int flags);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out Point point);

    public static void Raise(IntPtr window)
    {
        if (!SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, 1 | 2 | 16 | 0x4000))
            throw new InvalidOperationException("Could not raise the window.");
    }

    public static IntPtr Focus(AppWindow window)
    {
        int pid;
        var thread = AppWindows.GetWindowThreadProcessId(window.Handle, out pid);
        if (pid != window.Pid) throw new InvalidOperationException("The target window closed.");
        var gui = new GuiThread { Size = Marshal.SizeOf(typeof(GuiThread)) };
        if (GetGUIThreadInfo(thread, ref gui) && gui.Focus != IntPtr.Zero && Capture.GetAncestor(gui.Focus, 2) == window.Handle)
            return gui.Focus;
        return window.Handle;
    }

    public static void Post(IntPtr window, int message, int key, int data)
    {
        if (window == IntPtr.Zero || !PostMessage(window, message, new IntPtr(key), new IntPtr(data)))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    public static void Key(int key, bool down, bool unicode = false)
    {
        bool extended = (key >= 33 && key <= 46) || key == 91 || key == 92 || key == 163 || key == 165;
        int scan = unicode ? key : (int)MapVirtualKey((uint)key, 0);
        int flags = unicode ? 4 : 0;
        if (!unicode && extended) flags |= 1;
        if (!down) flags |= 2;
        Send(new Input { Type = 1, Key = (ushort)(unicode ? 0 : key), Scan = (ushort)scan, KeyFlags = flags });
    }

    public static void MovePointer(Size desktop, int x, int y)
    {
        const int Move = 0x0001, VirtualDesktop = 0x4000, Absolute = 0x8000;
        Send(new Input
        {
            MouseX = AbsolutePixelCenter(x, desktop.Width),
            MouseY = AbsolutePixelCenter(y, desktop.Height),
            MouseFlags = Move | VirtualDesktop | Absolute
        });
    }

    static int AbsolutePixelCenter(int pixel, int size)
    {
        const int Range = 1 << 16;
        return (int)(((long)Math.Min(pixel, size - 1) * Range + Range / 2) / size);
    }

    public static void Mouse(int flags, int data = 0)
    {
        Send(new Input { MouseFlags = flags, MouseData = data });
    }

    static void Send(Input input)
    {
        if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input))) != 1)
            throw new InvalidOperationException("Windows refused input. Verify the desktop and app permission level.");
    }
}

sealed class Foreground : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public int Size; public uint Time; }
    [DllImport("user32.dll")]
    static extern bool GetLastInputInfo(ref LastInput input);

    readonly Mutex mutex = new Mutex(false, @"Local\CodevisorDesktopInput");
    readonly Stopwatch elapsed = Stopwatch.StartNew();
    readonly AppWindow window;
    readonly IntPtr previous;
    readonly Point cursor;
    bool owned;
    static uint lastSent;
    uint initial;

    public Foreground(AppWindow target)
    {
        window = target;
        previous = AppWindows.GetForegroundWindow();
        NativeInput.GetCursorPos(out cursor);
        try
        {
            try { owned = mutex.WaitOne(0); }
            catch (AbandonedMutexException) { owned = true; }
            initial = Last();
            var idle = unchecked((uint)Environment.TickCount - initial);
            if (!owned || (initial != lastSent && idle < 2000))
                throw new InvalidOperationException("Foreground busy. Try a background action.");
            if (AppWindows.IsIconic(window.Handle)) NativeInput.ShowWindowAsync(window.Handle, 9);
            if (window.Handle != previous) NativeInput.SetForegroundWindow(window.Handle);
            Check();
        }
        catch
        {
            if (owned) mutex.ReleaseMutex();
            mutex.Dispose();
            throw;
        }
    }

    public void Check()
    {
        if (elapsed.ElapsedMilliseconds >= 8000)
            throw new TimeoutException("Foreground action timed out. Verify the result before continuing.");
        if (AppWindows.GetForegroundWindow() != window.Handle)
            throw new InvalidOperationException("The target window does not have foreground focus.");
        uint current = Last();
        if (current != initial && current != lastSent)
            throw new InvalidOperationException("Foreground input was interrupted.");
    }

    public void Sent() { lastSent = Last(); }

    public void Hold(int duration)
    {
        var end = elapsed.ElapsedMilliseconds + duration;
        while (elapsed.ElapsedMilliseconds < end)
        {
            Check();
            Thread.Sleep((int)Math.Max(1, Math.Min(25, end - elapsed.ElapsedMilliseconds)));
        }
    }

    public void Dispose()
    {
        try
        {
            if (Last() != lastSent || AppWindows.GetForegroundWindow() != window.Handle) return;
            NativeInput.SetCursorPos(cursor.X, cursor.Y);
            if (previous != IntPtr.Zero && previous != window.Handle) NativeInput.SetForegroundWindow(previous);
            Sent();
        }
        finally
        {
            mutex.ReleaseMutex();
            mutex.Dispose();
        }
    }

    static uint Last()
    {
        var input = new LastInput { Size = Marshal.SizeOf(typeof(LastInput)) };
        if (!GetLastInputInfo(ref input)) throw new InvalidOperationException("Could not check foreground input.");
        return input.Time;
    }
}

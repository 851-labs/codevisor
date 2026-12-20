using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

static class Capture
{
    [DllImport("user32.dll")]
    static extern bool PrintWindow(IntPtr window, IntPtr target, uint flags);

    [DllImport("user32.dll")]
    static extern bool GetCursorInfo(ref CursorInfo info);
    [DllImport("user32.dll")]
    static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr cursor, int width, int height,
        int frame, IntPtr brush, int flags);
    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr handle, int flags);

    [StructLayout(LayoutKind.Sequential)]
    struct CursorInfo
    {
        public int Size, Flags;
        public IntPtr Cursor;
        public Point Position;
    }

    public static byte[] Screenshot(AppWindow window, Rectangle bounds)
    {
        using (var image = Frame(window, bounds, false))
        using (var buffer = new MemoryStream())
        {
            image.Save(buffer, ImageFormat.Png);
            return buffer.ToArray();
        }
    }

    public static Bitmap Frame(AppWindow window, Rectangle bounds, bool cursor)
    {
        Validate(bounds);
        var image = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppRgb);
        try
        {
            using (var g = Graphics.FromImage(image))
            {
                if (window == null)
                    g.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size, CopyPixelOperation.SourceCopy);
                else
                {
                    var dc = g.GetHdc();
                    try { DrawWindow(dc, window, bounds); }
                    finally { g.ReleaseHdc(dc); }
                }
                if (cursor)
                {
                    var dc = g.GetHdc();
                    try { DrawCursor(dc, window, bounds); }
                    finally { g.ReleaseHdc(dc); }
                }
            }
            return image;
        }
        catch
        {
            image.Dispose();
            throw;
        }
    }

    public static void Validate(Rectangle bounds)
    {
        if (bounds.Width <= 0 || bounds.Height <= 0 || (long)bounds.Width * bounds.Height > 33554432)
            throw new InvalidOperationException("The capture area is empty or too large.");
    }

    public static void DrawWindow(IntPtr dc, AppWindow window, Rectangle bounds)
    {
        if (!window.Available() || window.Bounds != bounds)
            throw new InvalidOperationException("Window closed, moved or minimized. Observe it again before capturing.");
        if (!PrintWindow(window.Handle, dc, 2) || !window.Available())
            throw new InvalidOperationException("This window cannot be captured.");
    }

    public static IntPtr CursorAt(AppWindow window, Rectangle bounds, out Point position)
    {
        var info = new CursorInfo { Size = Marshal.SizeOf(typeof(CursorInfo)) };
        position = Point.Empty;
        if (!GetCursorInfo(ref info) || info.Flags != 1 || !bounds.Contains(info.Position)) return IntPtr.Zero;
        if (window != null && GetAncestor(WindowFromPoint(info.Position), 2) != window.Handle) return IntPtr.Zero;
        position = new Point(info.Position.X - bounds.X, info.Position.Y - bounds.Y);
        return info.Cursor;
    }

    public static void DrawCursor(IntPtr dc, AppWindow window, Rectangle bounds)
    {
        Point position;
        var handle = CursorAt(window, bounds, out position);
        if (handle == IntPtr.Zero) return;
        using (var cursor = new Cursor(handle))
        {
            var hot = cursor.HotSpot;
            DrawIconEx(dc, position.X - hot.X, position.Y - hot.Y, handle, 0, 0, 0, IntPtr.Zero, 3);
        }
    }
}

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

sealed class ScreenSurface : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct BitmapInfo
    {
        public int HeaderSize, Width, Height;
        public short Planes, BitsPerPixel;
        public int Compression, ImageSize, XPels, YPels, Colors, ImportantColors;
    }

    [DllImport("user32.dll")]
    static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")]
    static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")]
    static extern IntPtr CreateCompatibleDC(IntPtr source);
    [DllImport("gdi32.dll")]
    static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")]
    static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage,
        out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")]
    static extern IntPtr SelectObject(IntPtr dc, IntPtr bitmap);
    [DllImport("gdi32.dll")]
    static extern bool DeleteObject(IntPtr bitmap);
    [DllImport("gdi32.dll")]
    static extern bool BitBlt(IntPtr dest, int x, int y, int width, int height,
        IntPtr source, int left, int top, int operation);
    [DllImport("gdi32.dll")]
    static extern bool GdiFlush();
    [DllImport("msvcrt.dll", CallingConvention = CallingConvention.Cdecl)]
    static extern int memcmp(IntPtr left, IntPtr right, UIntPtr length);

    public readonly Size Size;
    public readonly int Stride;
    public readonly byte[] Previous;
    DesktopDuplication duplication;
    bool useGdi;
    GCHandle pinned;
    IntPtr dc, bitmap, previousBitmap, pixels, last;

    public ScreenSurface(Size size)
    {
        Capture.Validate(new Rectangle(Point.Empty, size));
        Size = size;
        Stride = size.Width * 4;
        Previous = new byte[Stride * size.Height];
        var info = new BitmapInfo {
            HeaderSize = Marshal.SizeOf(typeof(BitmapInfo)),
            Width = size.Width, Height = -size.Height, Planes = 1, BitsPerPixel = 32
        };
        try
        {
            pinned = GCHandle.Alloc(Previous, GCHandleType.Pinned);
            last = pinned.AddrOfPinnedObject();
            dc = CreateCompatibleDC(IntPtr.Zero);
            if (dc != IntPtr.Zero) bitmap = CreateDIBSection(dc, ref info, 0, out pixels, IntPtr.Zero, 0);
            if (bitmap != IntPtr.Zero) previousBitmap = SelectObject(dc, bitmap);
            if (previousBitmap == IntPtr.Zero || pixels == IntPtr.Zero)
                throw new InvalidOperationException("Could not allocate the Windows screen buffer.");
        }
        catch { Dispose(); throw; }
    }

    public void CaptureFrame(AppWindow window, Rectangle bounds, bool cursor)
    {
        if (window == null && TryDuplication(bounds, cursor)) return;
        if (window == null) CopyScreen(bounds);
        else Capture.DrawWindow(dc, window, bounds);
        if (cursor) Capture.DrawCursor(dc, window, bounds);
        if (!GdiFlush()) throw new InvalidOperationException("Could not capture the Windows desktop.");
    }

    bool TryDuplication(Rectangle bounds, bool cursor)
    {
        if (useGdi) return false;
        if (cursor || bounds.Location != Point.Empty || System.Windows.Forms.SystemInformation.MonitorCount != 1)
        {
            if (duplication != null) duplication.Dispose();
            duplication = null;
            return false;
        }
        if (duplication == null) duplication = new DesktopDuplication(Size);
        if (duplication.TryCapture(pixels)) return true;
        duplication.Dispose();
        duplication = null;
        useGdi = true;
        return false;
    }

    void CopyScreen(Rectangle bounds)
    {
        var source = GetDC(IntPtr.Zero);
        try
        {
            if (source == IntPtr.Zero || !BitBlt(dc, 0, 0, Size.Width, Size.Height, source,
                bounds.X, bounds.Y, (int)CopyPixelOperation.SourceCopy))
                throw new InvalidOperationException("Could not copy the Windows desktop.");
        }
        finally { if (source != IntPtr.Zero) ReleaseDC(IntPtr.Zero, source); }
    }

    public Bitmap View(Rectangle region)
    {
        return new Bitmap(region.Width, region.Height, Stride, PixelFormat.Format32bppRgb,
            pixels + Offset(region));
    }

    public bool Changed(Rectangle region, int fromRow = 0)
    {
        if (region.Top + fromRow < 0 || region.Bottom + fromRow > Size.Height) return true;
        int offset = Offset(region);
        IntPtr source = last + (region.Top + fromRow) * Stride + region.Left * 4;
        int length = region.Width * 4;
        if (length == Stride)
            return memcmp(source, pixels + offset, (UIntPtr)(uint)(length * region.Height)) != 0;
        for (int row = 0; row < region.Height; row++, offset += Stride)
            if (memcmp(source + row * Stride, pixels + offset, (UIntPtr)(uint)length) != 0) return true;
        return false;
    }

    public void Remember(Rectangle region)
    {
        int offset = Offset(region);
        if (region.Width == Size.Width)
        {
            Marshal.Copy(pixels + offset, Previous, offset, region.Height * Stride);
            return;
        }
        for (int row = 0; row < region.Height; row++, offset += Stride)
            Marshal.Copy(pixels + offset, Previous, offset, region.Width * 4);
    }

    public int Offset(Rectangle region) { return region.Top * Stride + region.Left * 4; }

    public void Dispose()
    {
        if (duplication != null) duplication.Dispose();
        if (previousBitmap != IntPtr.Zero) SelectObject(dc, previousBitmap);
        if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
        if (dc != IntPtr.Zero) DeleteDC(dc);
        previousBitmap = bitmap = dc = IntPtr.Zero;
        if (pinned.IsAllocated) pinned.Free();
    }
}

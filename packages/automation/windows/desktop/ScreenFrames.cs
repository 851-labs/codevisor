using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;

sealed class ScreenFrames : IDisposable
{
    static readonly ImageCodecInfo Jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
    const int Tile = 64, MaxEdge = 1024;
    readonly List<Rectangle> regions = new List<Rectangle>();
    readonly Dictionary<int, int> above = new Dictionary<int, int>();
    readonly ScreenPalette palette = new ScreenPalette();
    readonly MemoryStream jpeg = new MemoryStream();
    ScreenSurface surface;

    public bool Tight, CanCopy;
    readonly ScreenScroll scroll = new ScreenScroll();
    public ScreenScroll Copy { get; private set; }
    public int Quality = 86;

    public List<Rectangle> CaptureChanges(AppWindow window, Rectangle bounds, Rectangle area, bool incremental, bool cursor)
    {
        if (surface == null || surface.Size != bounds.Size)
        {
            if (surface != null) surface.Dispose();
            surface = new ScreenSurface(bounds.Size);
            incremental = false;
        }
        surface.CaptureFrame(window, bounds, cursor);
        regions.Clear();
        Copy = null;
        above.Clear();
        if (incremental && !surface.Changed(area)) return regions;

        int step = incremental ? Tile : MaxEdge;
        for (int y = area.Top; y < area.Bottom; y += step)
        {
            int height = Math.Min(step, area.Bottom - y);
            var strip = new Rectangle(area.Left, y, area.Width, height);
            if (incremental && !surface.Changed(strip)) continue;
            Rectangle run = Rectangle.Empty;
            for (int x = area.Left; x < area.Right; x += step)
            {
                var block = new Rectangle(x, y, Math.Min(step, area.Right - x), height);
                if (incremental && !surface.Changed(block)) continue;
                if (run.Width > 0 && run.Right == x && run.Width + block.Width <= MaxEdge)
                    run.Width += block.Width;
                else
                {
                    Append(run);
                    run = block;
                }
            }
            Append(run);
        }
        if (incremental)
            for (int i = 0; i < regions.Count; i++) regions[i] = Trim(regions[i]);
        if (incremental && CanCopy)
        {
            scroll.Find(surface, regions);
            if (!scroll.Target.IsEmpty) Copy = scroll;
        }
        foreach (var region in regions) surface.Remember(region);
        return regions;
    }

    Rectangle Trim(Rectangle box)
    {
        int left = box.Left, top = box.Top, right = box.Right, bottom = box.Bottom;
        for (int n = Tile / 2; n > 0; n /= 2)
        {
            if (bottom - top > n && !surface.Changed(Rectangle.FromLTRB(left, top, right, top + n))) top += n;
            if (bottom - top > n && !surface.Changed(Rectangle.FromLTRB(left, bottom - n, right, bottom))) bottom -= n;
            if (right - left > n && !surface.Changed(Rectangle.FromLTRB(left, top, left + n, bottom))) left += n;
            if (right - left > n && !surface.Changed(Rectangle.FromLTRB(right - n, top, right, bottom))) right -= n;
        }
        return Rectangle.FromLTRB(left, top, right, bottom);
    }

    void Append(Rectangle run)
    {
        if (run.IsEmpty) return;
        int index;
        if (above.TryGetValue(run.X, out index))
        {
            var prior = regions[index];
            if (prior.Bottom == run.Y && prior.Width == run.Width && prior.Height + run.Height <= MaxEdge)
            {
                prior.Height += run.Height;
                regions[index] = prior;
                return;
            }
        }
        above[run.X] = regions.Count;
        regions.Add(run);
    }

    public int Write(Rectangle region, Stream output, int qualityLimit)
    {
        if (!Tight)
        {
            int start = surface.Offset(region);
            for (int y = 0; y < region.Height; y++)
                output.Write(surface.Previous, start + y * surface.Stride, region.Width * 4);
            return region.Width * region.Height * 4;
        }
        int encoded = palette.TryWrite(surface, region, output, jpeg);
        if (encoded > 0) return encoded;
        jpeg.SetLength(0);
        using (var view = surface.View(region))
        using (var options = new EncoderParameters(1))
        {
            options.Param[0] = new EncoderParameter(Encoder.Quality, (long)Math.Min(Quality, qualityLimit));
            view.Save(jpeg, Jpeg, options);
        }
        output.WriteByte(0x90);
        WriteLength(output, (int)jpeg.Length);
        jpeg.WriteTo(output);
        return (int)jpeg.Length;
    }

    public void Dispose()
    {
        if (surface != null) surface.Dispose();
        jpeg.Dispose();
    }

    public static void WriteLength(Stream output, int length)
    {
        if (length > 4194303) throw new InvalidDataException("Frame too large.");
        for (int i = 0; i < 2 && length >= 128; i++)
        {
            output.WriteByte((byte)(length | 128));
            length >>= 7;
        }
        output.WriteByte((byte)length);
    }
}

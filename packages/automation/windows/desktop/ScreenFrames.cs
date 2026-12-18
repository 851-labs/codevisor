using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

sealed class ScreenFrames
{
    static readonly ImageCodecInfo Jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
    const int Block = 128;
    byte[] pixels, last;
    int stride;
    public bool Tight, Idle;
    public long Quality = 86;

    public void Reset() { pixels = last = null; }

    public List<Rectangle> Changed(Bitmap image, Rectangle area, bool incremental)
    {
        var bits = image.LockBits(new Rectangle(Point.Empty, image.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try
        {
            stride = bits.Stride;
            if (pixels == null)
            {
                pixels = new byte[stride * image.Height];
                last = new byte[pixels.Length];
                incremental = false;
            }
            Marshal.Copy(bits.Scan0, pixels, 0, pixels.Length);
        }
        finally { image.UnlockBits(bits); }
        var regions = new List<Rectangle>();
        var step = incremental ? Block : 1024;
        for (int y = area.Top; y < area.Bottom; y += step)
        {
            for (int x = area.Left; x < area.Right; x += step)
            {
                var block = new Rectangle(x, y, Math.Min(step, area.Right - x), Math.Min(step, area.Bottom - y));
                if (incremental && !Different(block)) continue;
                Remember(block);
                if (regions.Count > 0)
                {
                    var prior = regions[regions.Count - 1];
                    if (prior.Y == y && prior.Right == x && prior.Width + block.Width <= 1024)
                    {
                        regions[regions.Count - 1] = Rectangle.Union(prior, block);
                        continue;
                    }
                }
                regions.Add(block);
            }
        }
        Idle = regions.Count == 0;
        return regions;
    }

    public void Write(Bitmap frame, Rectangle region, Stream output)
    {
        if (!Tight)
        {
            for (int y = region.Top; y < region.Bottom; y++)
                output.Write(pixels, y * stride + region.X * 4, region.Width * 4);
            return;
        }
        using (var part = frame.Clone(region, PixelFormat.Format24bppRgb))
        using (var data = new MemoryStream())
        using (var options = new EncoderParameters(1))
        {
            options.Param[0] = new EncoderParameter(Encoder.Quality, Quality);
            part.Save(data, Jpeg, options);
            output.WriteByte(0x90);
            WriteLength(output, (int)data.Length);
            data.WriteTo(output);
        }
    }

    bool Different(Rectangle block)
    {
        for (int y = block.Top; y < block.Bottom; y++)
        {
            int start = stride * y + block.X * 4;
            int end = start + block.Width * 4;
            int i = start;
            for (; i + 8 <= end; i += 8)
                if (BitConverter.ToInt64(last, i) != BitConverter.ToInt64(pixels, i)) return true;
            if (i < end && BitConverter.ToInt32(last, i) != BitConverter.ToInt32(pixels, i)) return true;
        }
        return false;
    }

    void Remember(Rectangle block)
    {
        for (int y = block.Top; y < block.Bottom; y++)
        {
            int start = stride * y + block.X * 4;
            Buffer.BlockCopy(pixels, start, last, start, block.Width * 4);
        }
    }

    static void WriteLength(Stream output, int length)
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

using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.IO.Compression;

sealed class ScreenPalette
{
    readonly Dictionary<int, byte> colors = new Dictionary<int, byte>(256);
    readonly byte[] rgb = new byte[256 * 3];
    byte[] indices = new byte[0];

    public int TryWrite(ScreenSurface surface, Rectangle box, Stream output, MemoryStream buffer)
    {
        int count = box.Width * box.Height;
        if (indices.Length < count) indices = new byte[Math.Max(count, 64 * 1024)];
        colors.Clear();
        int start = surface.Offset(box), index = 0, previous = -1;
        var pixels = surface.Previous;
        byte color = 0;
        for (int y = 0; y < box.Height; y++, start += surface.Stride)
        {
            for (int p = start; p < start + box.Width * 4; p += 4)
            {
                int value = pixels[p] | (pixels[p + 1] << 8) | (pixels[p + 2] << 16);
                if (value != previous && !colors.TryGetValue(value, out color))
                {
                    if (colors.Count == 256) return 0;
                    color = (byte)colors.Count;
                    colors.Add(value, color);
                    rgb[color * 3] = pixels[p + 2];
                    rgb[color * 3 + 1] = pixels[p + 1];
                    rgb[color * 3 + 2] = pixels[p];
                }
                previous = value;
                indices[index++] = color;
            }
        }

        if (colors.Count == 1)
        {
            output.WriteByte(0x80);
            output.Write(rgb, 0, 3);
            return 4;
        }
        if (colors.Count == 2) count = PackBits(box);
        output.WriteByte(0x41);
        output.WriteByte(1);
        output.WriteByte((byte)(colors.Count - 1));
        output.Write(rgb, 0, colors.Count * 3);
        int header = 3 + colors.Count * 3;
        if (count < 12)
        {
            output.Write(indices, 0, count);
            return header + count;
        }
        Compress(buffer, count);
        ScreenFrames.WriteLength(output, (int)buffer.Length);
        buffer.WriteTo(output);
        return header + (int)buffer.Length;
    }

    int PackBits(Rectangle box)
    {
        int source = 0, dest = 0;
        for (int y = 0; y < box.Height; y++)
            for (int x = 0; x < box.Width; x += 8)
            {
                int bits = 0;
                for (int n = 0; n < 8 && x + n < box.Width; n++)
                    bits |= indices[source++] << (7 - n);
                indices[dest++] = (byte)bits;
            }
        return dest;
    }

    void Compress(MemoryStream buffer, int count)
    {
        buffer.SetLength(0);
        buffer.WriteByte(0x78);
        buffer.WriteByte(0x01);
        using (var stream = new DeflateStream(buffer, CompressionLevel.Fastest, true))
            stream.Write(indices, 0, count);
        uint a = 1, b = 0;
        for (int i = 0; i < count;)
        {
            int end = Math.Min(i + 5552, count);
            while (i < end)
            {
                a += indices[i++];
                b += a;
            }
            a %= 65521;
            b %= 65521;
        }
        buffer.WriteByte((byte)(b >> 8));
        buffer.WriteByte((byte)b);
        buffer.WriteByte((byte)(a >> 8));
        buffer.WriteByte((byte)a);
    }
}

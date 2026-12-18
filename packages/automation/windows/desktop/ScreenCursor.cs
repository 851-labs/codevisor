using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

sealed class ScreenCursor
{
    public const int Shape = -239, Position = -232;
    public bool Separate;
    IntPtr handle;
    Point position;
    bool known, changed, moved;

    public int Update(Rectangle bounds, bool incremental)
    {
        if (!Separate)
        {
            known = false;
            return 0;
        }
        Point point;
        var current = Capture.CursorAt(null, bounds, out point);
        changed = !incremental || !known || current != handle;
        moved = current != IntPtr.Zero && (changed || point != position);
        handle = current;
        position = point;
        known = true;
        return (changed ? 1 : 0) + (moved ? 1 : 0);
    }

    public void Write(Stream output, Action<Rectangle, int> header)
    {
        if (!Separate) return;
        if (changed)
        {
            if (handle == IntPtr.Zero) header(Rectangle.Empty, Shape);
            else WriteShape(output, header);
        }
        if (moved) header(new Rectangle(position, Size.Empty), Position);
    }

    void WriteShape(Stream output, Action<Rectangle, int> header)
    {
        using (var cursor = new Cursor(handle))
        {
            var size = cursor.Size;
            if (size.Width > 256 || size.Height > 256)
            {
                header(Rectangle.Empty, Shape);
                return;
            }
            header(new Rectangle(cursor.HotSpot, size), Shape);
            using (var black = Draw(cursor, Color.Black))
            using (var white = Draw(cursor, Color.White))
            {
                int stride = (size.Width + 7) / 8;
                var mask = new byte[stride * size.Height];
                for (int y = 0; y < size.Height; y++)
                {
                    for (int x = 0; x < size.Width; x++)
                    {
                        var color = black.GetPixel(x, y);
                        var other = white.GetPixel(x, y);
                        if (other.R - color.R < 128) mask[y * stride + x / 8] |= (byte)(128 >> (x % 8));
                        output.WriteByte(color.B);
                        output.WriteByte(color.G);
                        output.WriteByte(color.R);
                        output.WriteByte(0);
                    }
                }
                output.Write(mask, 0, mask.Length);
            }
        }
    }

    static Bitmap Draw(Cursor cursor, Color background)
    {
        var bitmap = new Bitmap(cursor.Size.Width, cursor.Size.Height);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.Clear(background);
            cursor.Draw(g, new Rectangle(Point.Empty, cursor.Size));
        }
        return bitmap;
    }
}

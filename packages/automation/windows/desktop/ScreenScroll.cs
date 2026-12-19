using System;
using System.Drawing;
using System.Collections.Generic;

sealed class ScreenScroll
{
    public Rectangle Target { get; private set; }
    public int SourceY { get; private set; }

    public void Find(ScreenSurface surface, List<Rectangle> regions)
    {
        Target = Rectangle.Empty;
        var largest = Rectangle.Empty;
        foreach (var region in regions)
            if (region.Width >= 192 && region.Width * region.Height > largest.Width * largest.Height)
                largest = region;
        if (largest.IsEmpty) return;
        var column = largest;
        foreach (var region in regions)
        {
            int overlap = Math.Min(region.Right, largest.Right) - Math.Max(region.Left, largest.Left);
            if (overlap >= 96) column = Rectangle.Union(column, region);
        }
        if (!Locate(surface, column) && (largest == column || !Locate(surface, largest))) return;
        for (int i = regions.Count - 1; i >= 0; i--)
        {
            var box = regions[i];
            if (!box.IntersectsWith(Target)) continue;
            regions.RemoveAt(i);
            var copied = Rectangle.Intersect(box, Target);
            Add(regions, box.Left, box.Top, box.Right, copied.Top);
            Add(regions, box.Left, copied.Bottom, box.Right, box.Bottom);
            Add(regions, box.Left, copied.Top, copied.Left, copied.Bottom);
            Add(regions, copied.Right, copied.Top, box.Right, copied.Bottom);
        }
        surface.Remember(Target);
    }

    static void Add(List<Rectangle> regions, int left, int top, int right, int bottom)
    {
        if (left < right && top < bottom) regions.Add(Rectangle.FromLTRB(left, top, right, bottom));
    }

    bool Locate(ScreenSurface surface, Rectangle box)
    {
        if (box.Height < 256) return false;
        var probe = new Rectangle(box.Left + box.Width / 2 - 96, box.Top + box.Height / 2 - 12, 192, 24);
        if (!surface.Changed(probe)) return false;
        int limit = Math.Min(160, box.Height / 3);
        for (int distance = 1; distance <= limit; distance++)
        {
            if (Match(surface, box, probe, distance) || Match(surface, box, probe, -distance)) return true;
        }
        return false;
    }

    bool Match(ScreenSurface surface, Rectangle box, Rectangle probe, int offset)
    {
        if (surface.Changed(probe, offset)) return false;
        var overlap = Rectangle.Intersect(box, new Rectangle(box.X, box.Y - offset, box.Width, box.Height));
        if (!surface.Changed(overlap, offset))
        {
            Target = overlap;
            SourceY = overlap.Top + offset;
            return true;
        }
        var match = Rectangle.Inflate(overlap, -64, -64);
        if (match.Height < 64 || surface.Changed(match, offset)) return false;
        for (int step = 64; step >= 1; step /= 2)
        {
            if (match.Left - step >= overlap.Left &&
                !surface.Changed(new Rectangle(match.Left - step, match.Y, step, match.Height), offset))
            {
                match.X -= step;
                match.Width += step;
            }
            if (match.Right + step <= overlap.Right &&
                !surface.Changed(new Rectangle(match.Right, match.Y, step, match.Height), offset))
                match.Width += step;
            if (match.Top - step >= overlap.Top &&
                !surface.Changed(new Rectangle(match.X, match.Top - step, match.Width, step), offset))
            {
                match.Y -= step;
                match.Height += step;
            }
            if (match.Bottom + step <= overlap.Bottom &&
                !surface.Changed(new Rectangle(match.X, match.Bottom, match.Width, step), offset))
                match.Height += step;
        }
        Target = match;
        SourceY = match.Top + offset;
        return true;
    }
}

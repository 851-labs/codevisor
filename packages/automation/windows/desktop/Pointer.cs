using System;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

static class Pointer
{
    [DllImport("user32.dll")]
    static extern bool ScreenToClient(IntPtr window, ref Point point);
    [DllImport("user32.dll")]
    static extern IntPtr ChildWindowFromPointEx(IntPtr parent, Point point, int skip);

    public static string Click(AppWindow window, Observation view, Arguments args, Foreground lease)
    {
        var point = Endpoint(window, view, args, "");
        var target = Target(window, point);
        var count = args.Integer("click_count", 1, 1, 2);
        var duration = args.Integer("duration_ms", 0, 0, 10000);
        var modifiers = args.Text("key", "").Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(Keyboard.Code).ToArray();
        if (modifiers.Any(key => key != 16 && key != 17 && key != 18 && key != 91))
            throw new ArgumentException("Only modifier keys can be held during a click.");
        if (lease == null && modifiers.Length > 0) throw new InvalidOperationException("Modified clicks require foreground delivery.");
        int button;
        switch (args.Text("mouse_button", "left"))
        {
            case "left": case "l": button = 0; break;
            case "right": case "r": button = 1; break;
            case "middle": case "m": button = 2; break;
            default: throw new ArgumentException("Invalid mouse button.");
        }
        int held = 0;
        try
        {
            foreach (int key in modifiers)
            {
                lease.Check();
                NativeInput.Key(key, true);
                held++;
                lease.Sent();
            }
            for (int i = 0; i < count; i++)
            {
                Button(window, target, point, button, true, i > 0, lease);
                try
                {
                    if (lease != null) lease.Hold(duration);
                    else if (duration > 0) Thread.Sleep(duration);
                }
                finally { Button(window, target, point, button, false, false, lease); }
            }
        }
        finally
        {
            while (held > 0) NativeInput.Key(modifiers[--held], false);
            if (lease != null) lease.Sent();
        }
        return lease == null ? "window" : "pointer";
    }

    public static string Drag(AppWindow window, Observation view, Arguments args, Foreground lease)
    {
        var start = Endpoint(window, view, args, "from_");
        var end = Endpoint(window, view, args, "to_");
        var target = Target(window, start);
        var point = start;
        Button(window, target, start, 0, true, false, lease);
        try
        {
            for (int i = 1; i <= 20; i++)
            {
                args.CheckBudget();
                point = new Point(start.X + (end.X - start.X) * i / 20, start.Y + (end.Y - start.Y) * i / 20);
                if (lease != null) Move(window, point, lease);
                else NativeInput.Post(target, 0x200, 1, ClientPosition(target, point));
                Thread.Sleep(15);
            }
        }
        finally { Button(window, target, point, 0, false, false, lease); }
        return lease == null ? "window" : "pointer";
    }

    public static string Scroll(AppWindow window, AutomationElement element, Arguments args, Foreground lease)
    {
        var rect = window.Bounds;
        var point = element == null ? new Point(rect.Left + rect.Width / 2, rect.Top + rect.Height / 2) : Center(element);
        var direction = args.Required("direction");
        var amount = (int)Math.Round(360 * args.Number("pages", 1));
        bool horizontal = direction == "left" || direction == "l" || direction == "right" || direction == "r";
        if (direction == "left" || direction == "l" || direction == "down" || direction == "d") amount = -amount;
        if (lease != null)
        {
            Move(window, point, lease);
            NativeInput.Mouse(horizontal ? 0x1000 : 0x800, amount);
            lease.Sent();
            return "pointer";
        }
        var target = Target(window, point);
        NativeInput.Post(target, horizontal ? 0x20E : 0x20A, amount << 16, Pack(point));
        return "window";
    }

    static Point Endpoint(AppWindow window, Observation view, Arguments args, string prefix)
    {
        var element = prefix + "element_index";
        var x = prefix + "x";
        var y = prefix + "y";
        if (args.Has(element))
        {
            if (args.Has(x) || args.Has(y)) throw new ArgumentException("Choose an element or coordinates.");
            return Center(view.Element(args, element));
        }
        if (!view.Captured || view.Bounds != window.Bounds)
            throw new InvalidOperationException("Observe a new screenshot before using coordinates.");
        return new Point(view.Bounds.X + args.Integer(x, -1, 0, view.Bounds.Width - 1),
            view.Bounds.Y + args.Integer(y, -1, 0, view.Bounds.Height - 1));
    }

    static Point Center(AutomationElement element)
    {
        var rect = element.Current.BoundingRectangle;
        if (rect.IsEmpty || element.Current.IsOffscreen) throw new InvalidOperationException("Element is not visible.");
        return new Point((int)(rect.X + rect.Width / 2), (int)(rect.Y + rect.Height / 2));
    }

    static void Move(AppWindow window, Point point, Foreground lease)
    {
        lease.Check();
        if (Capture.GetAncestor(Capture.WindowFromPoint(point), 2) != window.Handle)
            throw new InvalidOperationException("This point is not visible in the target window.");
        if (!NativeInput.SetCursorPos(point.X, point.Y)) throw new InvalidOperationException("Windows refused pointer movement.");
        lease.Sent();
    }

    static void Button(AppWindow window, IntPtr target, Point point, int button, bool down, bool twice, Foreground lease)
    {
        if (lease != null)
        {
            if (down) Move(window, point, lease);
            NativeInput.Mouse((down ? 2 : 4) << (2 * button));
            lease.Sent();
            return;
        }
        int message = 0x201 + button * 3;
        if (!down) message++;
        else if (twice) message += 2;
        int mask = button == 2 ? 16 : 1 << button;
        NativeInput.Post(target, message, down ? mask : 0, ClientPosition(target, point));
    }

    static IntPtr Target(AppWindow window, Point point)
    {
        if (!window.Bounds.Contains(point) || AppWindows.IsIconic(window.Handle))
            throw new InvalidOperationException("This point is outside the visible window.");
        var target = window.Handle;
        for (int depth = 0; depth < 32; depth++)
        {
            var local = point;
            if (!ScreenToClient(target, ref local)) break;
            var child = ChildWindowFromPointEx(target, local, 1 | 2 | 4);
            if (child == IntPtr.Zero || child == target) break;
            target = child;
        }
        return target;
    }

    static int ClientPosition(IntPtr handle, Point point)
    {
        if (!ScreenToClient(handle, ref point)) throw new InvalidOperationException("The control is no longer visible.");
        return Pack(point);
    }

    static int Pack(Point point) { return (point.X & 65535) | (point.Y << 16); }
}

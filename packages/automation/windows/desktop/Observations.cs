using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Automation;

sealed class Observation
{
    public readonly string Id = Guid.NewGuid().ToString("N");
    public readonly AppWindow Window;
    public readonly Rectangle Bounds;
    public readonly string View;
    public bool Captured;
    public readonly Dictionary<int, AutomationElement> Elements = new Dictionary<int, AutomationElement>();
    public readonly Dictionary<string, int> Indexes = new Dictionary<string, int>();
    public readonly Dictionary<int, string> Lines = new Dictionary<int, string>();
    public int Next;

    public Observation(AppWindow window, string view)
    {
        Window = window;
        Bounds = window.Bounds;
        View = view;
    }

    public AutomationElement Element(Arguments args, string key = "element_index")
    {
        var index = args.Integer(key, -1, 0, Int32.MaxValue);
        AutomationElement element;
        if (!Elements.TryGetValue(index, out element))
            throw new InvalidOperationException("Unknown element index. Observe the window again.");
        var id = ElementId(element);
        if (!Indexes.ContainsKey(id) || Indexes[id] != index || !BelongsToWindow(element))
            throw new InvalidOperationException("Stale element. Observe the window again.");
        return element;
    }

    bool BelongsToWindow(AutomationElement element)
    {
        var root = AutomationElement.FromHandle(Window.Handle);
        for (int depth = 0; depth < 64 && element != null; depth++)
        {
            if (Automation.Compare(root, element)) return true;
            element = TreeWalker.RawViewWalker.GetParent(element);
        }
        return false;
    }

    public int Add(AutomationElement element, Observation previous)
    {
        string id = ElementId(element);
        int index;
        if (!Indexes.TryGetValue(id, out index) && (previous == null || !previous.Indexes.TryGetValue(id, out index)))
            index = Next++;
        Indexes[id] = index;
        Elements[index] = element;
        return index;
    }

    static string ElementId(AutomationElement element)
    {
        return String.Join(".", element.GetRuntimeId());
    }
}

sealed class Observations
{
    readonly Dictionary<long, Observation> snapshots = new Dictionary<long, Observation>();

    public Observation Latest(AppWindow window, Arguments args)
    {
        Observation latest;
        if (!snapshots.TryGetValue(window.Id, out latest) || !window.IsSame(latest.Window)
            || (args.Has("snapshot_id") && latest.Id != args.Text("snapshot_id")))
            throw new InvalidOperationException("Missing or stale snapshot. Observe this app and window again.");
        return latest;
    }

    public object Read(AppWindow window, Arguments args, bool search)
    {
        var view = args.Text("view", "auto");
        Observation previous;
        snapshots.TryGetValue(window.Id, out previous);
        if (previous != null && !window.IsSame(previous.Window)) previous = null;
        var subtree = args.Has("element_index");
        var append = subtree || (search && previous != null);
        var snapshot = append ? Latest(window, args) : new Observation(window, view);
        if (!append && previous != null) snapshot.Next = previous.Next;
        var root = subtree ? snapshot.Element(args) : AutomationElement.FromHandle(window.Handle);
        if (!subtree) root = ViewRoot(root, view);
        bool image = !search && args.Flag("screenshot", true);
        var tree = new AccessTree(snapshot, previous, args, search, args.Flag("include_frames", image));
        tree.Read(root);
        var diff = !append && !search && previous != null && previous.View == view && !args.Flag("disableDiff");
        var text = tree.Render(diff);
        byte[] png = null;
        string reason = null;
        if (image)
        {
            try
            {
                png = Capture.Screenshot(window, snapshot.Bounds);
                snapshot.Captured = true;
            }
            catch (InvalidOperationException e) { reason = e.Message; }
        }
        if (snapshots.Count >= 32 && !snapshots.ContainsKey(window.Id)) snapshots.Remove(snapshots.Keys.First());
        snapshots[window.Id] = snapshot;
        var bounds = snapshot.Bounds;
        var windows = AppWindows.Visible().Where(w => w.Matches(window.Executable)).Select(w => new {
            windowId = w.Id, title = w.Title, isFocused = w.Handle == AppWindows.GetForegroundWindow(),
            isSessionWindow = w.Id == window.Id, visibility = AppWindows.IsIconic(w.Handle) ? "minimized" : "visible"
        }).ToArray();
        return Desktop.Result(new {
            snapshotId = snapshot.Id, app = args.Text("app"), resolvedApp = window.Description(),
            windowId = window.Id, windowTitle = window.Title, windows,
            windowVisibility = AppWindows.IsIconic(window.Handle) ? "minimized" : "visible",
            windowBounds = new { x = 0, y = 0, width = bounds.Width, height = bounds.Height },
            screenWindowBounds = new { x = bounds.X, y = bounds.Y, width = bounds.Width, height = bounds.Height },
            screenshot = new { available = png != null, reason },
            screenshotSize = png == null ? null : new { width = bounds.Width, height = bounds.Height },
            coordinateSpace = "screenshotPixels", scaleFactor = 1,
            view, text, isDiff = diff, matches = tree.Matches
        }, png, window);
    }

    static AutomationElement ViewRoot(AutomationElement root, string view)
    {
        if (view == "auto" || view == "window") return root;
        ControlType type;
        switch (view)
        {
            case "menubar": type = ControlType.MenuBar; break;
            case "menu": type = ControlType.Menu; break;
            case "dialog": type = ControlType.Window; break;
            default: throw new ArgumentException("Unknown view");
        }
        var match = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, type));
        if (match != null) return match;
        if (view == "dialog" && root.Current.ControlType == type) return root;
        throw new InvalidOperationException("No open " + view + " in this window.");
    }
}

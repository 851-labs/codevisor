using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

sealed class AccessTree
{
    readonly Observation snapshot, previous;
    readonly Arguments args;
    readonly bool search, frames;
    readonly string needle, role;
    readonly int limit;
    readonly List<KeyValuePair<int, string>> included = new List<KeyValuePair<int, string>>();
    public readonly List<object> Matches = new List<object>();
    int visited, skipped, characters;

    public AccessTree(Observation snapshot, Observation previous, Arguments args, bool search, bool frames)
    {
        this.snapshot = snapshot;
        this.previous = previous;
        this.args = args;
        this.search = search;
        this.frames = frames;
        needle = args.Text("text", "");
        role = args.Text("role", "");
        limit = args.Integer("limit", 25, 1, 200);
        if (search && needle.Length == 0 && role.Length == 0) throw new ArgumentException("find requires text or role.");
    }

    public void Read(AutomationElement root)
    {
        var cache = new CacheRequest();
        foreach (var property in new[] {
            AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.IsPasswordProperty,
            AutomationElement.IsOffscreenProperty, AutomationElement.IsEnabledProperty, AutomationElement.AutomationIdProperty,
            AutomationElement.HasKeyboardFocusProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.HelpTextProperty,
            AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
            AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsSelectionItemPatternAvailableProperty,
            AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsTextPatternAvailableProperty
        }) cache.Add(property);
        using (cache.Activate()) Visit(root.GetUpdatedCache(cache), "", 0);
    }

    public string Render(bool diff)
    {
        var text = new StringBuilder();
        foreach (var entry in included)
        {
            var index = entry.Key;
            var line = entry.Value;
            if (diff)
            {
                string before;
                var changed = previous.Lines.TryGetValue(index, out before);
                if (changed && before == line) continue;
                text.Append(changed ? "~ " : "+ ");
            }
            text.AppendLine(line);
        }
        if (diff)
        {
            var removed = previous.Lines.Keys.Except(snapshot.Lines.Keys).ToArray();
            if (removed.Length > 0) text.AppendLine("Removed indexes " + String.Join(", ", removed));
        }
        if (skipped > 0) text.AppendLine(skipped + " rows omitted. Use find to search them.");
        if (AtLimit) text.AppendLine("Results limited. Narrow the search or read a subtree.");
        return text.ToString().TrimEnd();
    }

    bool AtLimit { get { return visited >= 5000 || characters >= 100000 || (search && Matches.Count >= limit); } }

    void Visit(AutomationElement element, string path, int depth)
    {
        if (depth >= 48 || AtLimit) return;
        args.CheckBudget();
        visited++;
        try
        {
            var info = element.Cached;
            var type = info.ControlType.ProgrammaticName.Substring("ControlType.".Length);
            var label = Clean(info.Name);
            var value = info.IsPassword ? "" : ReadValue(element);
            var help = Clean(info.HelpText);
            var identifier = info.AutomationId;
            var current = path + "/" + type;
            if (!search || Accepts(type, label, value, help, identifier))
            {
                var index = snapshot.Add(element, previous);
                var line = new StringBuilder(new string(' ', depth * 2));
                line.AppendFormat("[{0}] {1} {2}", index, type, label);
                if (info.IsPassword) line.Append(" [password]");
                if (value != "" && value != label) line.Append(" value=").Append(value);
                if (identifier != "") line.Append(" id=").Append(identifier);
                if (help != "" && help != label) line.Append(" help=").Append(help);
                if (!info.IsEnabled) line.Append(" disabled");
                if (info.HasKeyboardFocus) line.Append(" focused");
                if (info.IsOffscreen) line.Append(" offscreen");
                if (Has(element, AutomationElement.IsInvokePatternAvailableProperty)) line.Append(" (invoke)");
                if (Has(element, AutomationElement.IsSelectionItemPatternAvailableProperty)) line.Append(" (select)");
                if (Has(element, AutomationElement.IsTogglePatternAvailableProperty)) line.Append(" (toggle)");
                if (Has(element, AutomationElement.IsExpandCollapsePatternAvailableProperty)) line.Append(" (expand, collapse)");
                var rect = info.BoundingRectangle;
                if (frames && !rect.IsEmpty)
                    line.AppendFormat(" ({0},{1} {2}x{3})", (int)rect.X - snapshot.Bounds.Left,
                        (int)rect.Y - snapshot.Bounds.Top, (int)rect.Width, (int)rect.Height);
                if (search) Matches.Add(new { index, role = type, label, value, path = current });
                var formatted = line.ToString();
                if (snapshot != previous || !snapshot.Lines.ContainsKey(index)) snapshot.Lines[index] = formatted;
                included.Add(new KeyValuePair<int, string>(index, formatted));
                characters += line.Length;
            }
            if (AtLimit) return;
            var children = element.FindAll(TreeScope.Children, Automation.ControlViewCondition);
            int rows = 0;
            foreach (AutomationElement child in children)
            {
                if (AtLimit) break;
                if (!search && IsRow(child) && (child.Cached.IsOffscreen || ++rows > 50)) { skipped++; continue; }
                Visit(child, current, depth + 1);
            }
        }
        catch (ElementNotAvailableException) {}
        catch (COMException) {}
    }

    bool Accepts(string type, params string[] fields)
    {
        if (role != "" && !String.Equals(type, role, StringComparison.OrdinalIgnoreCase)) return false;
        return needle == "" || fields.Any(field =>
            CultureInfo.InvariantCulture.CompareInfo.IndexOf(field, needle, CompareOptions.IgnoreNonSpace | CompareOptions.IgnoreCase) >= 0);
    }

    static bool IsRow(AutomationElement element)
    {
        var type = element.Cached.ControlType;
        return type == ControlType.ListItem || type == ControlType.TreeItem || type == ControlType.DataItem;
    }

    static string Clean(string value)
    {
        if (String.IsNullOrEmpty(value)) return "";
        return value.Substring(0, Math.Min(4096, value.Length)).Replace("\r", "").Replace("\n", "\\n");
    }

    static bool Has(AutomationElement element, AutomationProperty property)
    {
        return true.Equals(element.GetCachedPropertyValue(property));
    }

    static string ReadValue(AutomationElement element)
    {
        try
        {
            object pattern;
            if (Has(element, AutomationElement.IsValuePatternAvailableProperty) &&
                element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                return Clean(((ValuePattern)pattern).Current.Value);
            if (Has(element, AutomationElement.IsTextPatternAvailableProperty) &&
                element.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
                return Clean(((TextPattern)pattern).DocumentRange.GetText(4096));
        }
        catch (InvalidOperationException) {}
        return "";
    }
}

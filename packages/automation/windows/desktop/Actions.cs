using System;
using System.Globalization;
using System.Windows.Automation;
using System.Windows.Automation.Text;

static class Actions
{
    public static object Perform(string tool, AppWindow window, Arguments args, Observations observations)
    {
        var foreground = args.Text("delivery_mode", "background") == "foreground";
        if (foreground && String.IsNullOrWhiteSpace(args.Text("foreground_reason")))
            throw new ArgumentException("Foreground delivery requires a reason.");
        var scoped = args.Has("element_index") || args.Has("snapshot_id") || tool == "click" || tool == "drag";
        var snapshot = scoped ? observations.Latest(window, args) : null;
        var element = args.Has("element_index") ? snapshot.Element(args) : null;
        if (element != null && !element.Current.IsEnabled) throw new InvalidOperationException("This control is disabled.");
        args.CheckBudget();
        using (var lease = foreground ? new Foreground(window) : null)
        {
            var path = Execute(tool, window, args, snapshot, element, lease);
            return new {
                kind = tool, path, delivered = true, verified = false, status = "delivered", windowId = window.Id,
                next = "Observe the window to verify the effect."
            };
        }
    }

    static string Execute(string tool, AppWindow window, Arguments args, Observation snapshot,
        AutomationElement element, Foreground lease)
    {
        var keyboard = new Keyboard(window, element, lease);
        switch (tool)
        {
            case "window_action":
                WindowAction(window, args.Required("action"));
                return "window";
            case "press_key":
                keyboard.Press(args.Keys());
                return "keyboard";
            case "type_text":
                keyboard.Type(args.Required("text"), args);
                return "keyboard";
            case "paste_text":
                keyboard.Paste(args.Required("text"), args.Text("html"));
                return "clipboard";
            case "set_value":
                SetValue(Require(element), args.Required("value"));
                if (args.Flag("submit")) keyboard.Press(new[] { "enter" });
                break;
            case "select_text":
                SelectText(Require(element), args);
                break;
            case "set_expanded":
                if (!args.Has("expanded")) throw new ArgumentException("expanded is required");
                Expand(Require(element), args.Flag("expanded"));
                break;
            case "perform_secondary_action":
                Secondary(Require(element), args.Required("action"));
                break;
            case "scroll":
                if (!Scroll(element, args)) return Pointer.Scroll(window, element, args, lease);
                break;
            case "click":
                if (element != null && (args.Has("x") || args.Has("y"))) throw new ArgumentException("Use an element or a point.");
                if (element != null && Press(element, args)) break;
                if (args.Flag("extend_selection")) throw new InvalidOperationException("This element cannot extend a selection.");
                return Pointer.Click(window, snapshot, args, lease);
            case "drag":
                return Pointer.Drag(window, snapshot, args, lease);
            default: throw new ArgumentException("Unsupported Windows action " + tool);
        }
        return "uia";
    }

    static AutomationElement Require(AutomationElement element)
    {
        if (element == null) throw new ArgumentException("An observed element is required.");
        return element;
    }

    static void WindowAction(AppWindow window, string action)
    {
        switch (action)
        {
            case "close": NativeInput.Post(window.Handle, 0x10, 0, 0); break;
            case "restore": NativeInput.ShowWindowAsync(window.Handle, 4); break;
            case "minimize": NativeInput.ShowWindowAsync(window.Handle, 7); break;
            case "raise": NativeInput.Raise(window.Handle); break;
            default: throw new ArgumentException("Unknown window action.");
        }
    }

    static void SetValue(AutomationElement element, string value)
    {
        object pattern;
        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
        {
            var field = (ValuePattern)pattern;
            if (field.Current.IsReadOnly) throw new InvalidOperationException("This field is read-only.");
            field.SetValue(value);
            return;
        }
        if (element.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern))
        {
            ((RangeValuePattern)pattern).SetValue(Double.Parse(value, CultureInfo.InvariantCulture));
            return;
        }
        if (Keyboard.SetEditValue(element, value)) return;
        throw new InvalidOperationException("This control does not support setting its value.");
    }

    static void SelectText(AutomationElement element, Arguments args)
    {
        if (element.Current.IsPassword) throw new InvalidOperationException("Cannot read a password control.");
        var text = args.Required("text");
        if (text.Length == 0) throw new ArgumentException("Text cannot be empty.");
        var prefix = args.Text("prefix", "");
        var suffix = args.Text("suffix", "");
        string type = args.Text("selection_type", "text");
        var pattern = (TextPattern)element.GetCurrentPattern(TextPattern.Pattern);
        var document = pattern.DocumentRange;
        var hit = document.FindText(prefix + text + suffix, false, false);
        if (hit == null) throw new InvalidOperationException("Text was not found.");
        var rest = document.Clone();
        rest.MoveEndpointByRange(TextPatternRangeEndpoint.Start, hit, TextPatternRangeEndpoint.End);
        if (rest.FindText(prefix + text + suffix, false, false) != null)
            throw new InvalidOperationException("Multiple matches. Supply a prefix or suffix.");
        hit.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, prefix.Length);
        hit.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, -suffix.Length);
        if (hit.GetText(-1) != text) throw new InvalidOperationException("Could not select this exact text.");
        if (type == "cursor_before") hit.MoveEndpointByRange(TextPatternRangeEndpoint.End, hit, TextPatternRangeEndpoint.Start);
        else if (type == "cursor_after") hit.MoveEndpointByRange(TextPatternRangeEndpoint.Start, hit, TextPatternRangeEndpoint.End);
        else if (type != "text") throw new ArgumentException("Unknown selection type.");
        hit.Select();
    }

    static void Expand(AutomationElement element, bool open)
    {
        var pattern = (ExpandCollapsePattern)element.GetCurrentPattern(ExpandCollapsePattern.Pattern);
        if (open) pattern.Expand(); else pattern.Collapse();
    }

    static void Secondary(AutomationElement element, string action)
    {
        switch (action.ToLowerInvariant())
        {
            case "press":
            case "invoke": ((InvokePattern)element.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); break;
            case "toggle": ((TogglePattern)element.GetCurrentPattern(TogglePattern.Pattern)).Toggle(); break;
            case "select": ((SelectionItemPattern)element.GetCurrentPattern(SelectionItemPattern.Pattern)).Select(); break;
            case "expand": Expand(element, true); break;
            case "collapse": Expand(element, false); break;
            default: throw new ArgumentException("Choose an action listed on this element.");
        }
    }

    static bool Press(AutomationElement element, Arguments args)
    {
        if (args.Text("mouse_button", "left") != "left" || args.Has("key") ||
            args.Number("click_count", 1) != 1 || args.Number("duration_ms", 0) != 0) return false;
        var extend = args.Flag("extend_selection");
        for (int depth = 0; depth < 6 && element != null && element.Current.ControlType != ControlType.Window; depth++)
        {
            object pattern;
            if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
            {
                var item = (SelectionItemPattern)pattern;
                if (extend) item.AddToSelection(); else item.Select();
                return true;
            }
            if (!extend && element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
            {
                ((InvokePattern)pattern).Invoke();
                return true;
            }
            if (!extend && element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern))
            {
                ((TogglePattern)pattern).Toggle();
                return true;
            }
            element = TreeWalker.ControlViewWalker.GetParent(element);
        }
        return false;
    }

    static bool Scroll(AutomationElement element, Arguments args)
    {
        var direction = args.Required("direction");
        var pages = args.Number("pages", 1);
        if (pages <= 0 || pages > 20) throw new ArgumentException("Scroll by up to 20 pages.");
        if (pages != Math.Floor(pages)) return false;
        var vertical = direction == "up" || direction == "u" || direction == "down" || direction == "d";
        var positive = direction == "down" || direction == "d" || direction == "right" || direction == "r";
        var amount = positive ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement;
        while (element != null && element.Current.ControlType != ControlType.Window)
        {
            object pattern;
            if (element.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern))
            {
                var scroll = (ScrollPattern)pattern;
                if (vertical ? scroll.Current.VerticallyScrollable : scroll.Current.HorizontallyScrollable)
                {
                    for (int i = 0; i < pages; i++)
                        scroll.Scroll(vertical ? ScrollAmount.NoAmount : amount, vertical ? amount : ScrollAmount.NoAmount);
                    return true;
                }
            }
            element = TreeWalker.ControlViewWalker.GetParent(element);
        }
        return false;
    }
}

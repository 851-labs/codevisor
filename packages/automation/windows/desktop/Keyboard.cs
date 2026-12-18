using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

sealed class Keyboard
{
    readonly AppWindow window;
    readonly AutomationElement element;
    readonly Foreground lease;
    [DllImport("user32.dll")]
    static extern uint GetClipboardSequenceNumber();

    public Keyboard(AppWindow window, AutomationElement element, Foreground lease)
    {
        this.window = window;
        this.element = element;
        this.lease = lease;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr handle, int message, IntPtr wparam,
        string text, int flags, int timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr handle, StringBuilder text, int size);
    [DllImport("user32.dll")]
    static extern int GetWindowLong(IntPtr handle, int index);

    public static bool IsEdit(IntPtr handle)
    {
        var name = new StringBuilder(256);
        if (GetClassName(handle, name, name.Capacity) == 0) return false;
        var type = name.ToString();
        return type.Equals("Edit", StringComparison.OrdinalIgnoreCase)
            || type.StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase)
            || type.StartsWith("WindowsForms10.EDIT.", StringComparison.OrdinalIgnoreCase)
            || type.StartsWith("WindowsForms10.RichEdit", StringComparison.OrdinalIgnoreCase);
    }

    public static bool SetEditValue(AutomationElement element, string value)
    {
        var handle = new IntPtr(element.Current.NativeWindowHandle);
        if (!IsEdit(handle) || (GetWindowLong(handle, -16) & 0x800) != 0) return false;
        IntPtr result;
        return SendMessageTimeout(handle, 0xC, IntPtr.Zero, value, 2, 2000, out result) != IntPtr.Zero
            && result != IntPtr.Zero;
    }

    public void Press(string[] chords)
    {
        var target = Target();
        foreach (var chord in chords)
        {
            var codes = chord.Split('+').Select(Code).ToArray();
            if (codes.Length > 5) throw new ArgumentException("Invalid key chord.");
            if (lease == null)
            {
                Background(target, codes);
                continue;
            }
            int held = 0;
            try
            {
                foreach (var key in codes)
                {
                    lease.Check();
                    NativeInput.Key(key, true);
                    held++;
                    lease.Sent();
                }
            }
            finally
            {
                while (held > 0) NativeInput.Key(codes[--held], false);
                lease.Sent();
            }
        }
    }

    public void Type(string text, Arguments args)
    {
        var target = Target();
        var count = 0;
        foreach (var ch in text.Replace("\r\n", "\n").Replace('\n', '\r'))
        {
            if (++count % 256 == 0)
            {
                args.CheckBudget();
                int pid;
                AppWindows.GetWindowThreadProcessId(target, out pid);
                if (pid != window.Pid) throw new InvalidOperationException("The target control closed.");
                if (lease == null) Thread.Sleep(1);
            }
            if (lease == null)
            {
                NativeInput.Post(target, 0x102, ch, 1);
                continue;
            }
            lease.Check();
            NativeInput.Key(ch, true, true);
            NativeInput.Key(ch, false, true);
            lease.Sent();
        }
    }

    public void Paste(string text, string html)
    {
        if (lease == null) throw new InvalidOperationException("Paste requires foreground delivery and a reason.");
        lease.Check();
        var previous = GetClipboardSequenceNumber();
        var old = Clipboard.GetDataObject();
        var saved = new DataObject();
        if (old != null)
        {
            foreach (var format in old.GetFormats(false))
            {
                if (format != DataFormats.UnicodeText && format != DataFormats.Text && format != DataFormats.Html &&
                    format != DataFormats.Rtf && format != DataFormats.OemText && format != DataFormats.Locale &&
                    format != DataFormats.StringFormat)
                    throw new InvalidOperationException("The current clipboard cannot be safely restored. Use type_text.");
                if (format == DataFormats.Html)
                {
                    var contents = HtmlClipboard.Read();
                    if (contents == null) throw new InvalidOperationException("Cannot preserve clipboard HTML. Use type_text.");
                    HtmlClipboard.Add(saved, contents);
                    continue;
                }
                var value = old.GetData(format, false);
                if (value != null) saved.SetData(format, false, value);
            }
        }
        var data = new DataObject();
        data.SetData(DataFormats.UnicodeText, text);
        if (html != null) HtmlClipboard.Add(data, HtmlClipboard.Envelope(html));
        lease.Check();
        if (GetClipboardSequenceNumber() != previous)
            throw new InvalidOperationException("The clipboard changed before paste. Use type_text.");
        Clipboard.SetDataObject(data, true);
        var sequence = GetClipboardSequenceNumber();
        try
        {
            Press(new[] { "ctrl+v" });
            Thread.Sleep(150);
        }
        finally
        {
            if (GetClipboardSequenceNumber() == sequence)
            {
                if (old == null) Clipboard.Clear();
                else Clipboard.SetDataObject(saved, true);
            }
        }
    }

    IntPtr Target()
    {
        if (lease != null) lease.Check();
        if (element == null)
        {
            var focused = NativeInput.Focus(window);
            if (focused != window.Handle || lease != null) return focused;
            var editors = AutomationElement.FromHandle(window.Handle).FindAll(TreeScope.Children, new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document)));
            if (editors.Count == 1)
            {
                var edit = new IntPtr(editors[0].Current.NativeWindowHandle);
                if (IsEdit(edit) && Capture.GetAncestor(edit, 2) == window.Handle) return edit;
            }
            return focused;
        }
        if (lease != null && !element.Current.HasKeyboardFocus) element.SetFocus();
        var handle = new IntPtr(element.Current.NativeWindowHandle);
        if (handle != IntPtr.Zero && Capture.GetAncestor(handle, 2) == window.Handle) return handle;
        if (element.Current.HasKeyboardFocus) return NativeInput.Focus(window);
        throw new InvalidOperationException("Use set_value or focus this control before typing.");
    }

    static void Background(IntPtr target, int[] codes)
    {
        if (codes.Length == 1)
        {
            NativeInput.Post(target, 0x100, codes[0], 1);
            NativeInput.Post(target, 0x101, codes[0], unchecked((int)0xc0000001));
            return;
        }
        if (codes.Length == 2 && codes[0] == 17 && codes[1] == 'A')
        {
            if (IsEdit(target))
            {
                NativeInput.Post(target, 0xB1, 0, -1);
                return;
            }
        }
        throw new InvalidOperationException("This key combination needs foreground delivery and a reason.");
    }

    public static int Code(string name)
    {
        switch (name.ToLowerInvariant())
        {
            case "cmd": case "command": case "ctrl": case "control": return 17;
            case "alt": case "option": return 18;
            case "win": case "windows": case "meta": case "super": return 91;
            case "shift": return 16;
            case "return": case "enter": return 13;
            case "esc": case "escape": return 27;
            case "backspace": return 8;
            case "space": return 32;
            case "arrowleft": return 37;
            case "arrowup": return 38;
            case "arrowright": return 39;
            case "arrowdown": return 40;
        }
        if (name.Length == 1)
        {
            var code = NativeInput.VkKeyScan(name[0]);
            if (code != -1) return code & 255;
        }
        Keys parsed;
        if (!String.IsNullOrEmpty(name) && Char.IsLetter(name[0]) && Enum.TryParse(name, true, out parsed)
            && (int)parsed > 0 && (int)parsed < 255) return (int)parsed;
        throw new ArgumentException("Unknown key " + name);
    }
}

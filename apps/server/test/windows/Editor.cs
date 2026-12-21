using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class Editor : IMessageFilter
{
    [DllImport("user32.dll")]
    static extern bool EnableMouseInPointer(bool enable);
    [DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    readonly Point target;

    Editor(TextBox text)
    {
        target = text.PointToScreen(new Point(23, 8));
        if (target == Cursor.Position) target = text.PointToScreen(new Point(55, 8));
        var screen = SystemInformation.VirtualScreen;
        File.WriteAllText(Application.ExecutablePath + ".target",
            (target.X - screen.X) + " " + (target.Y - screen.Y));
    }

    public bool PreFilterMessage(ref Message message)
    {
        const int PointerUpdate = 0x0245;
        if (message.Msg == PointerUpdate && new Point(message.LParam.ToInt32()) == target)
        {
            File.WriteAllText(Application.ExecutablePath + ".hovered", "");
            Application.RemoveMessageFilter(this);
        }
        return false;
    }

    [STAThread]
    static void Main()
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        if (!EnableMouseInPointer(true)) throw new InvalidOperationException("Cannot enable pointer events.");
        var text = new TextBox { Dock = DockStyle.Fill, AccessibleName = "Test editor" };
        var form = new Form {
            Text = "Codevisor test window", StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(480, 180)
        };
        form.Controls.Add(text);
        form.Shown += (sender, args) => {
            text.Focus();
            Application.AddMessageFilter(new Editor(text));
        };
        var timer = new Timer { Interval = 200 };
        var expires = DateTime.UtcNow.AddMinutes(2);
        timer.Tick += (sender, args) => {
            if (DateTime.UtcNow > expires || File.Exists(Application.ExecutablePath + ".stop")) form.Close();
        };
        timer.Start();
        Application.Run(form);
    }
}

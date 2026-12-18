using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

static class Editor
{
    [STAThread]
    static void Main()
    {
        var text = new TextBox { Dock = DockStyle.Fill, AccessibleName = "Test editor" };
        var form = new Form {
            Text = "Codevisor test window", StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(480, 180)
        };
        form.Controls.Add(text);
        form.Shown += (sender, args) => text.Focus();
        var timer = new Timer { Interval = 200 };
        var expires = DateTime.UtcNow.AddMinutes(2);
        timer.Tick += (sender, args) => {
            if (DateTime.UtcNow > expires || File.Exists(Application.ExecutablePath + ".stop")) form.Close();
        };
        timer.Start();
        Application.Run(form);
    }
}

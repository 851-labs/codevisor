using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

static class HtmlClipboard
{
    [DllImport("user32.dll")]
    static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")]
    static extern bool CloseClipboard();
    [DllImport("user32.dll")]
    static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")]
    static extern UIntPtr GlobalSize(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern bool GlobalUnlock(IntPtr handle);

    public static void Add(DataObject item, string html)
    {
        var bytes = Encoding.UTF8.GetBytes(html + "\0");
        item.SetData(DataFormats.Html, false, new MemoryStream(bytes));
    }

    public static string Envelope(string fragment)
    {
        const string header = "Version:1.0\r\nStartHTML:{0:D10}\r\nEndHTML:{1:D10}\r\nStartFragment:{2:D10}\r\nEndFragment:{3:D10}\r\n";
        const string prefix = "<html><body><!--StartFragment-->";
        const string suffix = "<!--EndFragment--></body></html>";
        var start = String.Format(header, 0, 0, 0, 0).Length;
        var first = start + prefix.Length;
        var last = first + Encoding.UTF8.GetByteCount(fragment);
        return String.Format(header, start, last + suffix.Length, first, last) + prefix + fragment + suffix;
    }

    public static string Read()
    {
        var format = (uint)DataFormats.GetFormat(DataFormats.Html).Id;
        if (!OpenClipboard(IntPtr.Zero)) return null;
        try
        {
            var handle = GetClipboardData(format);
            if (handle == IntPtr.Zero) return null;
            var length = GlobalSize(handle).ToUInt64();
            if (length == 0 || length > 32 * 1024 * 1024) return null;
            var pointer = GlobalLock(handle);
            if (pointer == IntPtr.Zero) return null;
            try
            {
                var data = new byte[(int)length];
                Marshal.Copy(pointer, data, 0, data.Length);
                var end = Array.IndexOf(data, (byte)0);
                return Encoding.UTF8.GetString(data, 0, end < 0 ? data.Length : end);
            }
            finally { GlobalUnlock(handle); }
        }
        finally { CloseClipboard(); }
    }
}

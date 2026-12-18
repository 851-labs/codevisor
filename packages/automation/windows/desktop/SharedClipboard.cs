using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

sealed class SharedClipboard : IDisposable
{
    const int Limit = 32 * 1024 * 1024;
    const string Text = "public.utf8-plain-text";
    const string Html = "public.html";
    const string Rtf = "public.rtf";
    const string Png = "public.png";
    const string Jpeg = "public.jpeg";
    readonly TextWriter output;
    System.Threading.Timer timer;
    uint sequence;

    [DllImport("user32.dll")]
    static extern uint GetClipboardSequenceNumber();

    public SharedClipboard(TextWriter output) { this.output = output; }

    public object Request(string type, Dictionary<string, object> message)
    {
        switch (type)
        {
            case "watch":
                sequence = GetClipboardSequenceNumber();
                if (timer == null) timer = new System.Threading.Timer(Check, null, 200, 200);
                return true;
            case "read": return Read();
            case "write":
                Write((Dictionary<string, object>)message["data"]);
                return Read();
            default: throw new ArgumentException("Unsupported clipboard operation.");
        }
    }

    void Check(object state)
    {
        var current = GetClipboardSequenceNumber();
        if (current == sequence) return;
        sequence = current;
        try { output.WriteLine("{\"type\":\"changed\"}"); }
        catch (ObjectDisposedException) {}
        catch (IOException) {}
    }

    public void Dispose()
    {
        if (timer != null) timer.Dispose();
    }

    static Dictionary<string, string> Read()
    {
        var item = new Dictionary<string, string>();
        int remaining = Limit;
        var data = Clipboard.GetDataObject();
        if (data == null) return item;
        foreach (var type in new[] { Text, Html, Rtf })
        {
            string format = DataFormats.UnicodeText;
            if (type == Html) format = DataFormats.Html;
            if (type == Rtf) format = DataFormats.Rtf;
            if (!data.GetDataPresent(format)) continue;
            var text = type == Html ? HtmlClipboard.Read() : data.GetData(format) as string;
            if (String.IsNullOrEmpty(text)) continue;
            if (type == Html) text = Fragment(text);
            var bytes = Encoding.UTF8.GetBytes(text);
            if (bytes.Length > remaining) continue;
            item[type] = Convert.ToBase64String(bytes);
            remaining -= bytes.Length;
        }
        if (data.GetDataPresent(DataFormats.Bitmap))
        {
            using (var image = data.GetData(DataFormats.Bitmap) as Image)
            using (var stream = new MemoryStream())
            {
                if (image != null)
                {
                    image.Save(stream, ImageFormat.Png);
                    if (stream.Length <= remaining)
                        item[Png] = Convert.ToBase64String(stream.GetBuffer(), 0, (int)stream.Length);
                }
            }
        }
        return item;
    }

    static void Write(Dictionary<string, object> fields)
    {
        var data = new DataObject();
        foreach (var type in new[] { Text, Html, Rtf })
        {
            if (!fields.ContainsKey(type)) continue;
            var text = Encoding.UTF8.GetString(Convert.FromBase64String((string)fields[type]));
            if (type == Text) data.SetData(DataFormats.UnicodeText, text);
            if (type == Html) HtmlClipboard.Add(data, HtmlClipboard.Envelope(text));
            if (type == Rtf) data.SetData(DataFormats.Rtf, text);
        }
        if (fields.ContainsKey(Png) || fields.ContainsKey(Jpeg))
        {
            var encoded = (string)fields[fields.ContainsKey(Png) ? Png : Jpeg];
            using (var stream = new MemoryStream(Convert.FromBase64String(encoded)))
            using (var image = Image.FromStream(stream))
            {
                if ((long)image.Width * image.Height > 32000000) throw new InvalidDataException("Clipboard image too large.");
                data.SetImage(image);
                Clipboard.SetDataObject(data, true);
                return;
            }
        }
        if (data.GetFormats(false).Length == 0) throw new InvalidDataException("Unsupported clipboard format.");
        Clipboard.SetDataObject(data, true);
    }

    static string Fragment(string html)
    {
        const string marker = "<!--StartFragment-->";
        var start = html.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        var end = html.LastIndexOf("<!--EndFragment-->", StringComparison.OrdinalIgnoreCase);
        if (start >= 0 && end >= start + marker.Length)
            return html.Substring(start + marker.Length, end - start - marker.Length);
        start = html.IndexOf('<');
        return start >= 0 ? html.Substring(start) : html;
    }
}

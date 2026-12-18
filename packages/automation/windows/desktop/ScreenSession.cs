using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;

sealed class ScreenSession
{
    const string Version = "RFB 003.008\n";
    static readonly byte[] Format = { 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0 };
    readonly Stream input = new BufferedStream(Console.OpenStandardInput(), 8192);
    readonly Stream output = new BufferedStream(Console.OpenStandardOutput(), 65536);
    readonly ScreenInput controls = new ScreenInput();
    readonly Stopwatch interval = Stopwatch.StartNew();
    readonly ScreenFrames frames = new ScreenFrames();
    readonly ScreenCursor cursor = new ScreenCursor();
    readonly AppWindow window;
    Rectangle bounds;
    bool canResize;

    public ScreenSession(AppWindow preview = null) { window = preview; }

    Rectangle CurrentBounds()
    {
        if (window == null) return SystemInformation.VirtualScreen;
        if (!window.Available()) throw new InvalidOperationException("Window no longer available.");
        return window.Bounds;
    }

    public void Run()
    {
        try
        {
            Handshake();
            for (;;)
            {
                var message = ReadByte();
                Desktop.RequireInteractiveDesktop();
                if (window != null && (message == 4 || message == 5 || message == 6 || message == 251))
                    throw new InvalidDataException("Window previews are view-only.");
                switch (message)
                {
                    case 0:
                        Read(3);
                        if (!Read(16).Take(13).SequenceEqual(Format.Take(13)))
                            throw new InvalidDataException("Expected BGRA pixels.");
                        break;
                    case 2: Encodings(); break;
                    case 3: Update(); break;
                    case 4:
                        var down = ReadByte() != 0;
                        Read(2);
                        controls.Key(ReadInt(), down);
                        break;
                    case 5:
                        controls.Pointer(bounds, ReadByte(), ReadShort(), ReadShort());
                        break;
                    case 6: CutText(); break;
                    case 150: Read(9); break;
                    case 248: Fence(); break;
                    case 251: Resize(); break;
                    default: throw new InvalidDataException("Invalid screen sharing message.");
                }
                output.Flush();
            }
        }
        catch (EndOfStreamException) {}
        finally { controls.Release(); }
    }

    void Handshake()
    {
        var version = Encoding.ASCII.GetBytes(Version);
        Write(version);
        output.Flush();
        if (!version.SequenceEqual(Read(version.Length))) throw new InvalidDataException("Use RFB version 3.8.");
        Write(new byte[] { 1, 1 });
        output.Flush();
        if (ReadByte() != 1) throw new InvalidDataException("Invalid security type.");
        WriteInt(0);
        output.Flush();
        ReadByte();
        bounds = CurrentBounds();
        WriteShort(bounds.Width);
        WriteShort(bounds.Height);
        Write(Format);
        var name = Encoding.UTF8.GetBytes(window == null ? "Windows desktop" : window.Name);
        WriteInt(name.Length);
        Write(name);
        output.Flush();
    }

    void Encodings()
    {
        ReadByte();
        int count = ReadShort();
        if (count > 1024) throw new InvalidDataException("Too many encodings.");
        canResize = false;
        frames.Tight = false;
        bool wantsShape = false, wantsPosition = false;
        for (int i = 0; i < count; i++)
        {
            var encoding = ReadInt();
            if (encoding == 7) frames.Tight = true;
            if (encoding == -223) canResize = true;
            if (encoding == ScreenCursor.Shape) wantsShape = true;
            if (encoding == ScreenCursor.Position) wantsPosition = true;
            if (encoding >= -32 && encoding <= -23) frames.Quality = 30 + (encoding + 32) * 7;
        }
        cursor.Separate = window == null && wantsShape && wantsPosition;
    }

    void Update()
    {
        bool incremental = ReadByte() != 0;
        var requested = new Rectangle(ReadShort(), ReadShort(), ReadShort(), ReadShort());
        var current = CurrentBounds();
        if (current.Size != bounds.Size)
        {
            if (!canResize) throw new InvalidOperationException("Windows display configuration changed.");
            bounds = current;
            frames.Reset();
            Header(1);
            RectangleHeader(new Rectangle(Point.Empty, bounds.Size), -223);
            return;
        }
        requested.Intersect(new Rectangle(Point.Empty, bounds.Size));
        if (requested.Width <= 0 || requested.Height <= 0) throw new InvalidDataException("Empty update area.");
        int remaining = (frames.Idle ? 100 : 33) - (int)interval.ElapsedMilliseconds;
        if (incremental && remaining > 0) Thread.Sleep(remaining);
        interval.Restart();
        bounds = current;
        using (var frame = Capture.Frame(window, bounds, !cursor.Separate))
        {
            var regions = frames.Changed(frame, requested, incremental);
            var pointerUpdates = cursor.Update(bounds, incremental);
            if (pointerUpdates > 0) frames.Idle = false;
            Header(regions.Count + pointerUpdates);
            cursor.Write(output, RectangleHeader);
            foreach (var region in regions)
            {
                RectangleHeader(region, frames.Tight ? 7 : 0);
                frames.Write(frame, region, output);
            }
        }
    }

    void Fence()
    {
        Read(3);
        var flags = ReadInt();
        var length = ReadByte();
        if (length > 64) throw new InvalidDataException("Invalid fence.");
        var data = Read(length);
        if (flags >= 0) return;
        Write(new byte[] { 248, 0, 0, 0 });
        WriteInt(flags & 3);
        output.WriteByte((byte)length);
        Write(data);
    }

    void Resize()
    {
        Read(5);
        var count = ReadByte();
        Read(1 + 16 * count);
        Header(1);
        RectangleHeader(new Rectangle(1, 1, bounds.Width, bounds.Height), -308);
        Write(new byte[] { 1, 0, 0, 0 });
        WriteInt(0);
        WriteInt(0);
        WriteShort(bounds.Width);
        WriteShort(bounds.Height);
        WriteInt(0);
    }

    void CutText()
    {
        Read(3);
        int length = ReadInt();
        if (length < -1048576 || length > 1048576) throw new InvalidDataException("Clipboard too large.");
        var data = Read(Math.Abs(length));
        if (length > 0) Clipboard.SetText(Encoding.GetEncoding(28591).GetString(data));
    }

    void Header(int count)
    {
        WriteShort(0);
        WriteShort(count);
    }

    void RectangleHeader(Rectangle rectangle, int encoding)
    {
        WriteShort(rectangle.X);
        WriteShort(rectangle.Y);
        WriteShort(rectangle.Width);
        WriteShort(rectangle.Height);
        WriteInt(encoding);
    }

    int ReadByte()
    {
        int value = input.ReadByte();
        if (value < 0) throw new EndOfStreamException();
        return value;
    }

    byte[] Read(int count)
    {
        var bytes = new byte[count];
        int position = 0;
        while (position < count)
        {
            var length = input.Read(bytes, position, count - position);
            if (length == 0) throw new EndOfStreamException();
            position += length;
        }
        return bytes;
    }

    int ReadShort() { return (ReadByte() << 8) | ReadByte(); }
    int ReadInt() { return (ReadShort() << 16) | ReadShort(); }
    void Write(byte[] bytes) { output.Write(bytes, 0, bytes.Length); }
    void WriteShort(int value) { output.WriteByte((byte)(value >> 8)); output.WriteByte((byte)value); }
    void WriteInt(int value) { WriteShort(value >> 16); WriteShort(value); }
}

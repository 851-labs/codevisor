using System;
using System.Collections.Generic;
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
    readonly Queue<Action> messages = new Queue<Action>();
    readonly ScreenFlow flow = new ScreenFlow();
    Exception readError;
    bool closed, offered, canStream;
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
            var reader = new Thread(ReadMessages) { IsBackground = true, Name = "Screen input" };
            reader.SetApartmentState(ApartmentState.STA);
            reader.Start();
            Render();
        }
        catch (EndOfStreamException) {}
        finally
        {
            lock (messages) closed = true;
            lock (controls) controls.Release();
            frames.Dispose();
        }
    }

    void Render()
    {
        for (;;)
        {
            Action message = null;
            lock (messages)
            {
                if (readError != null) throw readError;
                if (closed) return;
                if (messages.Count > 0) message = messages.Dequeue();
                else
                {
                    int wait = flow.Area.HasValue ? flow.Delay(true) : Timeout.Infinite;
                    if (wait != 0)
                    {
                        Monitor.Wait(messages, wait);
                        continue;
                    }
                }
            }
            if (message != null) message();
            else if (flow.TimedOut) EndContinuous();
            else Update(flow.Area.Value, true, false);
            output.Flush();
        }
    }

    void ReadMessages()
    {
        try
        {
            for (;;)
            {
                var message = ReadByte();
                lock (messages) if (closed) return;
                if (window != null && (message == 4 || message == 5 || message == 6 || message == 251))
                    throw new InvalidDataException("Window previews are view-only.");
                switch (message)
                {
                    case 0:
                        Read(3);
                        if (!Read(16).Take(13).SequenceEqual(Format.Take(13)))
                            throw new InvalidDataException("Expected BGRA pixels.");
                        break;
                    case 2: ReadEncodings(); break;
                    case 3: ReadRequest(); break;
                    case 4: Key(); break;
                    case 5: Pointer(); break;
                    case 6: CutText(); break;
                    case 150: ReadContinuous(); break;
                    case 248: ReadFence(); break;
                    case 251:
                        Read(5);
                        Read(1 + 16 * ReadByte());
                        Enqueue(Resize);
                        break;
                    default: throw new InvalidDataException("Invalid screen sharing message.");
                }
            }
        }
        catch (EndOfStreamException) {}
        catch (Exception error) { lock (messages) readError = error; }
        finally
        {
            lock (messages)
            {
                closed = true;
                Monitor.Pulse(messages);
            }
            lock (controls) controls.Release();
        }
    }

    void Enqueue(Action action)
    {
        lock (messages)
        {
            if (messages.Count >= 128) throw new InvalidDataException("Too many pending RFB requests.");
            messages.Enqueue(action);
            Monitor.Pulse(messages);
        }
    }

    void Key()
    {
        bool down = ReadByte() != 0;
        Read(2);
        int symbol = ReadInt();
        Input(() => controls.Key(symbol, down));
    }

    void Pointer()
    {
        int mask = ReadByte(), x = ReadShort(), y = ReadShort();
        Rectangle display;
        lock (messages) display = bounds;
        Input(() => controls.Pointer(display, mask, x, y));
    }

    void Input(Action action)
    {
        Desktop.RequireInteractiveDesktop();
        lock (controls)
        {
            lock (messages) if (closed) return;
            action();
        }
        flow.Input();
        lock (messages) Monitor.Pulse(messages);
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

    void ReadEncodings()
    {
        ReadByte();
        int count = ReadShort();
        if (count > 1024) throw new InvalidDataException("Too many encodings.");
        var encodings = new int[count];
        for (int i = 0; i < count; i++) encodings[i] = ReadInt();
        Enqueue(() => Encodings(encodings));
    }

    void Encodings(int[] encodings)
    {
        canResize = encodings.Contains(-223);
        frames.Tight = encodings.Contains(7);
        frames.CanCopy = encodings.Contains(1);
        frames.Quality = 86;
        foreach (int encoding in encodings)
            if (encoding >= -32 && encoding <= -23) frames.Quality = 30 + (encoding + 32) * 7;
        cursor.Separate = window == null && encodings.Contains(ScreenCursor.Shape)
            && encodings.Contains(ScreenCursor.Position);
        canStream = encodings.Contains(-313) && encodings.Contains(-312);
        if (!canStream && flow.Area.HasValue) EndContinuous();
        if (canStream && !offered)
        {
            offered = true;
            flow.Probe();
            WriteFence(Int32.MinValue, new byte[0]);
            output.WriteByte(150);
        }
    }

    Rectangle ReadArea()
    {
        return new Rectangle(ReadShort(), ReadShort(), ReadShort(), ReadShort());
    }

    void ReadContinuous()
    {
        bool enable = ReadByte() != 0;
        var area = ReadArea();
        Enqueue(() =>
        {
            if (!canStream) return;
            if (!enable) { EndContinuous(); return; }
            if (area.Width == 0 || area.Height == 0) throw new InvalidDataException("Empty stream area.");
            flow.Enable(area);
        });
    }

    void EndContinuous()
    {
        flow.Enable(null);
        output.WriteByte(150);
    }

    void ReadRequest()
    {
        bool incremental = ReadByte() != 0;
        var area = ReadArea();
        Enqueue(() =>
        {
            if (incremental && flow.Area.HasValue) return;
            if (incremental) Thread.Sleep(flow.Delay(false));
            Update(area, incremental, true);
        });
    }

    void Update(Rectangle requested, bool incremental, bool explicitRequest)
    {
        Desktop.RequireInteractiveDesktop();
        var current = CurrentBounds();
        bool resized = current.Size != bounds.Size;
        lock (messages) bounds = current;
        flow.Begin();
        if (resized)
        {
            if (!canResize) throw new InvalidOperationException("Windows display configuration changed.");
            Header(1);
            RectangleHeader(new Rectangle(Point.Empty, bounds.Size), -223);
            if (flow.Area.HasValue) flow.Enable(new Rectangle(Point.Empty, bounds.Size));
            return;
        }
        requested.Intersect(new Rectangle(Point.Empty, bounds.Size));
        if (requested.Width <= 0 || requested.Height <= 0) throw new InvalidDataException("Empty update area.");
        var regions = frames.CaptureChanges(window, bounds, requested, incremental, !cursor.Separate);
        int count = regions.Count + cursor.Update(bounds, incremental) + (frames.Copy == null ? 0 : 1);
        if (count == 0 && !explicitRequest) return;
        if (count > 0) flow.Changed();
        Header(count);
        cursor.Write(output, RectangleHeader);
        int bytes = 4 + count * 12;
        if (frames.Copy != null)
        {
            RectangleHeader(frames.Copy.Target, 1);
            WriteShort(frames.Copy.Target.Left);
            WriteShort(frames.Copy.SourceY);
            bytes += 4;
        }
        foreach (var region in regions)
        {
            RectangleHeader(region, frames.Tight ? 7 : 0);
            bytes += frames.Write(region, output, flow.QualityLimit);
        }
        if (flow.Area.HasValue) WriteFence(Int32.MinValue | 1, flow.Sent(bytes));
    }

    void ReadFence()
    {
        Read(3);
        var flags = ReadInt();
        var length = ReadByte();
        if (length > 64) throw new InvalidDataException("Invalid fence.");
        var data = Read(length);
        if (flags < 0) Enqueue(() => WriteFence(flags & 3, data));
        else Enqueue(() => flow.Acknowledge(data));
    }

    void WriteFence(int flags, byte[] data)
    {
        Write(new byte[] { 248, 0, 0, 0 });
        WriteInt(flags);
        output.WriteByte((byte)data.Length);
        Write(data);
    }

    void Resize()
    {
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
        if (length > 0) Input(() => Clipboard.SetText(Encoding.GetEncoding(28591).GetString(data)));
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

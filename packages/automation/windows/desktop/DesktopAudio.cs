using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class DesktopAudio
{
    const int Render = 0, Multimedia = 1, AllContexts = 23, Shared = 0, Loopback = 0x20000, Silent = 2;

    public static bool Available()
    {
        try { return DefaultOutput() != null; }
        catch (COMException) { return false; }
    }

    public static void Run()
    {
        var output = DefaultOutput();
        var id = typeof(AudioClient).GUID;
        AudioClient client;
        output.Activate(ref id, AllContexts, IntPtr.Zero, out client);
        var format = Initialize(client);
        id = typeof(CaptureClient).GUID;
        CaptureClient capture;
        client.GetService(ref id, out capture);
        using (var input = Console.OpenStandardInput())
        using (var stream = Console.OpenStandardOutput())
        {
            WriteHeader(stream, format);
            client.Start();
            try { Read(capture, BitConverter.ToUInt16(format, 12), input, stream); }
            finally { client.Stop(); }
        }
    }

    static Device DefaultOutput()
    {
        var enumerator = (DeviceEnumerator)new Devices();
        Device device;
        enumerator.GetDefaultAudioEndpoint(Render, Multimedia, out device);
        return device;
    }

    static byte[] Initialize(AudioClient client)
    {
        IntPtr mix;
        client.GetMixFormat(out mix);
        try
        {
            var format = new byte[18 + (ushort)Marshal.ReadInt16(mix, 16)];
            Marshal.Copy(mix, format, 0, format.Length);
            client.Initialize(Shared, Loopback, 1000000, 0, mix, IntPtr.Zero);
            return format;
        }
        finally { Marshal.FreeCoTaskMem(mix); }
    }

    static void WriteHeader(Stream stream, byte[] format)
    {
        using (var writer = new BinaryWriter(stream, Encoding.ASCII, true))
        {
            writer.Write(Encoding.ASCII.GetBytes("RIFF"));
            writer.Write(UInt32.MaxValue);
            writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            writer.Write(format.Length);
            writer.Write(format);
            writer.Write(Encoding.ASCII.GetBytes("data"));
            writer.Write(UInt32.MaxValue);
        }
    }

    static void Read(CaptureClient capture, int stride, Stream input, Stream output)
    {
        var closed = input.ReadAsync(new byte[1], 0, 1);
        var bytes = new byte[0];
        var check = Stopwatch.StartNew();
        while (!closed.IsCompleted)
        {
            if (check.ElapsedMilliseconds >= 100)
            {
                Desktop.RequireInteractiveDesktop();
                check.Restart();
            }
            int available;
            capture.GetNextPacketSize(out available);
            if (available == 0)
            {
                closed.Wait(8);
                continue;
            }
            IntPtr data;
            int frames, flags;
            capture.GetBuffer(out data, out frames, out flags, IntPtr.Zero, IntPtr.Zero);
            if (frames == 0) continue;
            var length = checked(frames * stride);
            try
            {
                if (bytes.Length < length) bytes = new byte[length];
                if ((flags & Silent) != 0) Array.Clear(bytes, 0, length);
                else Marshal.Copy(data, bytes, 0, length);
            }
            finally { capture.ReleaseBuffer(frames); }
            output.Write(bytes, 0, length);
        }
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class Devices {}

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface DeviceEnumerator
    {
        void EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
        void GetDefaultAudioEndpoint(int flow, int role, out Device device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Device
    {
        void Activate(ref Guid id, int context, IntPtr options, out AudioClient client);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface AudioClient
    {
        void Initialize(int mode, int flags, long duration, long period, IntPtr format, IntPtr session);
        void GetBufferSize(out int frames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out int frames);
        void IsFormatSupported(int mode, IntPtr format, out IntPtr closest);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long normal, out long minimum);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr handle);
        void GetService(ref Guid id, out CaptureClient service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface CaptureClient
    {
        void GetBuffer(out IntPtr data, out int frames, out int flags, IntPtr position, IntPtr time);
        void ReleaseBuffer(int frames);
        void GetNextPacketSize(out int frames);
    }
}

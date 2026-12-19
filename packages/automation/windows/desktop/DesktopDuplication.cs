using System;
using System.Drawing;
using System.Runtime.InteropServices;

sealed class DesktopDuplication : IDisposable
{
    const int Hardware = 1, Bgra = 32, Sdk = 7;
    const int Bgra8 = 87, Identity = 1, Timeout = unchecked((int)0x887A0027);
    const int Staging = 3, ReadAccess = 0x20000, MapRead = 1;
    readonly Size size;
    object device;
    Context context;
    Duplication stream;
    IntPtr staging;
    bool captured;

    public DesktopDuplication(Size size) { this.size = size; }

    bool Start()
    {
        int feature;
        D3D11CreateDevice(IntPtr.Zero, Hardware, IntPtr.Zero, Bgra, IntPtr.Zero, 0, Sdk,
            out device, out feature, out context);
        Adapter adapter;
        ((Device)device).GetAdapter(out adapter);
        try
        {
            object output;
            adapter.EnumOutputs(0, out output);
            try { ((Output)output).DuplicateOutput(device, out stream); }
            finally { Marshal.ReleaseComObject(output); }
        }
        finally { Marshal.ReleaseComObject(adapter); }

        Info desc;
        stream.GetDesc(out desc);
        if (desc.Width != size.Width || desc.Height != size.Height ||
            desc.Format != Bgra8 || desc.Rotation != Identity) return false;
        if (desc.InMemory == 0)
        {
            var texture = new Texture {
                Width = size.Width, Height = size.Height, Format = Bgra8,
                MipLevels = 1, ArraySize = 1, Samples = 1, Usage = Staging, CpuAccess = ReadAccess
            };
            ((GraphicsDevice)device).CreateTexture2D(ref texture, IntPtr.Zero, out staging);
        }
        return true;
    }

    public bool TryCapture(IntPtr destination)
    {
        try
        {
            if (stream == null && !Start()) return false;
            return Capture(destination);
        }
        catch (COMException) { return false; }
        catch (InvalidCastException) { return false; }
        catch (ArgumentException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
        catch (DllNotFoundException) { return false; }
        catch (EntryPointNotFoundException) { return false; }
    }

    bool Capture(IntPtr destination)
    {
        Frame frame;
        IntPtr resource;
        int result = stream.AcquireNextFrame(captured ? 0 : 100, out frame, out resource);
        if (result == Timeout) return captured;
        if (result < 0) return false;
        try
        {
            if (captured && frame.LastPresent == 0) return true;
            captured = staging == IntPtr.Zero
                ? ReadDesktop(destination)
                : ReadTexture(resource, destination);
            return captured;
        }
        finally
        {
            if (resource != IntPtr.Zero) Marshal.Release(resource);
            stream.ReleaseFrame();
        }
    }

    bool ReadDesktop(IntPtr destination)
    {
        Surface map;
        stream.MapDesktopSurface(out map);
        try { return Copy(destination, map.Pixels, map.Pitch); }
        finally { stream.UnMapDesktopSurface(); }
    }

    bool ReadTexture(IntPtr resource, IntPtr destination)
    {
        Guid id = new Guid("6F15AAF2-D208-4E89-9AB4-489535D34F9C");
        IntPtr source;
        if (Marshal.QueryInterface(resource, ref id, out source) < 0) return false;
        try { context.CopyResource(staging, source); }
        finally { Marshal.Release(source); }
        Mapping map;
        context.Map(staging, 0, MapRead, 0, out map);
        try { return Copy(destination, map.Pixels, map.Pitch); }
        finally { context.Unmap(staging, 0); }
    }

    bool Copy(IntPtr destination, IntPtr pixels, int pitch)
    {
        int stride = size.Width * 4;
        if (pixels == IntPtr.Zero || pitch < stride || pitch > Int32.MaxValue / size.Height) return false;
        if (pitch == stride)
            CopyMemory(destination, pixels, (UIntPtr)(uint)(stride * size.Height));
        else
            for (int y = 0; y < size.Height; y++)
                CopyMemory(destination + y * stride, pixels + y * pitch, (UIntPtr)(uint)stride);
        return true;
    }

    public void Dispose()
    {
        if (staging != IntPtr.Zero) Marshal.Release(staging);
        if (stream != null) Marshal.ReleaseComObject(stream);
        if (context != null) Marshal.ReleaseComObject(context);
        if (device != null) Marshal.ReleaseComObject(device);
        staging = IntPtr.Zero;
        stream = null;
        context = null;
        device = null;
    }

    [DllImport("kernel32.dll", EntryPoint = "RtlMoveMemory")]
    static extern void CopyMemory(IntPtr destination, IntPtr source, UIntPtr length);

    [StructLayout(LayoutKind.Sequential)]
    struct Surface { public int Pitch; public IntPtr Pixels; }
    [StructLayout(LayoutKind.Sequential)]
    struct Mapping { public IntPtr Pixels; public int Pitch, DepthPitch; }
    [StructLayout(LayoutKind.Sequential)]
    struct Texture
    {
        public int Width, Height, MipLevels, ArraySize, Format, Samples, Quality;
        public int Usage, BindFlags, CpuAccess, Misc;
    }

    [ComImport, Guid("DB6F6DDB-AC77-4E88-8253-819DF9BBF140"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface GraphicsDevice
    {
        void CreateBuffer(); void CreateTexture1D();
        void CreateTexture2D(ref Texture texture, IntPtr data, out IntPtr result);
    }

    [ComImport, Guid("C0BFA96C-E089-44FB-8EAF-26F8796190DA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Context
    {
        void GetDevice(); void GetPrivateData(); void SetPrivateData(); void SetPrivateDataInterface();
        void VSSetConstantBuffers(); void PSSetShaderResources(); void PSSetShader(); void PSSetSamplers();
        void VSSetShader(); void DrawIndexed(); void Draw();
        void Map(IntPtr texture, int index, int type, int flags, out Mapping map);
        [PreserveSig] void Unmap(IntPtr texture, int index);
        void PSSetConstantBuffers(); void IASetInputLayout(); void IASetVertexBuffers(); void IASetIndexBuffer();
        void DrawIndexedInstanced(); void DrawInstanced(); void GSSetConstantBuffers(); void GSSetShader();
        void IASetPrimitiveTopology(); void VSSetShaderResources(); void VSSetSamplers();
        void Begin(); void End(); void GetData(); void SetPredication();
        void GSSetShaderResources(); void GSSetSamplers(); void OMSetRenderTargets();
        void OMSetRenderTargetsAndUnorderedAccessViews(); void OMSetBlendState(); void OMSetDepthStencilState();
        void SOSetTargets(); void DrawAuto(); void DrawIndexedInstancedIndirect(); void DrawInstancedIndirect();
        void Dispatch(); void DispatchIndirect(); void RSSetState(); void RSSetViewports(); void RSSetScissorRects();
        void CopySubresourceRegion();
        [PreserveSig] void CopyResource(IntPtr destination, IntPtr source);
    }

    [DllImport("d3d11.dll", PreserveSig = false)]
    static extern void D3D11CreateDevice(IntPtr adapter, int driver, IntPtr software,
        uint flags, IntPtr levels, int count, int sdk, [MarshalAs(UnmanagedType.IUnknown)] out object device,
        out int feature, out Context context);

    [ComImport, Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Device
    {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        void GetAdapter(out Adapter adapter);
    }

    [ComImport, Guid("2411E7E1-12AC-4CCF-BD14-9798E8534DC0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Adapter
    {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        void EnumOutputs(int number, [MarshalAs(UnmanagedType.IUnknown)] out object output);
    }

    [ComImport, Guid("00CDDEA8-939B-4B83-A340-A685226666CC"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Output
    {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        void GetDesc(); void GetDisplayModeList(); void FindClosestMatchingMode(); void WaitForVBlank();
        void TakeOwnership(); void ReleaseOwnership(); void GetGammaControlCapabilities(); void SetGammaControl();
        void GetGammaControl(); void SetDisplaySurface(); void GetDisplaySurfaceData(); void GetFrameStatistics();
        void GetDisplayModeList1(); void FindClosestMatchingMode1(); void GetDisplaySurfaceData1();
        void DuplicateOutput([MarshalAs(UnmanagedType.IUnknown)] object device, out Duplication stream);
    }

    [ComImport, Guid("191CFAC3-A341-470D-B26E-A864F428319C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Duplication
    {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        [PreserveSig] void GetDesc(out Info desc);
        [PreserveSig] int AcquireNextFrame(int ms, out Frame info, out IntPtr data);
        void GetFrameDirtyRects(); void GetFrameMoveRects(); void GetFramePointerShape();
        void MapDesktopSurface(out Surface map); void UnMapDesktopSurface(); void ReleaseFrame();
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Info
    {
        public int Width, Height, Numerator, Denominator, Format, Scanline, Scaling, Rotation, InMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Frame
    {
        public long LastPresent, Mouse;
        public int Count, Coalesced, Mask, X, Y, Visible, Metadata, Shape;
    }
}

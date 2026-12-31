# Linux and Windows rendering

The interface is [ui_renderer.h](../ui/ui_renderer.h). The Linux agent implements these eight C functions once for both systems and supplies the sources and link requirements. Each host exports its own Blood ABI and supplies the surface and text callbacks. Keep GPU types out of the hosts. The Mac continues to use Metal.

## Lifetime and presentation

- One renderer per window. The window thread serializes all calls. Native handles stay valid through destroy. Windows gives HINSTANCE and HWND, Wayland gives wl_display and wl_surface, X11 gives Xlib Display and Window. Headless requires no native window or display server.
- Create returns null on failure. Extents are physical pixels, scale is pixels per logical point. The host skips zero extents while minimized. Resize takes effect before the next draw. On failure keep the last good frame and report false. The renderer owns presentation, swap chain, pacing and GPU resource retirement. Destroy drains outstanding work.
- The host passes a complete frame, with the units, ordering and flags of ui_host_abi.h. It lowers icons into runs before draw. A pointer may be null for zero count. Inputs and callbacks are borrowed only for the call. Copy anything the GPU will still read. Clear with clear_rgba. Present once unless headless or UI_PRESENT_OFFSCREEN is set. Preserve the last completed image for readback.
- Draw returns CPU encode and submit microseconds, at least one on success, zero on failure. Do not wait for GPU completion on each draw. Pending takes a prior token or zero for the most recent submission. Return zero when complete or a stable nonzero token to check again. Read synchronizes and writes tight top-down BGRA8 bytes for the current extent. Fail without writing if capacity is too small.

## Text and images

The host begins the text frame once. The renderer copies frame clips into mutable storage and calls shape in draw order for each overlay (0 or 1) and band. Use UINT32_MAX for all bands in that overlay. Append at start and return the new total, bounded by capacity. The callback may append clips and update clip_count. Positions and sizes of the resulting GlyphInst are physical pixels. Glyph colors are linear premultiplied, including each separate color emoji layer.

After shaping, call atlas for tightly packed R8 coverage and its pixel dimensions. Upload dirty rows [first_row, end_row) before drawing glyphs. Equal bounds mean no changes. The pointer lasts through draw. The first upload is full. Call invalidate on a failed upload or loss of the GPU atlas so the next upload is full. A null glyph source is valid for a frame without runs.

Texture keys keep image IDs and external slots separate. Upload replaces the key on success. Stride is bytes per row, order is 0 for RGBA8 or 1 for BGRA8, matching ui.PixelOrder. The host checks buffer lengths. Release of an absent key is harmless.

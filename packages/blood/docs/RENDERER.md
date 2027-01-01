# Linux and Windows rendering

The interface is [ui_renderer.h](../ui/ui_renderer.h). `ui/renderer` implements its C functions once for both systems. Each host exports its own Blood ABI and supplies the surface and text callbacks. Keep GPU types out of the hosts. The Mac continues to use Metal.

## Why wgpu

One renderer for both systems has to draw with Vulkan on Linux and with Direct3D 12 on Windows: Linux has no Direct3D, and a Windows machine without a vendor's driver, such as a virtual one, has no Vulkan. So the choice is wgpu, or two renderers with two copies of the optics of our glass, which have to agree to the last step of a color.

Measured on an NVIDIA RTX 4000 Ada (driver 595), a window of 2560 by 1640 pixels, wgpu-native 29.0.1:

| | Vulkan alone | through wgpu |
| --- | --- | --- |
| until there is a device | 450 to 750 ms | 500 to 540 ms |
| memory with the driver | 93 MB | 103 MB with a frame drawn |
| CPU for a frame of 100 draws | | 0.15 ms |
| size in the program | none | 7 MB |

The time and the memory are the driver's. wgpu also draws with OpenGL where there is no Vulkan at all, which every Linux desktop has through Mesa.

`ui/package.blood` pins the archives of wgpu-native by their checksums, and Blood fetches them. They ask the driver for memory in blocks of 64 MB and more, which is for games. So Linux and Windows build the same version with small blocks where there is Rust (`scripts/linux/wgpu.mjs`, `ui/windows/shaders`). They are linked into the program, so nobody installs anything. A Mac fetches one too, because Blood wants an archive for each target of a package, and links nothing of it.

## Starting on Linux

The client at 1280 by 820 points and 1.5 pixels for each, with everything in memory from an earlier start. The first time on a computer, NVIDIA's driver compiles the shaders, and Mesa's keeps them in a cache as well.

| | RTX 4000 Ada before | now | llvmpipe before | now |
| --- | --- | --- | --- | --- |
| from the start of the program to the window with its picture, on X11 | 563 ms | 445 ms | 580 ms | 350 ms |
| memory of its own (PSS) | 168 MB | 82 MB | 131 MB | 128 MB |
| memory of the card | 233 MB | 85 MB | none | none |

- NVIDIA's driver takes 280 of the 445 ms to open. Vulkan opens the drivers of all vendors before it can say which GPUs there are, and the one that draws without a GPU brings a whole compiler. `renderer/drivers.inc` leaves out those whose hardware isn't in the computer. When the others find nothing, OpenGL is next, and then Vulkan with all of them. `VK_DRIVER_FILES` and the other variables of Vulkan still decide when somebody sets them.
- `renderer/pipes.inc` makes the pipelines on four threads while the window gets its first frame, so the first menu doesn't wait for a shader either. In software each costs 3 MB, so there only those that every window needs are made ahead.
- A GPU counts as found when it can show the window and has compiled one of our shaders.

## Without a GPU

A software driver runs every shader on the processor, in full for each pixel, and reading a texture costs it more than anything else. So what fills a window takes a shorter way, and the pixels stay the same:

- `renderer/plain.inc` cuts the inside out of large areas of one color and fills it with a shader that returns only that. `quad_fs` draws the corners and borders around it. A GPU takes this way too when the area is large.
- `show_copied` in `renderer/show.inc` copies the finished frame into the window and draws only the window's edge.

| 1920×1200 pixels on 4 cores | before | after |
| --- | ---: | ---: |
| One area as large as the window | 22.7 ms | 1.9 ms |
| Four of them, one over the other | 104 ms | 2.5 ms |
| 400 areas of 75×45 pixels over one | 42.9 ms | 3.6 ms |
| The finished frame into the window | 10.1 ms | 0.9 ms |

Mesa's llvmpipe 25.2, best of 20. `test_plain_areas` holds both ways against each other.

## Only what changed

A caret that blinks changes a few pixels, and a window without a GPU takes up to 80 ms to draw them all. So `renderer/changes.inc` cuts the window into tiles of 64 pixels and sums up what is drawn in each, in its order. A tile with the sum of the last frame has its pixels too and stays. The others are drawn again, in four places at most. A frame in which nothing changed draws nothing.

- **Glass** sees what was drawn before it, so what it keeps goes by the sums as they are at that point of the frame. Each blur knows the sum of every tile it was made from, and only those tiles and what they reach are blurred again. Where a blur needs the frame half done and the frame has changed, the tiles under it are drawn up to there once more.
- **Far away:** large glass takes on a little color from up to 550 points around it. It follows only what changes within 140. Then it takes in all that changed.
- **The page under a menu** is kept apart while there is an upper layer, only without a GPU, and has sums of its own. `ui_renderer_prepare_overlay` blurs it ahead while the window rests.
- **Everything that is drawn has to be noted**, with the tiles it reaches and all that it depends on. What a new kind of instance leaves out stays on the screen as it was. `test_changes` draws random windows that change, with everything in them, and holds each frame against one that was drawn in full: no pixel may differ by more than 2 of 255.

The speed script on the sample workspaces, 1920×1200 pixels on X11 and 4 cores, with the X server and a compositor on the same 4:

| frames a second without a GPU | everything drawn in full | with the shorter ways above | only what changed |
| --- | ---: | ---: | ---: |
| scrolling the sidebar | 15 | 25 | 35 |
| a fling through it | 19 | 30 | 43 |
| typing | 12 | 29 | 38 |
| an answer streams in | 13 | 30 | 45 |

A letter typed or a caret costs about 2 ms of drawing there, and a scroller that fades 0.5 ms. On an RTX 4000 the median frame went from 0.62 to 0.33 ms, and what the CPU does for a frame stays at 2 ms.

## Lifetime and presentation

- One renderer per window. The window thread serializes all calls. Native handles stay valid through destroy. Windows gives HINSTANCE and HWND, Wayland gives wl_display and wl_surface, X11 gives an Xlib Display of its own, which no events of the window come to, and the Window. Headless requires no native window or display server.
- Create returns null on failure. Extents are physical pixels, scale is pixels per logical point. The host skips zero extents while minimized. Resize takes effect before the next draw. On failure keep the last good frame and report false. The renderer owns presentation, swap chain, pacing and GPU resource retirement. Destroy drains outstanding work.
- The host passes a complete frame, with the units, ordering and flags of ui_host_abi.h. Windows lowers icons into runs before draw. Linux passes them on as `icons`, and its `shape` draws them as glyphs: the renderer only looks which bands have some, so a band with an icon and no text is drawn too. A pointer may be null for zero count. Inputs and callbacks are borrowed only for the call. Copy anything the GPU will still read. Clear with clear_rgba. Present once unless headless or UI_PRESENT_OFFSCREEN is set. Preserve the last completed image for readback.
- Draw returns CPU encode and submit microseconds, at least one on success, zero on failure. Do not wait for GPU completion on each draw. Pending takes a prior token or zero for the most recent submission. Return zero when complete or a stable nonzero token to check again. Read synchronizes and writes tight top-down BGRA8 bytes for the current extent. Fail without writing if capacity is too small. `ui_renderer_wait` returns when the GPU has drawn all it got. With a stopped clock, as for pictures and films, the host calls it in `blood_ui_gpu_fence` and before it waits for events, so that a slow GPU takes the same steps as a fast one.

- The renderer finds out what lies under watched glass, and tells it later: while `ui_renderer_pending` isn't zero, ask `ui_renderer_glass` again soon, also while no frame is due, or the glass of a window at rest keeps the wrong look, and turn each answer into `UI_EV_GLASS`. Nothing calls back from another thread.
- A window that draws its own frame, as on Linux, gives `UiExtent.margin_px` for the room of its shadow around it, and `corner_radius`, `shadow` and `dark_frame` with each frame. The surface is larger by the margin on each side, and everything else, reading pixels too, stays the size of the window. All are 0 where the system makes the frame.
- `ui_renderer_cost` tells what the last frame cost: its draw calls, and how long the system let us wait for a picture or took to accept it, which isn't our work and isn't in what draw returns. After `ui_renderer_time(renderer, true)` the GPU measures each frame with its own clock, and `ui_renderer_timed` hands out the answers that are here. All three are for the HUD and the bench, so a host can leave them out.
- The caret blinks in the host: it scales the fill of the quad with `QUAD_CARET` before draw. Display P3 stays on the Mac: the host turns such pictures into sRGB.

## Text and images

Bits 30 and 31 of `GlyphInst.clip_ix` both set mean vibrant ink (`Color.vibrant`), below them are 14 bits of a soft edge in 1/64 pt and 16 bits of the clip, 0xFFFF for none.

The host begins the text frame once. The renderer copies frame clips into mutable storage and calls shape in draw order for each overlay (0 or 1) and band. Use UINT32_MAX for all bands in that overlay. Append at start and return the new total, bounded by capacity. The callback may append clips and update clip_count. Positions and sizes of the resulting GlyphInst are physical pixels, and its place in the atlas is a fraction of the atlas. Glyph colors are linear premultiplied, including each separate color emoji layer.

After shaping, call atlas for tightly packed R8 coverage and its pixel dimensions. Upload dirty rows [first_row, end_row) before drawing glyphs. Equal bounds mean no changes. The pointer lasts through draw. The first upload is full. Call invalidate on a failed upload or loss of the GPU atlas so the next upload is full. `color_atlas` works the same for emoji made of pictures and for the icons of files. A null glyph source is valid for a frame without runs.

Texture keys keep image IDs and external slots separate. Upload replaces the key on success. Stride is bytes per row, order is 0 for RGBA8 or 1 for BGRA8, matching ui.PixelOrder. `id` is `ImageInst.image` without `UI_IMAGE_EXTERNAL`, so a picture keeps `UI_IMAGE_PICTURE`. Alpha is straight. The host checks buffer lengths. Release of an absent key is harmless.

## Tests

`sh packages/blood/ui/renderer/test.sh` draws small frames and looks at their pixels, on Linux and on Windows. `UI_GPU=software` takes the software driver and `UI_GPU=opengl` does without Vulkan. With the name of a file it writes a picture of glass, bars and materials there. The variable works for the app too.

The shaders have the names and the order of `ui/mac/shaders.metal.inc`. A change to one goes into both.

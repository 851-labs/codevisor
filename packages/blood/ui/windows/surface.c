#define COBJMACROS
#include <windows.h>
#include <dxgi.h>
#include "ui_win.h"
#include "../ui_renderer.h"

#include "pictures.inc"
#include "clear_surface.inc"

struct UiGpu {
    UiPictures *pictures;
    UiPicturesCome delivery;
    ImageInst *resolved;
    uint32_t capacity;
    UiRenderer *renderer;
    UiExtent extent;
    UiText *text;
    uint32_t background;
    ClearSurface *clear; // Of a window that is clear where nothing is drawn.
    // A bit for each number in use, from 1 on.
    uint64_t images[UI_MAX_IMAGES / 64];
};

static UiExtent extent(uint32_t w, uint32_t h, float scale) {
    return (UiExtent){(uint32_t)roundf(w * scale), (uint32_t)roundf(h * scale), scale};
}
void ui_gpu_set_theme(UiGpu *g, bool light) { g->background = g->clear ? 0 : light ? 0xfafafaff : 0x191919ff; }
UiGpu *ui_gpu_create(const UiWinSurface *native, uint32_t w, uint32_t h, float scale) {
    UiGpu *g = calloc(1, sizeof(*g));
    if (!g)
        return NULL;
    UiSurface surface = {.kind = UI_HEADLESS};
    if (native->hwnd) {
        surface.kind = UI_WIN32;
        surface.win32.instance = GetModuleHandleW(NULL);
        surface.win32.hwnd = native->hwnd;
        if (native->is_clear) surface.win32.panel = g->clear = clear_surface_create(native->hwnd);
    }
    g->extent = extent(w, h, scale);
    g->renderer = ui_renderer_create(&surface, g->extent);
    if (!g->renderer && g->clear) {
        // Without Direct3D 12 nothing can be clear, and an opaque window is better than none.
        clear_surface_destroy(g->clear);
        surface.win32.panel = g->clear = NULL;
        g->renderer = ui_renderer_create(&surface, g->extent);
    }
    g->text = ui_text_create(scale);
    g->delivery = native->hwnd ? UI_PICTURES_LATER : UI_PICTURES_AT_ONCE;
    g->pictures = ui_pictures_create(g->renderer, picture_arrived, native->hwnd);
    if (!g->renderer || !g->text || !g->pictures) {
        ui_gpu_destroy(g);
        return NULL;
    }
    ui_gpu_set_theme(g, native->theme_light);
    return g;
}
void ui_gpu_destroy(UiGpu *g) {
    if (!g)
        return;
    ui_pictures_destroy(g->pictures);
    _aligned_free(g->resolved);
    if (g->renderer)
        ui_renderer_destroy(g->renderer);
    if (g->clear)
        clear_surface_destroy(g->clear);
    if (g->text)
        ui_text_destroy(g->text);
    free(g);
}
bool ui_gpu_resize(UiGpu *g, uint32_t w, uint32_t h, float scale) {
    if (!g || !w || !h)
        return false;
    UiExtent next = extent(w, h, scale);
    if (!ui_renderer_resize(g->renderer, next))
        return false;
    g->extent = next;
    ui_text_set_scale(g->text, scale);
    return true;
}
static uint32_t shape(void *ctx, const UiFrame *f, uint32_t overlay, uint32_t band, GlyphInst *out, uint32_t start,
                      uint32_t cap, ClipRect *clips, uint32_t *count, uint32_t max_clips) {
    if (band == UINT32_MAX)
        return start + ui_text_shape(ctx, f->runs, f->run_count, f->text, f->text_len, overlay, out, start, cap, clips,
                                     count, max_clips, f->clip_count);
    return start + ui_text_shape_band(ctx, f->runs, f->run_count, f->text, f->text_len, overlay, band, out, start, cap,
                                      clips, count, max_clips, f->clip_count);
}
static const uint8_t *atlas(void *ctx, uint32_t *w, uint32_t *h, uint32_t *first, uint32_t *end) {
    *w = *h = UI_ATLAS_DIM;
    *first = *end = 0;
    ui_text_take_dirty(ctx, first, end);
    return ui_text_atlas(ctx);
}
void ui_gpu_pictures(UiGpu *g, const IconRun *icons, uint32_t count, const uint8_t *text, uint64_t len) {
    UiScene scene = {.icons = icons, .icon_count = count, .text = text, .text_len = len};
    ui_pictures_collect(g->pictures, &scene, g->delivery);
}

static const ImageInst *resolve_images(UiGpu *g, const ImageInst *images, uint32_t count) {
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t shown = ui_pictures_shown(g->pictures, images[i].image);
        if (shown == images[i].image) continue;
        if (g->capacity < count) {
            ImageInst *next = _aligned_malloc(sizeof(*next) * count, _Alignof(ImageInst));
            if (!next) return images;
            _aligned_free(g->resolved);
            g->resolved = next;
            g->capacity = count;
        }
        if (images != g->resolved) {
            memcpy(g->resolved, images, sizeof(*images) * count);
            images = g->resolved;
        }
        g->resolved[i].image = shown;
    }
    return images;
}
static const uint8_t *icon_atlas(void *ctx, uint32_t *w, uint32_t *h, uint32_t *first, uint32_t *end) {
    *w = *h = UI_ICON_ATLAS_DIM;
    *first = *end = 0;
    ui_text_take_dirty_icons(ctx, first, end);
    return ui_text_icon_atlas(ctx);
}
static void invalidate(void *ctx) { ui_text_mark_all_dirty(ctx); }
uint64_t ui_gpu_render(UiGpu *g, const QuadInst *q, uint32_t qn, const TriInst *t, uint32_t tn, const TextRun *runs,
                       uint32_t rn, const uint8_t *bytes, uint64_t len, const StrokeInst *strokes, uint32_t sn,
                       const ImageInst *images, uint32_t in, const ClipRect *clips, uint32_t cn, float sidebar,
                       uint64_t flags) {
    UiFrame frame = {.quads = q,
                     .quad_count = qn,
                     .tris = t,
                     .tri_count = tn,
                     .runs = runs,
                     .run_count = rn,
                     .text = bytes,
                     .text_len = len,
                     .strokes = strokes,
                     .stroke_count = sn,
                     .images = resolve_images(g, images, in),
                     .image_count = in,
                     .clips = clips,
                     .clip_count = cn,
                     .flags = flags,
                     .clear_rgba = g->background};
    UiGlyphSource source = {.context = g->text, .shape = shape, .atlas = atlas, .invalidate = invalidate,
                            .color_atlas = icon_atlas};
    ui_text_begin_frame(g->text);
    return ui_renderer_draw(g->renderer, &frame, &source);
}
UiText *ui_gpu_text(UiGpu *g) { return g->text; }
bool ui_gpu_register_face(UiGpu *g, uint32_t face, const uint8_t *spec, uint64_t len, uint32_t weight) {
    return ui_text_register_face(g->text, face, spec, len, weight);
}
uint32_t ui_gpu_glass(UiGpu *g, UiGlassTurn *turns, uint32_t capacity) {
    return ui_renderer_glass(g->renderer, turns, capacity);
}
void ui_gpu_wait(UiGpu *g) { ui_renderer_wait(g->renderer); }
void ui_gpu_prepare_overlay(UiGpu *g) { ui_renderer_prepare_overlay(g->renderer); }
uint64_t ui_gpu_pending_fence(UiGpu *g, uint64_t token) { return ui_renderer_pending(g->renderer, token); }
uint64_t ui_gpu_read_pixels(UiGpu *g, uint8_t *dst, uint64_t cap) {
    UiExtent e = g->extent;
    if (!dst || !cap)
        return ((uint64_t)e.width_px << 32) | e.height_px;
    return ui_renderer_read(g->renderer, dst, cap) ? 4ull * e.width_px * e.height_px : 0;
}
// 0 asks for a number that no other picture has.
uint32_t ui_gpu_upload_image(UiGpu *g, uint32_t id, const uint8_t *pixels, uint64_t len, uint32_t w, uint32_t h) {
    if (!w || !h || w > UINT32_MAX / 4 || len < 4ull * w * h || !pixels || id > UI_MAX_IMAGES)
        return 0;
    if (!id)
        do id++; while (id <= UI_MAX_IMAGES && g->images[(id - 1) / 64] >> (id - 1) % 64 & 1);
    if (id > UI_MAX_IMAGES || !ui_renderer_upload(g->renderer, (UiTextureKey){UI_IMAGE, id}, pixels, w, h, w * 4, 0))
        return 0;
    g->images[(id - 1) / 64] |= 1ull << (id - 1) % 64;
    return id;
}
void ui_gpu_release_image(UiGpu *g, uint32_t id) {
    if (!id || id > UI_MAX_IMAGES)
        return;
    ui_renderer_release(g->renderer, (UiTextureKey){UI_IMAGE, id});
    g->images[(id - 1) / 64] &= ~(1ull << (id - 1) % 64);
}
bool ui_gpu_upload_external_pixels(UiGpu *g, uint32_t slot, const uint8_t *pixels, uint64_t len, uint32_t w, uint32_t h,
                                   uint32_t stride, uint32_t order) {
    if (!w || !h || stride < 4ull * w || len < (uint64_t)stride * h || !pixels || order > 1)
        return false;
    return ui_renderer_upload(g->renderer, (UiTextureKey){UI_EXTERNAL, slot}, pixels, w, h, stride, order);
}
bool ui_gpu_clear_external_texture(UiGpu *g, uint32_t slot) {
    ui_renderer_release(g->renderer, (UiTextureKey){UI_EXTERNAL, slot});
    return true;
}

#include <wincodec.h>
#define RELEASE_COM(x)                                                                                                 \
    do {                                                                                                               \
        if (x)                                                                                                         \
            IUnknown_Release((IUnknown *)x);                                                                           \
    } while (0)
bool ui_gpu_save_png(UiGpu *g, const char *path) {
    WCHAR file[32768];
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, file, 32768))
        return false;
    uint32_t w = g->extent.width_px, h = g->extent.height_px;
    uint64_t bytes = 4ull * w * h;
    if (bytes > UINT32_MAX)
        return false;
    uint8_t *pixels = malloc(bytes);
    if (!pixels)
        return false;
    if (!ui_renderer_read(g->renderer, pixels, bytes)) {
        free(pixels);
        return false;
    }
    HRESULT apartment = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    IWICImagingFactory *factory = NULL;
    IWICStream *stream = NULL;
    IWICBitmapEncoder *encoder = NULL;
    IWICBitmapFrameEncode *frame = NULL;
    HRESULT hr = CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory,
                                  (void **)&factory);
    if (SUCCEEDED(hr))
        hr = IWICImagingFactory_CreateStream(factory, &stream);
    if (SUCCEEDED(hr))
        hr = IWICStream_InitializeFromFilename(stream, file, GENERIC_WRITE);
    if (SUCCEEDED(hr))
        hr = IWICImagingFactory_CreateEncoder(factory, &GUID_ContainerFormatPng, NULL, &encoder);
    if (SUCCEEDED(hr))
        hr = IWICBitmapEncoder_Initialize(encoder, (IStream *)stream, WICBitmapEncoderNoCache);
    if (SUCCEEDED(hr))
        hr = IWICBitmapEncoder_CreateNewFrame(encoder, &frame, NULL);
    if (SUCCEEDED(hr))
        hr = IWICBitmapFrameEncode_Initialize(frame, NULL);
    if (SUCCEEDED(hr))
        hr = IWICBitmapFrameEncode_SetSize(frame, w, h);
    GUID format = GUID_WICPixelFormat32bppBGRA;
    if (SUCCEEDED(hr))
        hr = IWICBitmapFrameEncode_SetPixelFormat(frame, &format);
    if (SUCCEEDED(hr) && !IsEqualGUID(&format, &GUID_WICPixelFormat32bppBGRA))
        hr = E_FAIL;
    if (SUCCEEDED(hr))
        hr = IWICBitmapFrameEncode_WritePixels(frame, h, w * 4, (UINT)bytes, pixels);
    if (SUCCEEDED(hr))
        hr = IWICBitmapFrameEncode_Commit(frame);
    if (SUCCEEDED(hr))
        hr = IWICBitmapEncoder_Commit(encoder);
    RELEASE_COM(frame);
    RELEASE_COM(encoder);
    RELEASE_COM(stream);
    RELEASE_COM(factory);
    if (SUCCEEDED(apartment))
        CoUninitialize();
    free(pixels);
    return SUCCEEDED(hr);
}

#pragma once
#include "ui_host_abi.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct UiRenderer UiRenderer;
typedef enum { UI_HEADLESS, UI_WIN32, UI_WAYLAND, UI_X11 } UiSurfaceKind;
typedef enum { UI_IMAGE, UI_EXTERNAL } UiTextureKind;
typedef struct {
    UiSurfaceKind kind;
    union {
        struct { void *instance, *hwnd; } win32;
        struct { void *display, *surface; } wayland;
        struct { void *display; unsigned long window; } x11;
    };
} UiSurface;

typedef struct {
    uint32_t width_px, height_px;
    float scale;
} UiExtent;

typedef struct {
    const QuadInst *quads;
    const TriInst *tris;
    const ImageInst *images;
    const StrokeInst *strokes;
    const ClipRect *clips;
    const TextRun *runs;
    const uint8_t *text;
    uint32_t quad_count, tri_count, image_count, stroke_count, clip_count, run_count;
    uint64_t text_len, flags;
    uint32_t clear_rgba; // 0xRRGGBBAA, sRGB
} UiFrame;

// Called synchronously during draw. The host owns the text engine and its atlas.
typedef struct {
    void *context;
    uint32_t (*shape)(void *context, const UiFrame *frame, uint32_t overlay, uint32_t band,
                      GlyphInst *out, uint32_t start, uint32_t capacity,
                      ClipRect *clips, uint32_t *clip_count, uint32_t clip_capacity);
    const uint8_t *(*atlas)(void *context, uint32_t *width, uint32_t *height,
                            uint32_t *first_row, uint32_t *end_row);
    void (*invalidate)(void *context);
} UiGlyphSource;

typedef struct {
    UiTextureKind kind;
    uint32_t id;
} UiTextureKey;

UiRenderer *ui_renderer_create(const UiSurface *surface, UiExtent extent);
void ui_renderer_destroy(UiRenderer *renderer);
bool ui_renderer_resize(UiRenderer *renderer, UiExtent extent);
uint64_t ui_renderer_draw(UiRenderer *renderer, const UiFrame *frame, const UiGlyphSource *glyphs);
uint64_t ui_renderer_pending(UiRenderer *renderer, uint64_t token);
bool ui_renderer_read(UiRenderer *renderer, uint8_t *bgra, uint64_t capacity);
bool ui_renderer_upload(UiRenderer *renderer, UiTextureKey key, const uint8_t *pixels,
                        uint32_t width, uint32_t height, uint32_t stride, uint32_t order);
void ui_renderer_release(UiRenderer *renderer, UiTextureKey key);

#ifdef __cplusplus
}
#endif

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
        // With `panel`, an ISwapChainPanelNative, the frames go to that, and the window can be clear. Direct3D 12 alone can.
        struct { void *instance, *hwnd, *panel; } win32;
        struct { void *display, *surface; } wayland;
        struct { void *display; unsigned long window; } x11;
    };
} UiSurface;

typedef struct {
    uint32_t width_px, height_px;
    float scale;
    uint32_t margin_px; // Around the window on each side, where its shadow goes. The surface is so much larger.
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
    uint32_t clear_rgba; // 0xRRGGBBAA, sRGB. Below full alpha the window is see-through where the system can.
    const IconRun *icons; // For `shape`, which draws them as glyphs. The renderer only looks where they are.
    uint32_t icon_count;
    // For a window that draws its own frame, and 0 where the system does: its corners in points, and how strong its
    // shadow is.
    float corner_radius, shadow;
    bool dark_frame;
} UiFrame;

// Called synchronously during draw. The host owns the text engine and its atlas. There is room for one clip more for each
// run and each icon.
typedef struct {
    void *context;
    uint32_t (*shape)(void *context, const UiFrame *frame, uint32_t overlay, uint32_t band,
                      GlyphInst *out, uint32_t start, uint32_t capacity,
                      ClipRect *clips, uint32_t *clip_count, uint32_t clip_capacity);
    const uint8_t *(*atlas)(void *context, uint32_t *width, uint32_t *height,
                            uint32_t *first_row, uint32_t *end_row);
    void (*invalidate)(void *context);
    // The same as `atlas` for glyphs with colors of their own: RGBA8, premultiplied after it was encoded as sRGB.
    // A glyph from it has a color of (0, 0, 0, -opacity). Null without such glyphs.
    const uint8_t *(*color_atlas)(void *context, uint32_t *width, uint32_t *height,
                                  uint32_t *first_row, uint32_t *end_row);
} UiGlyphSource;

typedef struct {
    UiTextureKind kind;
    uint32_t id;
} UiTextureKey;

// A watched piece of glass (ui.Glass) that lies over something dark now, or over something bright: UI_EV_GLASS.
typedef struct {
    uint32_t slot;
    bool dark;
} UiGlassTurn;

typedef enum { UI_GPU_DISCRETE, UI_GPU_INTEGRATED, UI_GPU_SOFTWARE } UiGpuKind;
typedef struct {
    UiGpuKind kind;
    char name[128], backend[32];
} UiGpuInfo;

// What the last frame cost. `wait_ns` is how long the system let us wait for a picture to draw on, or to take it back.
typedef struct {
    uint64_t frame, wait_ns;
    uint32_t draws;
    bool timed; // ui_renderer_timed will have an answer for it.
} UiFrameCost;

UiRenderer *ui_renderer_create(const UiSurface *surface, UiExtent extent);
void ui_renderer_destroy(UiRenderer *renderer);
bool ui_renderer_resize(UiRenderer *renderer, UiExtent extent);
uint64_t ui_renderer_draw(UiRenderer *renderer, const UiFrame *frame, const UiGlyphSource *glyphs);
// Optional, after a quiet interval. Drawing never depends on this having run.
void ui_renderer_prepare_overlay(UiRenderer *renderer);
uint64_t ui_renderer_pending(UiRenderer *renderer, uint64_t token);
// Until the GPU has drawn all it got. For pictures and films, where each step has to be done before the next.
void ui_renderer_wait(UiRenderer *renderer);
bool ui_renderer_read(UiRenderer *renderer, uint8_t *bgra, uint64_t capacity);
bool ui_renderer_upload(UiRenderer *renderer, UiTextureKey key, const uint8_t *pixels,
                        uint32_t width, uint32_t height, uint32_t stride, uint32_t order);
// The same when only a part changed. All of them are there, and `part` says which are new.
typedef struct { uint32_t x, y, width, height; } UiTexturePart;
bool ui_renderer_upload_part(UiRenderer *renderer, UiTextureKey key, const uint8_t *pixels,
                             uint32_t width, uint32_t height, uint32_t stride, uint32_t order, UiTexturePart part);
void ui_renderer_release(UiRenderer *renderer, UiTextureKey key);
// Takes what the last frames found out about their watched glass, without waiting. Returns how many it wrote.
uint32_t ui_renderer_glass(UiRenderer *renderer, UiGlassTurn *turns, uint32_t capacity);
void ui_renderer_cost(UiRenderer *renderer, UiFrameCost *cost);
// From now on the GPU says how long it drew each frame, if it can. ui_renderer_timed takes the oldest answer that is
// here, without waiting, and `frame` is the one of UiFrameCost.
void ui_renderer_time(UiRenderer *renderer, bool on);
bool ui_renderer_timed(UiRenderer *renderer, uint64_t *frame, uint64_t *gpu_ns);
void ui_renderer_info(UiRenderer *renderer, UiGpuInfo *info);

#ifdef __cplusplus
}
#endif

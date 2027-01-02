// macOS-specific C interface on top of the shared WindowHost ABI (../ui_host_abi.h):
// MacUnsafeHost native texture binding, optional Metal post-pass hook, a11y_mac.m, and metal_mac.m.
#pragma once
#include "../ui_host_abi.h"

#ifdef __cplusplus
extern "C" {
#endif

// Capability mask returned by macOS blood_ui_capabilities() (all 16 active UI_CAP_* bits:
// 0..=14 and 18; bits 15..=17 remain reserved in packages/blood/ui/window/caps.blood).
#define UI_CAP_MAC_ALL           0x47FFFuLL

// blood_mac_set_external_texture's flags: the texels are premultiplied already; an IOSurface or
// CVPixelBuffer holds linear values rather than sRGB-encoded ones.
#define UI_EXT_PREMULTIPLIED 1u
#define UI_EXT_LINEAR        2u

// TextRun.align backdrop polarity bits (bits 4..5; 0 = auto).
#ifndef UI_RUN_ON_LIGHT
#define UI_RUN_ON_LIGHT      0x10u
#endif
#ifndef UI_RUN_ON_DARK
#define UI_RUN_ON_DARK       0x20u
#endif
// Both together: the ink is a Color.vibrant.
#define UI_RUN_VIBRANT       (UI_RUN_ON_LIGHT | UI_RUN_ON_DARK)

// macOS-only unsafe native-pointer binding (extern service MacUnsafeHost in packages/blood/ui/host/abi.blood):
// binds id<MTLTexture>, CVPixelBufferRef, or IOSurfaceRef (retained until replaced or cleared) to
// external slot 1..UI_MAX_EXTERNAL with UI_EXT_* flags. Returns 1 when bound.
uint64_t blood_mac_set_external_texture(uint64_t host, uint64_t slot, uint64_t kind, uint64_t object, uint64_t flags);

// C-only native window handle & optional Metal post-pass hook.
typedef void (*UiMetalPostPassFn)(void *ctx, void *mtl_device, void *mtl_cmd_buf, void *mtl_target_tex, uint32_t w_pt, uint32_t h_pt, float scale);
void *blood_mac_nswindow(uint64_t host);
void  blood_mac_set_post_pass(uint64_t host, UiMetalPostPassFn fn, void *ctx);

// Default NSNotificationCenter names posted by UiWinDelegate when AppKit reports a failed
// full-screen transition via windowDidFailToEnterFullScreen: or windowDidFailToExitFullScreen:
// (AppKit defines no public NSWindow notification constants for those two delegate callbacks).
// Posted synchronously with `object = window` (and nil userInfo) after resetting in-flight
// shell flags and releasing the shell borrow.
#define UI_MAC_WINDOW_DID_FAIL_TO_ENTER_FULLSCREEN_NOTIFICATION \
    "BloodUiWindowDidFailToEnterFullScreenNotification"
#define UI_MAC_WINDOW_DID_FAIL_TO_EXIT_FULLSCREEN_NOTIFICATION \
    "BloodUiWindowDidFailToExitFullScreenNotification"

// Custom per-material Metal fragment pipeline slots (1..UI_MAX_MATERIALS), selected when
// QuadInst.kind == UI_QUAD_MATERIAL_BASE + slot (reusing quad_vs and quad_fs's dual-source
// QuadFOut blend contract; pass msl_src == NULL / msl_len == 0 to clear). Returns slot or 0.
#define UI_QUAD_MATERIAL_BASE 64u
#define UI_MAX_MATERIALS      8u
uint32_t blood_mac_register_material(uint64_t host, uint32_t slot, const char *msl_src, uint64_t msl_len, const char *fn_name, uint64_t fn_len);

#ifdef __OBJC__
// What accessibility needs from the view that takes the text (shell_mac.m).
@protocol UiTextGeometry
- (BOOL)screenRect:(NSRect *)out ofText:(NSRange)range lines:(uint32_t)most;
- (NSRange)visibleText;
- (void)selectText:(NSRange)range;
- (void)replaceText:(NSRange)range with:(NSString *)text;
@end
#endif

// Native macOS accessibility adapter internal C interface (a11y_mac.m -> shell_mac.m).
typedef struct UiMacA11y UiMacA11y;
typedef void (*UiA11yActionCb)(void *ctx, uint32_t action, uint64_t node_id);
UiMacA11y *ui_mac_a11y_create(void *ns_view_or_null, UiA11yActionCb cb, void *ctx);
void       ui_mac_a11y_set_ui_scale(UiMacA11y *a, float ui_scale);
bool       ui_mac_a11y_update(
    UiMacA11y *a,
    const UiA11yNode *nodes, uint64_t node_count,
    const uint64_t *removed, uint64_t removed_count,
    const uint8_t *text_bytes, uint64_t text_len,
    uint64_t focus_id, bool focus_changed
);
// Gives a screen reader that asks right now time for its next questions, up to 8 ms.
void       ui_mac_a11y_answer(void);
bool       ui_mac_a11y_announce(UiMacA11y *a, const uint8_t *text, uint64_t text_len, bool polite);
// For a tree that has only a part of the view: what holds its roots, and where in the view it begins, in points.
void       ui_mac_a11y_place(UiMacA11y *a, void *container, float x, float y);
// The keyboard is with another tree of the window, so nothing in this one has the focus.
void       ui_mac_a11y_set_away(UiMacA11y *a, bool away);
uint64_t   ui_mac_a11y_count(UiMacA11y *a);
void      *ui_mac_a11y_root_children(UiMacA11y *a);
void      *ui_mac_a11y_focused_element(UiMacA11y *a);
// The text of the focused text area, or NULL.
void      *ui_mac_a11y_focused_text(UiMacA11y *a);
void      *ui_mac_a11y_hit_test(UiMacA11y *a, float screen_x, float screen_y);
uint64_t   ui_mac_a11y_node_count(UiMacA11y *a);
void       ui_mac_a11y_detach(UiMacA11y *a);
void       ui_mac_a11y_destroy(UiMacA11y *a);

// Metal renderer internal C interface (metal_mac.m -> shell_mac.m).
typedef struct UiMetal UiMetal;
UiMetal *ui_metal_create(void *ca_metal_layer_or_null, uint32_t width_pt, uint32_t height_pt, float scale, bool headless);
void     ui_metal_resize(UiMetal *m, uint32_t width_pt, uint32_t height_pt, float scale);
uint64_t ui_metal_render(
    UiMetal *m,
    const QuadInst *quads, uint32_t quad_count,
    const TextRun *runs, uint32_t run_count,
    const uint8_t *text_bytes, uint64_t text_len,
    const StrokeInst *strokes, uint32_t stroke_count,
    const ImageInst *images, uint32_t image_count,
    bool sync_transaction
);
uint64_t ui_metal_gpu_fence(UiMetal *m, uint64_t token);
// UI_METAL_FRAME_NO_GLYPH_BUDGET suppresses per-frame cold-glyph deferral without forcing a
// synchronous CATransaction present.
#define UI_METAL_FRAME_SYNC            (1u << 0)
#define UI_METAL_FRAME_OFFSCREEN       (1u << 1)
#define UI_METAL_FRAME_NO_GLYPH_BUDGET (1u << 2)
// The full frame: clip slots 0..clip_count are the frame's clips, the ones StrokeInst.meta[0] and
// TriInst.meta[0] name; shaped text and icon clips take the slots after them.
uint64_t ui_metal_render_frame(
    UiMetal *m, const QuadInst *quads, uint32_t quad_count, const TriInst *tris, uint32_t tri_count,
    const IconRun *icons, uint32_t icon_count, const TextRun *runs, uint32_t run_count,
    const uint8_t *text_bytes, uint64_t text_len, const StrokeInst *strokes, uint32_t stroke_count,
    const ImageInst *images, uint32_t image_count, const ClipRect *clips, uint32_t clip_count,
    uint32_t flags
);
bool     ui_metal_register_face(UiMetal *m, uint32_t face, const uint8_t *spec, uint64_t spec_len, uint32_t weight);
bool     ui_metal_set_face_features(UiMetal *m, uint32_t face, const uint8_t *spec, uint64_t spec_len);
uint64_t ui_metal_field_offsets(UiMetal *m, const uint8_t *text, uint64_t len, float size, uint64_t face, const uint64_t *bytes, uint64_t count, float *out, uint64_t cap);
bool     ui_metal_measure_text_cached(UiMetal *m, const uint8_t *text, uint64_t text_len, float size_pt, uint32_t weight, float *width);
float    ui_metal_measure_text(UiMetal *m, const uint8_t *text, uint64_t text_len, float size_pt, uint32_t weight, const uint8_t *family, uint64_t family_len);
bool     ui_metal_font_metrics(UiMetal *m, float size_pt, uint32_t face, float out[4]);
uint32_t ui_metal_upload_image(UiMetal *m, uint32_t image, const uint8_t *rgba, uint64_t len, uint32_t w, uint32_t h);
void     ui_metal_release_image(UiMetal *m, uint32_t image);
bool     ui_metal_set_external(UiMetal *m, uint32_t slot, uint32_t kind, void *object, uint32_t flags);
bool     ui_metal_upload_external(UiMetal *m, uint32_t slot, const uint8_t *px, uint64_t len, uint32_t w, uint32_t h, uint64_t row_bytes, uint32_t order);
bool     ui_metal_clear_external(UiMetal *m, uint32_t slot);
uint64_t ui_metal_evict_icon(UiMetal *m, const uint8_t *key, uint64_t key_len);
void     ui_metal_set_icon_ready_cb(UiMetal *m, void (*cb)(void *), void *ctx);
// Calls `turned` from any thread, with `host`, when the watched glass in `slot` lies over dark or bright things
// and its quad said otherwise.
void     ui_metal_set_glass_cb(UiMetal *m, void (*turned)(uint64_t host, uint32_t slot, bool dark), uint64_t host);
// Calls `told` from any thread, with `host`, when a picture could not be drawn (UI_PICTURE_*), and with 0 once one can
// be drawn again. `same` is the number that all pictures of one thing share.
void     ui_metal_set_picture_cb(UiMetal *m, void (*told)(uint64_t host, uint32_t same, uint32_t failure), uint64_t host);
void     ui_metal_set_shader_ready_cb(UiMetal *m, void (*cb)(void *), void *ctx);
void     ui_metal_set_post_pass(UiMetal *m, UiMetalPostPassFn fn, void *ctx);
// The opaque color, in sRGB, that every frame starts from. Without it they start transparent.
void     ui_metal_set_clear(UiMetal *m, double r, double g, double b);
// The number of the next frame.
uint32_t ui_metal_frame(const UiMetal *m);
// Lets go of what only a window in motion needs.
void     ui_metal_rest(UiMetal *m);
// Keeps the caret solid until it is let go.
void     ui_metal_hold_caret(UiMetal *m, bool held, bool unseen);
// Frames for a window of another process, see share_mac.inc. `fn` runs on any thread, once the GPU has finished the
// `nth`, or failed, without a surface.
typedef void (*UiSharedFrameFn)(void *ctx, uint32_t ix, uint64_t nth, void *surface);
bool     ui_metal_share_frames(UiMetal *m, UiSharedFrameFn fn, void *ctx);
void     ui_metal_share_took(UiMetal *m, uint32_t ix);
bool     ui_metal_show_surface(UiMetal *m, uint32_t slot, void *surface);
bool     ui_metal_can_draw_again(const UiMetal *m);
bool     ui_metal_draw_again(UiMetal *m);
bool     ui_metal_register_material(UiMetal *m, uint32_t slot, const char *msl_src, size_t msl_len, const char *fn_name, size_t fn_len, char *err_buf, size_t err_cap);
bool     ui_metal_reload_shaders_from_source(UiMetal *m, const char *msl_src, size_t len, char *err_buf, size_t err_cap);
bool     ui_metal_reload_shaders_async(UiMetal *m, const uint8_t *msl_src, uint64_t len);
uint64_t ui_metal_shader_reload_status(UiMetal *m, uint8_t *msg_out, uint64_t msg_cap);
uint64_t ui_metal_dropped_frames(UiMetal *m);
uint64_t ui_metal_dropped_quads(UiMetal *m);
// Monotonic cumulative glyph-cache counters (NULL-safe, returning 0).
// ui_metal_atlas_overflows counts committed frames that hit a glyph-atlas, hash-table, or
// stale/spilled dedicated-pool overflow, including offscreen frames recovered by the one-shot
// reset-and-retry.
// ui_metal_dropped_glyphs counts fallback missing-glyph boxes emitted in committed frames (0 when
// the one-shot offscreen retry recovers the frame).
uint64_t ui_metal_atlas_overflows(UiMetal *m);
uint64_t ui_metal_dropped_glyphs(UiMetal *m);
bool     ui_metal_trace_enabled(const UiMetal *m);
void     ui_metal_trace_sync_tx(UiMetal *m, uint32_t reason_mask, bool flushed, uint64_t flush_ns);
bool     ui_metal_save_png(UiMetal *m, const char *path);
bool     ui_metal_screenshot(UiMetal *m, const char *path);
uint64_t ui_metal_read_pixels(UiMetal *m, uint8_t *dst, uint64_t dst_cap);
// The pixels of a picture of View.picture by its number, as far as it is there.
struct CGImage *ui_metal_picture_image(UiMetal *m, uint32_t number) __attribute__((cf_returns_retained));
void     ui_metal_destroy(UiMetal *m);

#ifdef __cplusplus
}
#endif

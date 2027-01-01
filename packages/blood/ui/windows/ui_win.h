#pragma once
#include "text_win.h"
#include "../ui_renderer.h"
#ifdef __cplusplus
extern "C" {
#endif
// -----------------------------------------------------------------------------
typedef enum UiWinSurfaceKind {
    UI_WIN_SURFACE_HEADLESS = 0, // Offscreen B8G8R8A8_UNORM_SRGB render target + readback
    UI_WIN_SURFACE_DCOMP    = 1, // SwapChainForComposition (premultiplied alpha, ready for DirectComposition)
    UI_WIN_SURFACE_HWND     = 2  // SwapChainForHwnd (flip-discard)
} UiWinSurfaceKind;

typedef struct UiWinSurface {
    UiWinSurfaceKind kind;
    void            *hwnd;        // HWND when kind == UI_WIN_SURFACE_HWND or UI_WIN_SURFACE_DCOMP
    bool             prefer_warp; // Force WARP software rasterizer (deterministic headless CI)
    bool             is_overlay;  // Overlay HUD surface (disables ClearType; 0 B companion atlas)
    bool             theme_light; // Initial opaque clear theme (false = dark, true = light)
} UiWinSurface;

typedef struct UiGpu UiGpu;
#define WM_UI_PICTURE (WM_APP + 42u)
void ui_gpu_pictures(UiGpu *g, const IconRun *icons, uint32_t count, const uint8_t *text, uint64_t len);

UiGpu   *ui_gpu_create(const UiWinSurface *surf, uint32_t width_pt, uint32_t height_pt, float scale);
void     ui_gpu_destroy(UiGpu *g);
// Sets the opaque background clear theme (false = dark, true = light), matching macOS content_bg.
void     ui_gpu_set_theme(UiGpu *g, bool light);
bool     ui_gpu_resize(UiGpu *g, uint32_t width_pt, uint32_t height_pt, float scale);
uint32_t ui_gpu_glass(UiGpu *g, UiGlassTurn *turns, uint32_t capacity);
void ui_gpu_wait(UiGpu *g);
void ui_gpu_prepare_overlay(UiGpu *g);
uint64_t ui_gpu_pending_fence(UiGpu *g, uint64_t token);
// Renders one full frame (quads, vibrancy, tris, images, strokes, text) and returns encode+submit us.
uint64_t ui_gpu_render(
    UiGpu *g,
    const QuadInst *quads, uint32_t quad_count,
    const TriInst *tris, uint32_t tri_count,
    const TextRun *runs, uint32_t run_count,
    const uint8_t *text_bytes, uint64_t text_len,
    const StrokeInst *strokes, uint32_t stroke_count,
    const ImageInst *images, uint32_t image_count,
    const ClipRect *clips, uint32_t clip_count,
    float sidebar_w_pt,
    uint64_t flags
);
bool     ui_gpu_register_face(UiGpu *g, uint32_t face, const uint8_t *spec, uint64_t spec_len, uint32_t weight);
uint32_t ui_gpu_upload_image(UiGpu *g, uint32_t image, const uint8_t *rgba, uint64_t len, uint32_t w, uint32_t h);
void     ui_gpu_release_image(UiGpu *g, uint32_t image);
bool     ui_gpu_upload_external_pixels(
    UiGpu *g, uint32_t slot,
    const uint8_t *pixels, uint64_t pixels_len,
    uint32_t w, uint32_t h, uint32_t row_bytes, uint32_t order
);
bool     ui_gpu_clear_external_texture(UiGpu *g, uint32_t slot);
UiText  *ui_gpu_text(UiGpu *g);
// Pixel size query & readback: dst == NULL || dst_cap == 0 returns ((px_w << 32) | px_h)
// (even on a live windowed surface before the first render); otherwise copies tight BGRA8 rows
// (px_w * 4 bytes/row, sRGB-encoded linear-premultiplied) from the latest rendered frame (replaying
// the last frame into a transient offscreen target for live HWND surfaces) and returns bytes written.
uint64_t ui_gpu_read_pixels(UiGpu *g, uint8_t *dst, uint64_t dst_cap);
// Saves the latest rendered frame as a straight-alpha RGBA8 sRGB PNG (unpremultiplied in linear space).
bool     ui_gpu_save_png(UiGpu *g, const char *path);
#define UI_CAP_WIN_BASE (       \
    UI_CAP_TRIS               | \
    UI_CAP_HOTKEYS            | \
    UI_CAP_EXTERNAL_TEX       | \
    UI_CAP_UI_SCALE           | \
    UI_CAP_PANEL_ORIGIN       | \
    UI_CAP_LAYER_OVERLAY      | \
    UI_CAP_SCREEN_SHARE_PRIV  | \
    UI_CAP_A11Y               | \
    UI_CAP_IME                | \
    UI_CAP_DRAWN_ALERTS         \
)

typedef enum UiWinCursor {
    UI_WIN_CURSOR_ARROW       = 0,
    UI_WIN_CURSOR_IBEAM       = 1,
    UI_WIN_CURSOR_HAND        = 2,
    UI_WIN_CURSOR_SIZE_WE     = 3,
    UI_WIN_CURSOR_SIZE_NS     = 4,
    UI_WIN_CURSOR_WAIT        = 5,
    UI_WIN_CURSOR_CROSS       = 6,
    UI_WIN_CURSOR_NOT_ALLOWED = 7
} UiWinCursor;

// Wakes a UI thread blocked in blood_ui_poll, blood_ui_poll_live, or blood_ui_wait
// (windowed or headless) without a host handle. Race-free and safe from any thread.
void     blood_win_wake_ui(void);
// Returns the live Win32 HWND (opaque void*) owning host, or NULL when invalid or headless.
// Safe to pass to blood_win_set_titlebar, blood_win_set_window_opacity, and blood_win_set_window_icon.
void    *blood_win_hwnd_for_host(uint64_t host);
// Sets whole-window opacity in [0.0f, 1.0f] for the live Blood UI window owning hwnd (opaque HWND)
// via DirectComposition (IDCompositionEffectGroup) or layered-window alpha on the HWND fallback.
// Must be called on the window's owner thread. Clamps finite/infinite alpha; rejects NULL or NaN.
// Returns 1 on success, 0 on failure.
uint32_t blood_win_set_window_opacity(void *hwnd, float alpha);
// Default unified titlebar drag-region height in logical points and flags for blood_win_set_titlebar.
#define BLOOD_WIN_TITLEBAR_DEFAULT_HEIGHT_PT 36.0f
#define BLOOD_WIN_TITLEBAR_CUSTOM_BUTTONS    0x1u // Skip host-drawn Fluent caption buttons (keep HTMIN/MAX/CLOSE).
#define BLOOD_WIN_TITLEBAR_SYSMENU           0x2u // Expose a 36x36 pt top-left HTSYSMENU icon hit region.
#define BLOOD_WIN_TITLEBAR_NO_F11            0x4u // Deliver bare VK_F11 as UI_KEY_F11 instead of toggling fullscreen.
#define BLOOD_WIN_TITLEBAR_MAX_RECTS         256u
// Configures the unified titlebar (UI_WINDOW_UNIFIED_TOOLBAR) for the live Blood UI window owning
// hwnd (opaque HWND): drag-region height in logical points (0 disables HTCAPTION, max 16384),
// BLOOD_WIN_TITLEBAR_* flags, and optional caller-owned HTCLIENT exclusion rects packed as
// rect_count * [x, y, w, h] in logical points (up to BLOOD_WIN_TITLEBAR_MAX_RECTS).
// Must be called on the window's owner thread. Returns 1 on success, 0 on failure.
uint32_t blood_win_set_titlebar(
    void *hwnd, float height_pt, uint32_t flags,
    const float *client_rects_xywh, uint32_t rect_count
);
// Sets the per-window ICON_SMALL and ICON_BIG icons (DPI-scaled via CreateIconIndirect) from
// straight-alpha RGBA8 pixels (1..1024 px per side) for the live Blood UI window owning hwnd
// (opaque HWND). Pass (hwnd, NULL, 0, 0) to restore the EXE's icon resource 1 at the window's DPI.
// Must be called on the window's owner thread. Returns 1 on success, 0 on failure.
uint32_t blood_win_set_window_icon(void *hwnd, const uint8_t *rgba, uint32_t w, uint32_t h);
// Flag bits written to out_words[0] by blood_win_system_appearance, and total word count.
#define BLOOD_WIN_APPEARANCE_APPS_LIGHT    0x01u // Personalize\AppsUseLightTheme != 0 (default 1 when absent).
#define BLOOD_WIN_APPEARANCE_SYSTEM_LIGHT  0x02u // Personalize\SystemUsesLightTheme != 0 (default 0 when absent).
#define BLOOD_WIN_APPEARANCE_TRANSPARENCY  0x04u // Personalize\EnableTransparency != 0 (default 1 when absent).
#define BLOOD_WIN_APPEARANCE_HIGH_CONTRAST 0x08u // SPI_GETHIGHCONTRAST reports HCF_HIGHCONTRASTON.
#define BLOOD_WIN_APPEARANCE_REDUCE_MOTION 0x10u // SPI_GETCLIENTAREAANIMATION reports FALSE.
#define BLOOD_WIN_APPEARANCE_HAS_ACCENT    0x20u // DWM\AccentColor was read into out_words[1].
#define BLOOD_WIN_APPEARANCE_HAS_PALETTE   0x40u // Explorer\Accent\AccentPalette (8 entries) read into out_words[2..9].
#define BLOOD_WIN_APPEARANCE_WORDS         10u
// Reads current Windows OS appearance preferences into out_words[0..min(cap, BLOOD_WIN_APPEARANCE_WORDS)):
//   [0]    BLOOD_WIN_APPEARANCE_* flags
//   [1]    HKCU\Software\Microsoft\Windows\DWM\AccentColor (0xAABBGGRR, 0 when absent)
//   [2..9] HKCU\...\Explorer\Accent\AccentPalette[0..7] (0xAABBGGRR, high byte 0x00, 0 when absent)
// Safe to call from any thread and before blood_ui_open (lazily resolves RegGetValueW from advapi32.dll).
// Does not alter any window's explicit theme. Returns words written (0 when out_words is NULL or cap == 0).
uint32_t blood_win_system_appearance(uint32_t *out_words, uint32_t cap);
// Converts a raw Win32 wheel delta (120 == WHEEL_DELTA per notch) to logical points using
// SPI_GETWHEELSCROLLLINES / SPI_GETWHEELSCROLLCHARS (0 disables scrolling, UINT32_MAX /
// WHEEL_PAGESCROLL scrolls page_pt clamped to [24, 16384] per notch, other values clamp to 1..100
// at 8 pt/unit so the Windows default of 3 equals 24 pt/notch). Preserves sub-notch deltas and sign.
double   ui_win_wheel_delta_pt(int32_t delta, uint32_t scroll_units, uint32_t page_pt);
// Posts a zero-polling wake signal (PostMessageW(hwnd, WM_APP + 1, 0, 0) + wake event)
// to wake a UI thread blocked in blood_ui_poll / MsgWaitForMultipleObjectsEx.
uint64_t ui_win_post_wake(uint64_t host);
// Sets the window's active Win32 cursor shape (applied on WM_SETCURSOR).
uint64_t ui_win_set_cursor(uint64_t host, uint32_t cursor);
// Clamps outer window rect (x, y, w, h) into [work_l, work_r) x [work_t, work_b) using int64
// arithmetic. Returns false on NULL outputs or non-positive/inverted dimensions.
bool     ui_win_clamp_rect_to_work(
    int32_t *x, int32_t *y, int32_t *w, int32_t *h,
    int32_t work_l, int32_t work_t, int32_t work_r, int32_t work_b
);
// Physical monitor bounds (rcMonitor) and DPI scale (dpi / 96.0f) for mixed-DPI origin mapping.
typedef struct UiWinMonitor {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
    float   scale;
} UiWinMonitor;
// Resolves a logical panel origin (x, y) and logical outer size (w_pt, h_pt) in the disjoint
// per-monitor space reported by blood_ui_display_at_pointer / blood_ui_window_display (each
// monitor anchored at its physical rcMonitor.left/top with extents scaled by 1/scale) to a
// physical virtual-screen origin and target monitor scale. Returns false if off-screen or invalid.
bool     ui_win_resolve_panel_origin(
    const UiWinMonitor *mons, size_t mon_count,
    float x, float y, float w_pt, float h_pt,
    int32_t *px_out, int32_t *py_out, float *scale_out
);
// Maps a Win32 VK_* virtual-key code to a UI_KEY_* wire code (else 0).
int32_t  ui_win_vk_to_key(uint32_t vk);
// Returns UI_MOD_REPEAT when WM_KEYDOWN/WM_CHAR lParam has bit 30 (previous state down) set
// and bit 31 (transition state / released) clear; 0 otherwise.
uint32_t ui_win_repeat_mod(uint64_t lparam_bits);
// Returns whether WM_CHAR / WM_UNICHAR should emit text for the current modifier/AltGr state.
bool     ui_win_should_accept_char(uint32_t mods, bool is_altgr);
// Converts a raw MapVirtualKeyW(..., MAPVK_VK_TO_CHAR) result to a lowercase unshifted base
// scalar, returning 0 for dead keys (bit 31 set), controls, surrogates, and 0xF700..0xF8FF.
int32_t  ui_win_mapvk_char_to_scalar(uint32_t raw);
// Decodes one WM_CHAR UTF-16 code unit with surrogate-pair assembly across calls.
// Returns the decoded Unicode scalar (>= 0x20, != 0x7F, outside private function-key range) or 0.
uint32_t ui_win_decode_wm_char(uint16_t *pending_high, uint32_t wparam);
// How pump_win_messages routes a WM_KEYDOWN(VK_SPACE) after peeking ToUnicodeEx(0x4u).
typedef enum UiWinSpaceAction {
    UI_WIN_SPACE_PASS           = 0,
    UI_WIN_SPACE_SKIP_TRANSLATE = 1,
    UI_WIN_SPACE_SKIP_DISPATCH  = 2,
} UiWinSpaceAction;
UiWinSpaceAction ui_win_classify_space_key(uint32_t mods, bool altgr, bool kbd_ok, int rc, const uint16_t *wbuf, int wbuf_len);
// Win32 UTF-8 <-> UTF-16 clipboard helpers (CF_UNICODETEXT), owned by host's HWND when windowed.
bool     ui_win_clipboard_set_utf8(uint64_t host, const uint8_t *utf8, uint64_t len);
uint64_t ui_win_clipboard_get_utf8(uint64_t host, uint8_t *out, uint64_t out_cap);
// Returns D3D12 debug info-queue error count for a live window host (0 when debug layer inactive).
uint64_t ui_win_debug_error_count(uint64_t host);
// Creates an AddRef'd IRawElementProviderSimple* for a live host's UIA root (caller must Release).
void    *ui_win_a11y_root_for_host(uint64_t host);
// Returns the live Win32 HWND (opaque void*) for internal shell tests, or NULL when headless.
void    *ui_win_hwnd_for_host(uint64_t host);

// -----------------------------------------------------------------------------
// C23 UI Automation provider (uia_win.c)
// -----------------------------------------------------------------------------
// Shared window-title buffer capacity (255 UTF-8 bytes plus NUL; at most 255 UTF-16 units plus NUL).
#define UI_WIN_TITLE_CAP 256
// Converts a NUL-terminated UTF-8 title into dst (including its trailing NUL), or copies fallback
// when title_utf8 is NULL/empty or conversion fails. Defined in uia_win.c.
void       ui_win_title_to_wide(const char *title_utf8, wchar_t dst[UI_WIN_TITLE_CAP], const wchar_t *fallback);

typedef struct UiWinA11y UiWinA11y;
// Invoked while holding UiWinA11y's shared SRWLock so ui_win_a11y_destroy drains in-flight
// callbacks before teardown frees ctx. Must be non-blocking and never re-enter ui_win_a11y_*.
typedef void (*UiWinA11yActionFn)(void *ctx, uint32_t action, uint64_t node_id);

UiWinA11y *ui_win_a11y_create(const char *title_utf8, UiWinA11yActionFn on_action, void *action_ctx);
void       ui_win_a11y_set_hwnd(UiWinA11y *a, void *hwnd);
void       ui_win_a11y_set_scale(UiWinA11y *a, float dpi_scale, float ui_scale);
void       ui_win_a11y_set_title(UiWinA11y *a, const char *title_utf8);
// When focus_changed is true, updates focus to focus_id (or clears on 0 / unknown ID).
// When focus_changed is false, preserves existing focus unless the focused node was removed.
bool       ui_win_a11y_update(
    UiWinA11y *a,
    const UiA11yNode *nodes, uint64_t node_count,
    const uint64_t *removed, uint64_t removed_count,
    const uint8_t *text_bytes, uint64_t text_len,
    uint64_t focus_id, bool focus_changed
);
// Returns true only when UiaRaiseNotificationEvent actually succeeds (false when detached,
// headless/no HWND, empty, or no UIA client is listening).
bool       ui_win_a11y_announce(UiWinA11y *a, const uint8_t *text, uint64_t text_len, bool polite);
// Handles WM_GETOBJECT (lParam == UiaRootObjectId) via dynamically loaded UiaReturnRawElementProvider.
intptr_t   ui_win_a11y_handle_get_object(UiWinA11y *a, void *hwnd, uintptr_t wparam, intptr_t lparam);
// Creates an AddRef'd IRawElementProviderSimple* for the window root (caller must Release).
void      *ui_win_a11y_create_root_provider(UiWinA11y *a);
// Detaches the HWND + action callback and drops the shell's owning reference.
void       ui_win_a11y_destroy(UiWinA11y *a);

#ifdef __cplusplus
}
#endif

// Text and icons of a window: from the runs of a frame to glyphs in two atlases. Any thread may measure.
#pragma once
#include "../ui_host_abi.h"

enum {
    UI_FACE_MONO = 4, UI_FACE_LIGHT = 5, UI_FACE_TABULAR_MONO = 6, UI_FACE_ITALIC = 7, UI_FACE_BOLD_ITALIC = 8,
    UI_FACE_MEDIUM_ITALIC = 11, UI_FACE_USER = 16,
    UI_FACE_SLOTS = 256,
};
#define UI_RUN_VIBRANT 0x30u
#define UI_RUN_OVERLAY 0x80u
#define UI_INK_VIBRANT 3u
#define UI_ICON_INK_VIBRANT 1u

// Glyphs side by side in rows. One that finds no room makes it `full`. The next frame then starts with an empty one,
// which is larger if there was only little room.
typedef struct {
    uint8_t *pixels;
    uint32_t side, lanes; // Lanes are 1 for a cover, and 4 for premultiplied RGBA.
    uint32_t x, y, row;
    uint32_t dirty_from, dirty_to;
    uint32_t turn;        // Another number, and everything in it is gone.
    bool full;
} UiAtlas;
// Room for `w` by `h` pixels with a clear one around, or NULL.
uint8_t *ui_atlas_place(UiAtlas *a, uint32_t w, uint32_t h, uint32_t *x, uint32_t *y);
bool ui_atlas_take_dirty(UiAtlas *a, uint32_t *from, uint32_t *to);

typedef struct UiText UiText;
UiText *ui_text_create(float scale);
void ui_text_destroy(UiText *t);
void ui_text_set_scale(UiText *t, float scale);
float ui_text_scale(const UiText *t);
// Empties the atlases that were full. Returns whether one was.
bool ui_text_begin_frame(UiText *t);
UiAtlas *ui_text_atlas(UiText *t, bool colored);
bool ui_text_register_face(UiText *t, uint32_t face, const uint8_t *spec, uint64_t spec_len, uint32_t weight);
// Adds the glyphs of the runs in `band` at `out[start]` and returns how many there are.
uint32_t ui_text_shape(UiText *t, const TextRun *runs, uint32_t run_count, const uint8_t *text, uint64_t text_len, bool overlay, uint32_t band,
    GlyphInst *out, uint32_t start, uint32_t cap, ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap, uint32_t frame_clips);
float ui_text_measure(UiText *t, const uint8_t *text, uint64_t len, float size_pt, uint32_t face, const uint8_t *family, uint64_t family_len);
// Ascent, descent, leading and the height of capitals, in points.
bool ui_text_metrics(UiText *t, float size_pt, uint32_t face, float out[4]);
// The carets before each of the ascending offsets in `bytes`, in points from the start of the text.
uint64_t ui_text_carets(UiText *t, const uint8_t *text, uint64_t len, float size_pt, uint32_t face, const uint64_t *bytes, uint64_t count, float *out);
// A picture letter at `px` pixels in the colored atlas: x, y, width and height.
bool ui_text_emoji(UiText *t, const uint8_t *text, uint32_t len, float px, uint32_t at[4]);

typedef struct UiIcons UiIcons;
UiIcons *ui_icons_create(UiText *t);
void ui_icons_destroy(UiIcons *c);
// An outline that a package brings, in a square of `side` pixels with a byte for each. The caller frees it. NULL when
// nobody brings one of this name.
uint8_t *ui_outline_cover(const char *name, uint32_t side);
// As ui_text_shape.
uint32_t ui_icons_shape(UiIcons *c, const IconRun *icons, uint32_t icon_count, const uint8_t *text, uint64_t text_len, bool overlay, uint32_t band,
    GlyphInst *out, uint32_t start, uint32_t cap, ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap, uint32_t frame_clips);

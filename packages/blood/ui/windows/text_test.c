#include "text_win.h"
#include "../mac/ui_outlines.h"
#include <assert.h>
#include <stdio.h>

// Accent and emoji have more than one byte. Only the grapheme boundaries are caret stops.
static const uint8_t sample[] = "Cafe\xcc\x81 \xf0\x9f\x98\x80";
static const uint64_t stops[] = { 0, 1, 2, 3, 6, 7, 11 };

static uint32_t draw(UiText *text, uint32_t capacity) {
    TextRun run = {
        .rect = { 0, 0, 300, 40 }, .rgba = { 255, 255, 255, 255 },
        .size_milli = 16 * 64, .byte_len = sizeof(sample) - 1
    };
    GlyphInst glyphs[40];
    ClipRect clips[8];
    uint32_t count = 0;
    ui_text_begin_frame(text);
    uint32_t n = ui_text_shape(text, &run, 1, sample, sizeof(sample) - 1, false, glyphs, 0, capacity, clips, &count, 8, 0);
    if (capacity == 5) {
        assert(n == 5);
        return n;
    }
    bool has_color = false;
    for (uint32_t i = 0; i < n; i++) {
        uint16_t rgba[4];
        memcpy(rgba, &glyphs[i].color, sizeof(rgba));
        if (rgba[0] != rgba[2] && rgba[3] != 0) has_color = true;
    }
    assert(has_color);
    return n;
}

// The font for code draws === as one sign unless it is told not to. Then two of the three have no ink.
static void code(UiText *text) {
    TextRun run = {
        .rect = { 0, 0, 80, 20 }, .rgba = { 255, 255, 255, 255 }, .face = UI_FACE_MONO, .size_milli = 13 * 64, .byte_len = 3
    };
    GlyphInst glyphs[4];
    ClipRect clips[2];
    uint32_t count = 0;
    ui_text_begin_frame(text);
    assert(ui_text_shape(text, &run, 1, (const uint8_t *)"===", 3, false, glyphs, 0, 4, clips, &count, 2, 0) == 3);
}

// Check the actual atlas and the clip consumed by the renderer. A baseline
// halfway between pixels rounds down the screen, taking the descender with it.
static void descenders(UiText *text, float scale) {
    const uint8_t letters[] = "gjpqy";
    for (size_t i = 0; i < sizeof(letters)-1; ++i) {
        TextRun run = {
            .rect = { 0, 10.5f / scale, 40, 16 }, .rgba = { 255, 255, 255, 255 },
            .size_milli = 13 * 64, .byte_len = 1
        };
        GlyphInst glyph;
        ClipRect clip;
        uint32_t count = 0;
        ui_text_begin_frame(text);
        assert(ui_text_shape(text, &run, 1, letters+i, 1, false, &glyph, 0, 1, &clip, &count, 1, 0) == 1);
        assert(count == 1);
        uint16_t pos[2], size[2];
        memcpy(pos, &glyph.uv_pos, sizeof(pos));
        memcpy(size, &glyph.uv_size, sizeof(size));
        int x = ui_f16_bits_to_f32(pos[0]) * UI_ATLAS_DIM;
        int y = ui_f16_bits_to_f32(pos[1]) * UI_ATLAS_DIM;
        int w = ui_f16_bits_to_f32(size[0]) * UI_ATLAS_DIM;
        int h = ui_f16_bits_to_f32(size[1]) * UI_ATLAS_DIM;
        const uint8_t *atlas = ui_text_atlas(text);
        int last = -1;
        for (int row = 0; row < h; ++row) {
            for (int col = 0; col < w; ++col) {
                if (!atlas[(y+row)*UI_ATLAS_DIM+x+col]) continue;
                assert(row > 0 && row < h-1 && col > 0 && col < w-1);
                last = row;
            }
        }
        assert(last >= 0);
        float bottom = (clip.rect[1] + clip.rect[3]) * scale;
        assert(glyph.pos[1] + last + 1 <= bottom + 0.001f);
    }
}

// A square with a hole distinguishes an offered outline from a fallback font glyph.
static const UiOutline symbols[] = {{
    .name = "test.frame", .view_box = { 0, 0, 100, 100 }, .even_odd = true,
    .commands = "MLLLZMLLLZ",
    .at = (const float[]){ 0,0, 100,0, 100,100, 0,100, 25,25, 75,25, 75,75, 25,75 }
}, {
    .name = "codevisor.go-to", .view_box = { 0, 0, 100, 100 },
    .commands = "MLLLZ", .at = (const float[]){ 0,0, 50,0, 50,100, 0,100 }
}, {
    // Red, its right half under half of blue. In the lower half green rings that end in nothing at the bottom left.
    .name = "test.colors", .view_box = { 0, 0, 16, 16 }, .commands = "MLLLZ|MLLLZ|MLLLZ",
    .at = (const float[]){ 0,0, 16,0, 16,8, 0,8, 8,0, 16,0, 16,8, 8,8, 0,8, 16,8, 16,16, 0,16 },
    .layers = (const uint8_t[]){ 100, 50, 100 }, .inks = (const uint32_t[]){ 0xFF0000, 0x0000FF, 0 },
    .fades = (const UiOutlineFade[]){
        { 2, 2, { 16, 8 }, { 0, 8 }, { { 0, 0x00FF00 }, { 1, 0xFF00FF00 } }, { 16, 16 } }, { 0 } }
}};
UI_OUTLINES(symbols);

static const uint8_t *outline_row(UiText *text, float scale, const char *symbol) {
    const uint8_t *name = (const uint8_t *)symbol;
    size_t len = strlen(symbol + 1) + 1;
    assert(ui_text_has_outline(name + 1, len - 1));
    TextRun run = {
        .rect = { 0, 0, 20, 20 }, .rgba = { 255, 255, 255, 255 }, .face = UI_FACE_OUTLINE,
        .size_milli = 12 * 64, .byte_len = (uint32_t)len
    };
    GlyphInst g = {0};
    ClipRect clip;
    uint32_t count = 0;
    ui_text_begin_frame(text);
    assert(ui_text_shape(text, &run, 1, name, len, false, &g, 0, 1, &clip, &count, 1, 0) == 1);
    uint16_t color[4];
    memcpy(color, &g.color, sizeof(color));
    assert(color[3] != 0);
    uint16_t pos[2];
    memcpy(pos, &g.uv_pos, sizeof(pos));
    int x = ui_f16_bits_to_f32(pos[0]) * UI_ATLAS_DIM;
    int y = ui_f16_bits_to_f32(pos[1]) * UI_ATLAS_DIM;
    return ui_text_atlas(text) + (y + (int)(10 * scale)) * UI_ATLAS_DIM + x;
}

static void outline(UiText *text, float scale) {
    const uint8_t *right = outline_row(text, scale, "\0codevisor.go-to");
    const uint8_t *left = outline_row(text, scale, "\0arrow.turn.down.left");
    int w = (int)(20 * scale);
    assert(right[w/4] && !left[w/4]);
    for (int x = 0; x < w; ++x) assert(right[x] == left[w-1-x]);
    const uint8_t *row = outline_row(text, scale, "\0test.frame");
    assert(row[0] == 0 && row[(int)(5 * scale)] == 255 && row[(int)(10 * scale)] == 0);
}

static GlyphInst icon(UiText *text, const char *symbol) {
    const uint32_t len = (uint32_t)strlen(symbol);
    TextRun run = {
        .rect = { 0, 0, 16, 16 }, .rgba = { 255, 255, 255, 255 }, .face = UI_FACE_OUTLINE,
        .size_milli = 13 * 64, .byte_len = len
    };
    GlyphInst g = {0};
    ClipRect clip;
    uint32_t count = 0;
    ui_text_begin_frame(text);
    assert(ui_text_shape(text, &run, 1, (const uint8_t *)symbol, len, false, &g, 0, 1, &clip, &count, 1, 0) == 1);
    return g;
}

static bool is(const uint8_t *px, int r, int g, int b, int a) {
    return abs(px[0] - r) < 4 && abs(px[1] - g) < 4 && abs(px[2] - b) < 4 && abs(px[3] - a) < 4;
}

// An icon with colors of its own has them in the atlas for that, and one color in the atlas of the text.
static void colors(UiText *text, float scale) {
    GlyphInst own = icon(text, "\x08test.colors");
    uint16_t pos[2], color[4];
    memcpy(pos, &own.uv_pos, sizeof(pos));
    memcpy(color, &own.color, sizeof(color));
    assert(ui_f16_bits_to_f32(color[3]) == -1);
    const int x = (int)(ui_f16_bits_to_f32(pos[0]) * UI_ICON_ATLAS_DIM), y = (int)(ui_f16_bits_to_f32(pos[1]) * UI_ICON_ATLAS_DIM);
    const int side = (int)(16 * scale);
    const uint8_t *first = ui_text_icon_atlas(text) + (y * UI_ICON_ATLAS_DIM + x) * 4;
    const uint8_t *upper = first + side / 4 * UI_ICON_ATLAS_DIM * 4, *lower = first + side * 5 / 8 * UI_ICON_ATLAS_DIM * 4;
    assert(is(upper + side / 4 * 4, 255, 0, 0, 255) && is(upper + side * 3 / 4 * 4, 127, 0, 128, 255));
    assert(lower[(side - 1) * 4 + 1] > 150 && lower[(side - 1) * 4] == 0 && is(lower, 0, 0, 0, 0));
    uint32_t from = 0, to = 0;
    ui_text_take_dirty_icons(text, &from, &to);
    assert((int)from <= y && (int)to >= y + side && !ui_text_take_dirty_icons(text, &from, &to));

    GlyphInst plain = icon(text, "\x01test.colors");
    memcpy(pos, &plain.uv_pos, sizeof(pos));
    memcpy(color, &plain.color, sizeof(color));
    assert(ui_f16_bits_to_f32(color[3]) == 1);
    const uint8_t *cover = ui_text_atlas(text) + ((int)(ui_f16_bits_to_f32(pos[1]) * UI_ATLAS_DIM) + side / 4) * UI_ATLAS_DIM;
    assert(cover[(int)(ui_f16_bits_to_f32(pos[0]) * UI_ATLAS_DIM) + side / 4] == 255);
}

int main(void) {
    UiText *text = ui_text_create(1);
    assert(text);
    float initial = 0;
    for (int step = 4; step <= 8; step++) {
        float scale = step / 4.f;
        ui_text_set_scale(text, scale);
        outline(text, scale);
        colors(text, scale);
        descenders(text, scale);
        code(text);
        float metrics[4];
        assert(ui_text_font_metrics(text, 13, 0, metrics));
        assert(metrics[0] == 13 && metrics[1] == 3 && metrics[2] == 0);
        float ones = ui_text_measure(text, scale, (const uint8_t *)"1111", 4, 16, UI_FACE_TABULAR_MONO, NULL, 0);
        float zeros = ui_text_measure(text, scale, (const uint8_t *)"0000", 4, 16, UI_FACE_TABULAR_MONO, NULL, 0);
        assert(ones > 0 && fabsf(ones - zeros) < 0.01f);
        float mono = ui_text_measure(text, scale, (const uint8_t *)"Wiii", 4, 16, UI_FACE_MONO, NULL, 0);
        assert(fabsf(mono - 4 * 16 * 0.618f) < 0.1f);
        float width = ui_text_measure(text, scale, sample, sizeof(sample) - 1, 16, 0, NULL, 0);
        if (step == 4) initial = width;
        assert(width > 0 && fabsf(width - initial) < 0.1f);
        float offsets[7];
        assert(ui_text_field_offsets(text, scale, sample, sizeof(sample) - 1, 16, 0, stops, 7, offsets, 7) == 7);
        assert(offsets[0] == 0 && fabsf(offsets[6] - width) < 0.1f);
        for (int i = 1; i < 7; i++) assert(offsets[i] > offsets[i - 1]);

        uint32_t n = draw(text, 40);
        uint32_t top, bottom;
        assert(ui_text_take_dirty(text, &top, &bottom) && bottom > top);
        assert(draw(text, 40) == n);
        assert(!ui_text_take_dirty(text, &top, &bottom));
        // With room for only one more glyph, keep the whole emoji as a monochrome outline.
        draw(text, 5);
        printf("%.2f scale, %.2f points, %u glyph instances\n", scale, width, n);
    }
    ui_text_destroy(text);
}

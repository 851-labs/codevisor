// The letters that are fitted to those of the Mac: emoji and the bullet. test.sh runs it.
#undef NDEBUG
#include "text.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

static const char joy[] = "\xF0\x9F\x98\x80", bullet[] = "\xE2\x80\xA2";

static float width(UiText *t, const char *text, float pt, uint32_t face) {
    return ui_text_measure(t, (const uint8_t *)text, strlen(text), pt, face, NULL, 0u);
}

static void test_emoji(UiText *t) {
    const float small = width(t, joy, 13.0f, 0u), column = width(t, "a", 13.0f, UI_FACE_MONO);
    // Nothing here draws it in color, as on a computer without that font.
    uint32_t at[4];
    if (!ui_text_emoji(t, (const uint8_t *)joy, sizeof joy - 1u, 26.0f, at)) { puts("text: no emoji font, skipped"); return; }
    // Small ones are a fifth larger than large ones, and in a terminal each keeps to its two columns.
    const float large = width(t, joy, 26.0f, 0u), in_columns = width(t, joy, 13.0f, UI_FACE_MONO);
    assert(fabsf(small / large - 0.6f) < 0.01f && fabsf(small / in_columns - 1.2f) < 0.01f);
    assert(in_columns < 2.5f * column);
    // What follows starts after the larger picture.
    const uint64_t stop = sizeof joy - 1u;
    float x = 0.0f;
    assert(ui_text_carets(t, (const uint8_t *)"\xF0\x9F\x98\x80" "a", sizeof joy, 13.0f, 0u, &stop, 1u, &x) == 1u && fabsf(x - small) < 0.01f);
}

// How many pixels a letter covers at 13 points and twice the size.
static float ink(UiText *t, const char *text, uint32_t face) {
    const UiAtlas *atlas = ui_text_atlas(t, false);
    const size_t all = (size_t)atlas->side * atlas->side;
    uint64_t before = 0, after = 0;
    for (size_t i = 0; i < all; i++) before += atlas->pixels[i];
    const TextRun run = { .rect = { 10.0f, 10.0f, 80.0f, 20.0f }, .clip = { 0.0f, 0.0f, 100.0f, 100.0f }, .byte_len = (uint32_t)strlen(text),
        .size_milli = 13 * 64, .face = (uint8_t)face, .rgba = { 0, 0, 0, 255 } };
    GlyphInst glyphs[4];
    ClipRect clips[4];
    uint32_t clip_count = 0;
    assert(ui_text_shape(t, &run, 1u, (const uint8_t *)text, strlen(text), false, 0u, glyphs, 0u, 4u, clips, &clip_count, 4u, 0u) == 1u);
    for (size_t i = 0; i < all; i++) after += atlas->pixels[i];
    return (float)(after - before) / 255.0f;
}

static void test_bullet(UiText *t) {
    // 23 pixels on the Mac, where Inter's own has 52.
    assert(fabsf(ink(t, bullet, 0u) - 23.0f) < 1.5f && fabsf(width(t, bullet, 13.0f, 0u) - 6.1f) < 0.1f);
}

int main(void) {
    UiText *t = ui_text_create(2.0f);
    assert(t);
    test_emoji(t);
    test_bullet(t);
    ui_text_destroy(t);
    puts("text: ok");
}

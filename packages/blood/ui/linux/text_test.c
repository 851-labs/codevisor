// The letters that are fitted to those of the Mac, emoji and the bullet, and lines where letters run in both directions.
// test.sh runs it with the fonts of the system, and with `emoji` for a font of colored shapes, which has one emoji.
#undef NDEBUG
#include "text.h"
#include "directions.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

static const char joy[] = "\xF0\x9F\x98\x80", bullet[] = "\xE2\x80\xA2";

static float width(UiText *t, const char *text, float pt, uint32_t face) {
    return ui_text_measure(t, (const uint8_t *)text, strlen(text), pt, face, NULL, 0u);
}

// A yellow face upright: nothing in its corner, its color between the eyes and the mouth, and its teeth below the middle.
static void test_colors(UiText *t) {
    uint32_t at[4], white[2] = { 0u, 0u };
    assert(ui_text_emoji(t, (const uint8_t *)joy, sizeof joy - 1u, 64.0f, at) && at[2] > 55u && at[3] > 55u);
    const UiAtlas *atlas = ui_text_atlas(t, true);
    const uint8_t *first = atlas->pixels + ((size_t)at[1] * atlas->side + at[0]) * 4u;
    const uint8_t *middle = first + ((size_t)(at[3] / 2u) * atlas->side + at[2] / 2u) * 4u;
    assert(first[3] == 0u && middle[0] > 200u && middle[1] > 150u && middle[2] < 120u && middle[3] == 255u);
    for (uint32_t y = 0u; y < at[3]; y++) {
        for (uint32_t x = 0u; x < at[2]; x++) {
            const uint8_t *px = first + ((size_t)y * atlas->side + x) * 4u;
            white[y >= at[3] / 2u] += px[0] > 235u && px[1] > 235u && px[2] > 235u;
        }
    }
    assert(white[1] > 50u && white[1] > 4u * white[0]);
}

static void test_emoji(UiText *t) {
    const float small = width(t, joy, 13.0f, 0u), column = width(t, "a", 13.0f, UI_FACE_MONO);
    // Nothing here draws it in color, as on a computer without that font.
    uint32_t at[4];
    if (!ui_text_emoji(t, (const uint8_t *)joy, sizeof joy - 1u, 26.0f, at)) { puts("text: no emoji font, skipped"); return; }
    test_colors(t);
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

// Three letters of Hebrew and two of Arabic.
#define HEBREW "\u05D0\u05D1\u05D2"
#define ARABIC "\u0644\u0645"

// The level of each letter of `text`, a digit for each.
static const char *levels(const char *text) {
    static char said[64];
    uint8_t at[256];
    const uint32_t len = (uint32_t)strlen(text);
    uint32_t n = 0u;
    ui_levels((const uint8_t *)text, len, at);
    for (uint32_t i = 0u; i < len; i++) if (((uint8_t)text[i] & 0xC0u) != 0x80u) said[n++] = (char)('0' + at[i]);
    said[n] = 0;
    return said;
}
static bool backwards(const char *text) { return ui_runs_backwards((const uint8_t *)text, (uint32_t)strlen(text)); }

static void test_levels(void) {
    assert(!backwards("caf\u00E9 \u4F60 \U0001F600 \u2026") && backwards("a " HEBREW) && backwards(ARABIC));
    assert(strcmp(levels("ab " HEBREW " c"), "00011100") == 0);
    assert(strcmp(levels(HEBREW " ab " HEBREW), "1111221111") == 0);
    // What ends a sentence is at its end, on the left.
    assert(strcmp(levels(HEBREW "!"), "1111") == 0 && strcmp(levels("ab " HEBREW "!"), "0001110") == 0);
    // Numbers run to the right, with what belongs to them.
    assert(strcmp(levels(HEBREW " 1.5"), "1111222") == 0 && strcmp(levels(HEBREW " 20%"), "1111222") == 0);
    assert(strcmp(levels("ab " HEBREW " 12"), "000111122") == 0 && strcmp(levels("ab 12 " HEBREW), "000000111") == 0);
    // After Arabic a minus stands apart from its number, and two numbers from each other.
    assert(strcmp(levels(ARABIC " 1-2"), "111212") == 0 && strcmp(levels(HEBREW " 1-2"), "1111222") == 0);
    // Brackets stay around what is in them: they run as the line, or with the words on both sides of the first one.
    assert(strcmp(levels(HEBREW " (ab) 5"), "1111122112") == 0 && strcmp(levels(HEBREW " a (b) " HEBREW), "111122222" "1111") == 0);
    assert(strcmp(levels("a (" HEBREW ") b"), "000111000") == 0 && strcmp(levels(HEBREW " [(ab)] 1"), "111111221112") == 0);
    assert(strcmp(levels(HEBREW " ) a ("), "11111121" "1") == 0);
    // A point below a letter belongs to it.
    assert(strcmp(levels("\u05D0\u05B8 a"), "1112") == 0);
}

// The carets of a text before the letters that start at `stops`, in points.
static void carets(UiText *t, const char *text, const uint64_t *stops, uint64_t count, float *out) {
    assert(ui_text_carets(t, (const uint8_t *)text, strlen(text), 13.0f, 0u, stops, count, out) == count);
}
static bool near(float a, float b) { return fabsf(a - b) < 0.05f; }

static void test_directions(UiText *t) {
    const float hebrew = width(t, HEBREW, 13.0f, 0u), space = width(t, " ", 13.0f, 0u), latin = width(t, "ab", 13.0f, 0u);
    const float first = width(t, "\u05D0", 13.0f, 0u);
    assert(hebrew > first && first > 0.0f);
    // A bold word takes the bold letters of the other font too. DejaVu has them wider.
    assert(width(t, HEBREW, 13.0f, 3u) > hebrew);
    float x[6];
    // Alone it starts on the right.
    carets(t, HEBREW, (const uint64_t[]){ 0u, 2u, 6u }, 3u, x);
    assert(near(x[0], hebrew) && near(x[1], hebrew - first) && near(x[2], 0.0f));
    // Two words keep their order from the right, though the space between them is of another font.
    const char two[] = HEBREW " \u05D0";
    carets(t, two, (const uint64_t[]){ 0u, 6u, 7u, 9u }, 4u, x);
    assert(near(x[0], hebrew + space + first) && near(x[1], first + space) && near(x[2], first) && near(x[3], 0.0f));
    // In a line from the left to the right the Hebrew turns around in its place.
    const char mixed[] = "ab " HEBREW " ab";
    const float all = latin * 2.0f + space * 2.0f + hebrew;
    carets(t, mixed, (const uint64_t[]){ 0u, 3u, 5u, 9u, 10u, 12u }, 6u, x);
    assert(near(x[0], 0.0f) && near(x[1], latin + space) && near(x[2], latin + space + hebrew - first));
    assert(near(x[3], latin + space + hebrew) && near(x[4], latin + 2.0f * space + hebrew) && near(x[5], all));
}

// Where the glyphs of `text` start, in the order they are drawn in, and how many there are.
static uint32_t places(UiText *t, const char *text, float wide, float high, uint8_t align, float *x) {
    const TextRun run = { .rect = { 10.0f, 10.0f, wide, high }, .clip = { 0.0f, 0.0f, 500.0f, 500.0f }, .byte_len = (uint32_t)strlen(text),
        .size_milli = 13 * 64, .align = align, .rgba = { 0, 0, 0, 255 } };
    GlyphInst glyphs[64];
    ClipRect clips[4];
    uint32_t clip_count = 0;
    const uint32_t n = ui_text_shape(t, &run, 1u, (const uint8_t *)text, strlen(text), false, 0u, glyphs, 0u, 64u, clips, &clip_count, 4u, 0u);
    for (uint32_t i = 0u; i < n; i++) x[i] = (float)glyphs[i].pos[0] / 2.0f - 10.0f;
    return n;
}

static void test_lines(UiText *t) {
    float x[64];
    const float hebrew = width(t, HEBREW, 13.0f, 0u), sign = width(t, "\u2026", 13.0f, 0u);
    // A line that is too long ends where somebody stops reading it: on the left.
    const char *const longer = HEBREW HEBREW HEBREW HEBREW;
    uint32_t n = places(t, longer, 2.0f * hebrew + sign + 1.0f, 16.0f, 0u, x);
    assert(n > 5u && x[0] < sign && x[1] > sign - 1.0f);
    // A paragraph starts at the right edge of its box, a centered one stands in the middle, and a Latin one at the left.
    n = places(t, HEBREW "\n" HEBREW, 100.0f, 60.0f, 0u, x);
    assert(n == 6u && fabsf(x[0] - (100.0f - hebrew)) < 2.0f && fabsf(x[3] - x[0]) < 0.01f);
    assert(places(t, "ab", 100.0f, 60.0f, 0u, x) == 2u && x[0] < 2.0f);
    assert(places(t, "ab", 100.0f, 60.0f, 1u, x) == 2u && fabsf(x[0] - (100.0f - width(t, "ab", 13.0f, 0u)) * 0.5f) < 2.0f);
}

int main(int count, char **words) {
    UiText *t = ui_text_create(2.0f);
    assert(t);
    if (count > 1 && strcmp(words[1], "emoji") == 0) {
        test_colors(t);
        ui_text_destroy(t);
        puts("text: ok with colored shapes");
        return 0;
    }
    test_emoji(t);
    test_bullet(t);
    test_levels();
    test_directions(t);
    test_lines(t);
    ui_text_destroy(t);
    puts("text: ok");
}

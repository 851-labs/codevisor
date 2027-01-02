// Draws small frames without a window and looks at their pixels. `renderer_tests.blood` builds and runs it.
//
//     renderer_test            all checks on the GPU that UI_GPU asks for
//     renderer_test FILE.ppm   a frame with everything in it, to look at
#define _CRT_SECURE_NO_WARNINGS // Microsoft's names for getenv and fopen exist nowhere else.
#include "../ui_renderer.h"
#include "../ui_clips.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define W 320u
#define H 240u
#define SCALE 2.0f
#define PX_W (W * 2u)
#define PX_H (H * 2u)
#define LIQUID 6u
#define FROST 16u
#define OVERLAY 4u
#define CHANGES 150u // 2000 found nothing more, and take five minutes without a GPU.
#define WATCHED(slot) ((float)((slot) << 5u))

typedef struct { uint8_t r, g, b, a; } Rgba;

static uint8_t pixels[PX_W * PX_H * 4u], other[PX_W * PX_H * 4u];
static int failures;

#define CHECK(ok, ...)                                    \
    do {                                                  \
        if (!(ok)) {                                      \
            failures++;                                   \
            printf("renderer_test.c:%d: ", __LINE__);     \
            printf(__VA_ARGS__);                          \
            printf("\n");                                 \
        }                                                 \
    } while (0)

static Rgba at(float x, float y) {
    const uint8_t *p = pixels + ((uint32_t)(y * SCALE) * PX_W + (uint32_t)(x * SCALE)) * 4u;
    return (Rgba){ p[2], p[1], p[0], p[3] };
}

static bool near(Rgba c, int r, int g, int b, int by) {
    return abs(c.r - r) <= by && abs(c.g - g) <= by && abs(c.b - b) <= by;
}

#define EXPECT(x, y, red, green, blue, by)                                                                              \
    do {                                                                                                                \
        Rgba c_ = at(x, y);                                                                                             \
        CHECK(near(c_, red, green, blue, by), "at %g,%g is %d %d %d, not %d %d %d", (double)(x), (double)(y), c_.r, c_.g, \
            c_.b, red, green, blue);                                                                                    \
    } while (0)

static blood_f16x4 half(float a, float b, float c, float d) {
    return (blood_f16x4){ (_Float16)a, (_Float16)b, (_Float16)c, (_Float16)d };
}

static QuadInst quad(float x, float y, float w, float h, float r, float g, float b, uint32_t band) {
    QuadInst q = { .rect = { x, y, w, h }, .fill = half(r, g, b, 1), .flags = band << UI_FLAG_DRAW_BAND_SHIFT };
    q.radii = q.border = q.second_ink = q.shadow = half(0, 0, 0, 0);
    return q;
}

static QuadInst glass(float x, float y, float w, float h, uint32_t band) {
    QuadInst q = quad(x, y, w, h, 0, 0, 0, band);
    q.kind = LIQUID;
    q.radii = half(20, 20, 20, 20);
    q.border = half(1, 0, 0.5f, 1);
    q.fill = half(0, 0, 0, 0);
    return q;
}

static QuadInst material(float x, float y, float w, float h, uint32_t band) {
    QuadInst q = quad(x, y, w, h, 0, 0, 0, band);
    q.flags |= FROST;
    q.fill = half(0, 0, 0, 0.0f);
    q.border = half(0, 0, 0, 1);
    return q;
}

static UiRenderer *open(void) {
    const UiSurface none = { .kind = UI_HEADLESS };
    return ui_renderer_create(&none, (UiExtent){ PX_W, PX_H, SCALE, 0 });
}

static void draw(UiRenderer *r, UiFrame *frame, const UiGlyphSource *glyphs) {
    if (!frame->clear_rgba) frame->clear_rgba = 0xFFFFFFFFu;
    CHECK(ui_renderer_draw(r, frame, glyphs) > 0, "a frame was not drawn");
    CHECK(ui_renderer_read(r, pixels, sizeof(pixels)), "the frame can't be read");
}

static void draw_quads(UiRenderer *r, const QuadInst *quads, uint32_t n) {
    UiFrame frame = { .quads = quads, .quad_count = n };
    draw(r, &frame, NULL);
}

static void test_quads(UiRenderer *r) {
    QuadInst quads[] = {
        quad(100, 20, 40, 40, 0, 0, 1, 2), // drawn over the next one, which has a lower band
        quad(20, 20, 100, 40, 1, 0, 0, 1),
        quad(20, 80, 60, 60, 0, 0.2158605f, 0, 0), // half as bright, encoded
        quad(200, 20, 40, 40, 0, 0, 0, 0),
    };
    quads[2].radii = half(30, 30, 30, 30);
    quads[3].flags |= OVERLAY;
    quads[3].fill = half(0, 0, 0, 0.5f);
    draw_quads(r, quads, 4);
    EXPECT(10, 10, 255, 255, 255, 0);
    EXPECT(20.2f, 20.2f, 255, 0, 0, 0);
    EXPECT(19.8f, 30, 255, 255, 255, 0);
    EXPECT(110, 40, 0, 0, 255, 0);
    EXPECT(50, 110, 0, 128, 0, 1);
    EXPECT(21, 81, 255, 255, 255, 0);
    EXPECT(220, 40, 127, 127, 127, 1);
}

static void test_clips(UiRenderer *r) {
    QuadInst q = quad(20, 20, 100, 100, 1, 0, 0, 0);
    q.flags |= UI_FLAG_CLIP_INDEX;
    ClipRect clip = { 0 };
    const float rect[4] = { 40, 40, 40, 40 }, radii[4] = { 20, 20, 20, 20 };
    memcpy(&clip, rect, sizeof(rect));
    memcpy((uint8_t *)&clip + sizeof(rect), radii, sizeof(radii));
    UiFrame frame = { .quads = &q, .quad_count = 1, .clips = &clip, .clip_count = 1 };
    draw(r, &frame, NULL);
    EXPECT(60, 60, 255, 0, 0, 0);
    EXPECT(42, 42, 255, 255, 255, 0);
    EXPECT(30, 30, 255, 255, 255, 0);
    // A corner that only begins to open changes nothing but itself.
    clip.radii = (blood_f32x4){ 0.1f, 0, 0, 0 };
    draw(r, &frame, NULL);
    EXPECT(60, 60, 255, 0, 0, 0);
}

static float some(float from, float to) {
    static uint32_t seed = 7;
    seed = seed * 1664525u + 1013904223u;
    return from + (to - from) * (float)(seed >> 8) / 16777216.0f;
}

static bool now_and_then(void) { return some(0, 1) < 0.4f; }

// Anything that one color can fill, often larger than the window.
static QuadInst some_area(uint32_t clip_n) {
    QuadInst q = quad(some(-60, 200), some(-60, 140), some(20, 400), some(20, 300), some(0, 1), some(0, 1), some(0, 1), 0);
    if (now_and_then()) for (uint32_t k = 0; k < 2u; k++) q.rect[k] = (float)(int)q.rect[k];
    if (now_and_then()) q.fill *= (_Float16)some(0, 1);
    if (now_and_then()) q.radii = half(some(0, 60), some(0, 60), 0, some(0, 200));
    if (now_and_then()) q.flags |= 1u;
    if (now_and_then()) {
        q.border = half(some(0, 6), 0, 0, 0);
        q.second_ink = half(0, some(0, 0.5f), 0, 0.5f);
    }
    if (now_and_then()) q.flags |= UI_FLAG_CLIP_INDEX | (uint32_t)some(0, (float)clip_n) << 16;
    else if (now_and_then()) for (uint32_t k = 0; k < 4u; k++) q.clip[k] = some(5, 250);
    return q;
}

// Large areas take a shorter way (plain.inc). No kind has the number 1, and the shaders draw that as a rect, in full.
static void test_plain_areas(UiRenderer *r) {
    ClipRect clips[8] = { 0 };
    for (uint32_t i = 0; i < 7u; i++) {
        for (uint32_t k = 0; k < 4u; k++) {
            clips[i].rect[k] = some(k < 2u ? -20 : 60, k < 2u ? 60 : 320);
            if (i > 1u) clips[i].radii[k] = some(0, 40);
            if (i > 3u && now_and_then()) clips[i].bend[k] = (float)(int)(64.0f * some(0, 50)) + some(0, 0.99f);
        }
        if (i > 4u) for (uint32_t k = 0; k < 4u; k++) clips[i].fade[k] = some(0, 40) + (k == 2u ? 200.0f : 0.0f);
    }
    for (uint32_t round = 0; round < 60u; round++) {
        QuadInst quads[6];
        const uint32_t n = round < 30u ? 1u : 6u;
        for (uint32_t i = 0; i < n; i++) quads[i] = some_area(8);
        UiFrame frame = { .quads = quads, .quad_count = n, .clips = clips, .clip_count = 8 };
        draw(r, &frame, NULL);
        memcpy(other, pixels, sizeof(pixels));
        for (uint32_t i = 0; i < n; i++) quads[i].kind = 1u;
        draw(r, &frame, NULL);
        uint32_t differ = 0, first = 0;
        for (uint32_t i = 0; i < PX_W * PX_H * 4u; i++) if (abs(pixels[i] - other[i]) > 0 && !differ++) first = i / 4u;
        CHECK(!differ, "round %u of plain areas: %u differ, first at pixel %u,%u", round, differ, first % PX_W, first / PX_W);
    }
    QuadInst raised = quad(60, 60, 200, 100, 1, 1, 1, 0);
    raised.shadow = half(12, 4, 0, 0.5f);
    draw_quads(r, &raised, 1);
    EXPECT(160, 110, 255, 255, 255, 0);
    CHECK(at(160, 163).r < 220, "the shadow under a large area is missing");
}

static void test_shapes(UiRenderer *r) {
    TriInst t = { .a = { 20, 20 }, .b = { 80, 20 }, .c = { 20, 80 }, .meta = { UI_NO_CLIP, 0, 0, 0 } };
    t.ink_a = t.ink_b = t.ink_c = half(1, 0, 0, 1);
    StrokeInst s = { .ctrl = { 120, 50, 160, 50 }, .end_w = { 200, 50, 6, 80 }, .meta = { UI_NO_CLIP, 255, 1, 1 } };
    s.arc = half(0, 1, 0, 0);
    s.ink = half(0, 0, 1, 1);
    UiFrame frame = { .tris = &t, .tri_count = 1, .strokes = &s, .stroke_count = 1 };
    draw(r, &frame, NULL);
    EXPECT(35, 35, 255, 0, 0, 1);
    EXPECT(75, 75, 255, 255, 255, 0);
    EXPECT(160, 50, 0, 0, 255, 1);
    EXPECT(160, 60, 255, 255, 255, 0);
}

static void test_images(UiRenderer *r) {
    uint8_t px[4 * 4 * 4];
    for (uint32_t i = 0; i < 16u; i++) memcpy(px + i * 4u, i % 4u < 2u ? (uint8_t[]){ 200, 40, 10, 255 } : (uint8_t[]){ 10, 40, 200, 255 }, 4);
    const UiTextureKey key = { UI_IMAGE, 7 }, video = { UI_EXTERNAL, 7 };
    CHECK(ui_renderer_upload(r, key, px, 4, 4, 16, PixelOrder_Rgba8), "an image was not taken");
    CHECK(ui_renderer_upload(r, video, px, 4, 4, 16, PixelOrder_Bgra8), "an outside image was not taken");
    CHECK(!ui_renderer_upload(r, key, px, 4, 4, 8, PixelOrder_Rgba8), "rows that overlap were taken");
    ImageInst images[2] = {
        { .rect = { 20, 20, 80, 80 }, .uv = { 0, 0, 1, 1 }, .image = 7 },
        { .rect = { 120, 20, 80, 80 }, .uv = { 0, 0, 1, 1 }, .image = 7u | UI_IMAGE_EXTERNAL },
    };
    images[0].tint = images[1].tint = half(1, 1, 1, 1);
    UiFrame frame = { .images = images, .image_count = 2 };
    draw(r, &frame, NULL);
    EXPECT(30, 60, 200, 40, 10, 1);
    EXPECT(90, 60, 10, 40, 200, 1);
    EXPECT(130, 60, 10, 40, 200, 1);
    ui_renderer_release(r, key);
    draw(r, &frame, NULL);
    EXPECT(30, 60, 255, 255, 255, 0);
    EXPECT(130, 60, 10, 40, 200, 1);
    ui_renderer_release(r, video);
    // More than the table starts with, and gone again in another order.
    for (uint32_t i = 0; i < 200u; i++) CHECK(ui_renderer_upload(r, (UiTextureKey){ UI_IMAGE, i }, px, 4, 4, 16, PixelOrder_Rgba8), "image %u", i);
    for (uint32_t i = 0; i < 200u; i++) if (i != 150u) ui_renderer_release(r, (UiTextureKey){ UI_IMAGE, i * 7u % 200u == 150u ? 150u : i * 7u % 200u });
    ui_renderer_upload(r, key, px, 4, 4, 16, PixelOrder_Rgba8);
    draw(r, &frame, NULL);
    EXPECT(30, 60, 200, 40, 10, 1);
    // Between four corners, each with x above y in steps of 1/32512: a quarter to the right, so the left is at the top.
    const uint32_t turned[4] = { 32512u << 16, 32512u << 16 | 32512u, 32512u, 0u };
    memcpy(&images[0].uv, turned, sizeof turned);
    images[0].tint = half(0, 0, 0, 1);
    images[0].flags = 64u;
    draw(r, &frame, NULL);
    EXPECT(60, 30, 200, 40, 10, 1);
    EXPECT(60, 90, 10, 40, 200, 1);
    // The right side at half its height and twice as far away: the middle of the image is at two thirds of the way, and
    // both colors mix from 64 to 82.
    const uint32_t tilted[4] = { 0u, 32512u << 16 | 8128u, 32512u << 16 | 24384u, 32512u };
    memcpy(&images[0].uv, tilted, sizeof tilted);
    draw(r, &frame, NULL);
    EXPECT(61, 60, 200, 40, 10, 1);
    EXPECT(84, 60, 10, 40, 200, 1);
    EXPECT(96, 25, 255, 255, 255, 0);
    // Over the whole rect with round corners: the tint starts with how much of each side they take.
    const uint32_t whole[4] = { 0u, 32512u << 16, 32512u << 16 | 32512u, 32512u };
    memcpy(&images[0].uv, whole, sizeof whole);
    images[0].tint = half(0.5f, 0.25f, 0, 1);
    draw(r, &frame, NULL);
    EXPECT(22, 60, 200, 40, 10, 1);
    EXPECT(22, 22, 255, 255, 255, 0);
    // Only what is left of a quarter of it, and then what is under its middle (`keep_code` in gpu/abi.blood).
    images[0].tint = half(0, 0, 1.25f, 1);
    draw(r, &frame, NULL);
    EXPECT(30, 60, 200, 40, 10, 1);
    EXPECT(50, 60, 255, 255, 255, 0);
    images[0].tint = half(0, 0, -3.5f, 1);
    draw(r, &frame, NULL);
    EXPECT(30, 30, 255, 255, 255, 0);
    EXPECT(30, 90, 200, 40, 10, 1);
}

// A text engine whose letters are boxes: 'a' is one of 8 by 8 pixels, and 'c' has colors of its own.
typedef struct { uint32_t uploads, count; bool sent, colors_sent; } Letters;

static uint32_t shape_letters(void *context, const UiFrame *frame, uint32_t overlay, uint32_t band, GlyphInst *out, uint32_t start,
    uint32_t capacity, ClipRect *clips, uint32_t *clip_count, uint32_t clip_capacity) {
    (void)clips; (void)clip_count; (void)clip_capacity;
    Letters *l = context;
    for (uint32_t i = 0; i < frame->run_count; i++) {
        const TextRun *run = &frame->runs[i];
        if (((run->align & 0x80u) != 0u) != (overlay != 0u) || ui_run_band(run) != band) continue;
        for (uint32_t k = 0; k < l->count && start < capacity; k++) {
            GlyphInst g = { .pos = { (run->rect[0] + (float)(k % 20u) * 10.0f) * SCALE, (run->rect[1] + (float)(k / 20u % 10u) * 10.0f) * SCALE }, .clip_ix = 0xFFFFu };
            g.size = (blood_f16x2){ 8, 8 };
            g.uv_pos = (blood_f16x2){ 0.25f, 0.25f };
            g.uv_size = (blood_f16x2){ 0.5f, 0.5f };
            g.color = frame->text[run->byte_off] == 'c' ? half(0, 0, 0, -1) : half(0, 0, 0, 1);
            out[start++] = g;
        }
    }
    return start;
}

// Draws nothing, and counts the runs and icons that find no clip left.
static uint32_t shape_clips(void *context, const UiFrame *frame, uint32_t overlay, uint32_t band, GlyphInst *out, uint32_t start,
    uint32_t capacity, ClipRect *clips, uint32_t *clip_count, uint32_t clip_capacity) {
    (void)band; (void)out; (void)capacity;
    uint32_t *missed = context;
    for (uint32_t i = 0; !overlay && i < frame->run_count + frame->icon_count; i++) {
        if (*clip_count < clip_capacity) clips[(*clip_count)++] = (ClipRect){ .rect = { 0, 0, 1, 1 } };
        else ++*missed;
    }
    return start;
}

static const uint8_t *letter_atlas(void *context, uint32_t *w, uint32_t *h, uint32_t *from, uint32_t *to) {
    static uint8_t mask[16 * 16];
    Letters *l = context;
    for (uint32_t y = 4; y < 12u; y++) memset(mask + y * 16u + 4u, 255, 8);
    *w = *h = 16u;
    *from = 0u;
    *to = l->sent ? 0u : 16u;
    l->sent = true;
    l->uploads++;
    return mask;
}

static const uint8_t *color_letters(void *context, uint32_t *w, uint32_t *h, uint32_t *from, uint32_t *to) {
    static uint8_t colors[16 * 16 * 4];
    Letters *l = context;
    for (uint32_t i = 0; i < 256u; i++) memcpy(colors + i * 4u, (uint8_t[]){ 250, 180, 20, 255 }, 4);
    *w = *h = 16u;
    *from = 0u;
    *to = l->colors_sent ? 0u : 16u;
    l->colors_sent = true;
    return colors;
}

static void test_glyphs(UiRenderer *r) {
    TextRun runs[2] = {
        { .rect = { 20, 20, 200, 20 }, .byte_off = 0, .byte_len = 1, .size_milli = 13000, .rgba = { 0, 0, 0, 255 } },
        { .rect = { 20, 140, 200, 20 }, .byte_off = 1, .byte_len = 1, .size_milli = 13000, .rgba = { 0, 0, 0, 255 } },
    };
    Letters letters = { .count = 1 };
    const UiGlyphSource source = { .context = &letters, .shape = shape_letters, .atlas = letter_atlas, .color_atlas = color_letters };
    UiFrame frame = { .runs = runs, .run_count = 2, .text = (const uint8_t *)"ac", .text_len = 2 };
    draw(r, &frame, &source);
    EXPECT(21, 21, 0, 0, 0, 0);
    EXPECT(23.6f, 23.6f, 0, 0, 0, 0);
    EXPECT(24.6f, 21, 255, 255, 255, 0);
    EXPECT(22, 142, 250, 180, 20, 1);
    // More than there is room for at first.
    letters.count = 3000;
    draw(r, &frame, &source);
    EXPECT(21, 21, 0, 0, 0, 0);
    EXPECT(211, 111, 0, 0, 0, 0);
    EXPECT(22, 142, 250, 180, 20, 1);
    // Each run and each icon can have a clip of its own.
    static IconRun icons[3000];
    uint32_t missed = 0;
    frame.icons = icons;
    frame.icon_count = 3000;
    draw(r, &frame, &(UiGlyphSource){ .context = &missed, .shape = shape_clips });
    CHECK(!missed, "%u clips", missed);
}

// A window in which now and then something changes: what it has of each kind, in the order it is drawn.
typedef struct {
    QuadInst   quads[48];
    TriInst    tris[4];
    StrokeInst strokes[8];
    ImageInst  images[4];
    TextRun    runs[12];
    ClipRect   clips[4];
    uint32_t   quad_n;
} World;

static void some_rect(blood_f32x4 *rect, float least, float most) {
    *rect = (blood_f32x4){ some(-20, (float)W), some(-20, (float)H), some(least, most), some(least, most) };
}

static QuadInst some_plain(void) {
    QuadInst q = some_area(4);
    some_rect(&q.rect, 4, now_and_then() ? 200 : 40);
    q.flags |= (uint32_t)some(0, 6) << UI_FLAG_DRAW_BAND_SHIFT;
    if (!(q.flags & 1u) && now_and_then()) q.shadow = half(some(0, 20), some(-6, 12), 0, some(0, 1));
    return q;
}

// Each kind of glass, and the blurs behind bars and materials.
static QuadInst some_glass(void) {
    const uint32_t kind = (uint32_t)some(0, 6), band = 1u + (uint32_t)some(0, 5);
    const float size = some(16, 90);
    QuadInst q = kind < 4u ? glass(some(0, 250), some(0, 180), size * some(1, 3), size, band) : material(some(0, 250), some(0, 180), size * some(1, 3), size, band);
    if (kind >= 4u) {
        q.second_ink = half((float)(kind - 4u), 0, 0, 0);
        return q;
    }
    q.radii = half(8, 8, 8, 8);
    q.border = half(1, 0, some(0, 0.5f), 1);
    // Only pieces of the same kind flow together.
    q.shadow = half(now_and_then() ? 1.0f + (float)kind : 0, kind == 1u ? 8 : kind == 2u ? 2 : WATCHED(kind), 0, 0);
    q.second_ink = half(some(0, 1), some(0, 1), some(0, 1), now_and_then() ? 1 : 0);
    return q;
}

static void change_one(World *w) {
    const uint32_t which = (uint32_t)some(0, 16);
    if (which < 6u) {
        QuadInst *q = &w->quads[1u + (uint32_t)some(0, (float)(w->quad_n - 1u))];
        const bool shows = q->kind == LIQUID || (q->flags & FROST);
        if (now_and_then()) { q->rect[0] += some(-9, 9); q->rect[1] += some(-9, 9); }
        else if (now_and_then() || shows) q->fill = half(some(0, 1), some(0, 1), some(0, 1), shows ? 0 : 1);
        else *q = some_plain();
    } else if (which == 6u) {
        w->quads[1u + (uint32_t)some(0, (float)(w->quad_n - 1u))] = some_glass();
    } else if (which == 7u) {
        for (uint32_t i = 0, k = 1u + (uint32_t)some(0, (float)(w->quad_n - 1u)); i < 4u; i++) w->quads[k].rect[i] = (float)(i * 40u);
    } else if (which == 8u) {
        // In front of all the others or gone: the numbers of everything after it change, and nothing else may.
        if (w->quad_n == 48u) w->quad_n--;
        else {
            memmove(&w->quads[2], &w->quads[1], (w->quad_n - 1u) * sizeof(QuadInst));
            w->quads[1] = some_plain();
            w->quad_n++;
        }
    } else if (which == 9u) {
        ClipRect *c = &w->clips[(uint32_t)some(0, 4)];
        *c = (ClipRect){ .rect = { some(0, 100), some(0, 80), some(100, 300), some(80, 200) }, .radii = { some(0, 30), 0, some(0, 30), 0 } };
    } else if (which == 10u) {
        TriInst *t = &w->tris[(uint32_t)some(0, 4)];
        *t = (TriInst){ .a = { some(0, 300), some(0, 200) }, .b = { some(0, 300), some(0, 200) }, .c = { some(0, 300), some(0, 200) },
            .meta = { now_and_then() ? 1u : UI_NO_CLIP, 0, 0, 0 } };
        t->ink_a = t->ink_b = t->ink_c = half(some(0, 1), some(0, 1), 0, 1);
    } else if (which < 13u) {
        StrokeInst *t = &w->strokes[(uint32_t)some(0, 8)];
        const uint32_t kind = now_and_then() ? 2u : 1u;
        *t = (StrokeInst){ .ctrl = { some(0, 300), some(0, 200), some(0, 300), some(0, 200) }, .meta = { now_and_then() ? 2u : UI_NO_CLIP, 255, 1, kind } };
        // The middle and the radius of an arc, or the end of a line.
        if (kind == 2u) t->end_w = (blood_f32x4){ some(4, 60), 0, some(1, 6), 0 };
        else t->end_w = (blood_f32x4){ some(0, 300), some(0, 200), some(1, 6), 200 };
        t->arc = half(0, kind == 2u ? some(0, 6) : 1, 0, 0);
        t->ink = half(some(0, 1), 0, some(0, 1), some(0, 1));
    } else if (which == 13u) {
        ImageInst *m = &w->images[(uint32_t)some(0, 4)];
        some_rect(&m->rect, 10, 90);
    } else {
        TextRun *run = &w->runs[(uint32_t)some(0, 12)];
        *run = (TextRun){ .rect = { some(0, 200), some(0, 220), 200, 20 }, .byte_off = now_and_then(), .byte_len = 1, .size_milli = 13000, .rgba = { 0, 0, 0, 255 } };
        if (now_and_then()) run->align |= 0x80u;
    }
}

// Which pixel differs most between what is in `pixels` and in `other`, and by how much.
static int apart(uint32_t *at_x, uint32_t *at_y) {
    int most = 0;
    for (uint32_t i = 0; i < PX_W * PX_H * 4u; i++) {
        const int by = abs(pixels[i] - other[i]);
        if (by <= most) continue;
        most = by;
        *at_x = i / 4u % PX_W;
        *at_y = i / 4u / PX_W;
    }
    return most;
}

// A frame only draws what changed since the last one. It has to look as if it had drawn all of it.
static void test_changes(UiRenderer *r) {
    static World w;
    memset(&w, 0, sizeof(w));
    uint8_t px[4 * 4 * 4];
    for (uint32_t i = 0; i < 64u; i++) px[i] = i % 4u == 3u ? 255 : (uint8_t)(i * 4u);
    w.quads[w.quad_n++] = quad(0, 0, W, H, 0.9f, 0.9f, 0.9f, 0);
    while (w.quad_n < 24u) w.quads[w.quad_n++] = some_plain();
    while (w.quad_n < 32u) w.quads[w.quad_n++] = some_glass();
    for (uint32_t i = 0; i < 4u; i++) {
        w.clips[i] = (ClipRect){ .rect = { 0, 0, W, H } };
        w.images[i] = (ImageInst){ .rect = { 10, 10, 40, 40 }, .uv = { 0, 0, 1, 1 }, .image = 7, .tint = half(1, 1, 1, 1) };
    }
    Letters letters = { .count = 15 }, again = letters;
    const UiGlyphSource source = { .context = &letters, .shape = shape_letters, .atlas = letter_atlas, .color_atlas = color_letters };
    const UiGlyphSource fresh_source = { .context = &again, .shape = shape_letters, .atlas = letter_atlas, .color_atlas = color_letters };
    ui_renderer_upload(r, (UiTextureKey){ UI_IMAGE, 7 }, px, 4, 4, 16, PixelOrder_Rgba8);
    uint64_t some_draws = 0, all_draws = 0;
    for (uint32_t i = 0; i < CHANGES; i++) {
        for (uint32_t k = (uint32_t)some(0, 4); k--;) change_one(&w);
        // A menu comes and goes.
        QuadInst shown[52];
        memcpy(shown, w.quads, sizeof(w.quads));
        uint32_t n = w.quad_n;
        if (i / 7u % 3u == 1u) {
            shown[n] = glass(60, 40, 180, 120, 1);
            shown[n++].flags |= OVERLAY;
            shown[n] = quad(80, 60 + (float)(i % 7u) * 10.0f, 140, 12, 0.2f, 0.4f, 1, 2);
            shown[n++].flags |= OVERLAY;
        }
        UiFrame frame = {
            .quads = shown, .quad_count = n, .tris = w.tris, .tri_count = 4, .strokes = w.strokes, .stroke_count = 8, .images = w.images, .image_count = 4,
            .runs = w.runs, .run_count = 12, .text = (const uint8_t *)"ac", .text_len = 2, .clips = w.clips, .clip_count = 4, .clear_rgba = 0xFFFFFFFFu,
        };
        draw(r, &frame, &source);
        memcpy(other, pixels, sizeof(pixels));
        UiRenderer *fresh = open();
        CHECK(fresh, "no window to compare with");
        if (!fresh) return;
        ui_renderer_upload(fresh, (UiTextureKey){ UI_IMAGE, 7 }, px, 4, 4, 16, PixelOrder_Rgba8);
        again.sent = again.colors_sent = false;
        draw(fresh, &frame, &fresh_source);
        UiFrameCost cost;
        ui_renderer_cost(r, &cost);
        some_draws += cost.draws;
        ui_renderer_cost(fresh, &cost);
        all_draws += cost.draws;
        ui_renderer_destroy(fresh);
        uint32_t x = 0, y = 0;
        // Glass takes on a little of what lies far around it, and doesn't ask for a new blur for that alone.
        const int by = apart(&x, &y);
        CHECK(by <= 2, "frame %u: pixel %u,%u differs by %d", i, x, y, by);
        if (now_and_then()) { ui_renderer_wait(r); ui_renderer_prepare_overlay(r); }
    }
    CHECK(some_draws * 10u < all_draws * 9u, "%llu draws, and %llu for all of it", (unsigned long long)some_draws, (unsigned long long)all_draws);
}

static uint32_t stripes(QuadInst *quads, float bright) {
    uint32_t n = 0;
    quads[n++] = quad(0, 0, W, H, 0, 0, 0, 0);
    for (float x = 0; x < W; x += 8.0f) quads[n++] = quad(x, 0, 4, H, bright, bright, bright, 0);
    return n;
}

static int spread(float y, float x0, float x1) {
    int lo = 255, hi = 0;
    for (float x = x0; x < x1; x += 0.5f) {
        int v = at(x, y).g;
        lo = v < lo ? v : lo;
        hi = v > hi ? v : hi;
    }
    return hi - lo;
}

static void test_glass(UiRenderer *r) {
    QuadInst quads[64];
    uint32_t n = stripes(quads, 1);
    quads[n] = glass(40, 40, 160, 60, 1);
    quads[n + 1] = material(40, 140, 160, 60, 1);
    draw_quads(r, quads, n + 2u);
    CHECK(spread(20, 100, 140) == 255, "the stripes are gone");
    CHECK(spread(70, 100, 140) < 40, "glass shows sharp stripes: %d", spread(70, 100, 140));
    CHECK(spread(170, 100, 140) < 4, "a material shows stripes: %d", spread(170, 100, 140));
    memcpy(other, pixels, sizeof(pixels));
    // Nothing changed, so the blurs are kept, and nothing may look different.
    draw_quads(r, quads, n + 2u);
    CHECK(memcmp(other, pixels, sizeof(pixels)) == 0, "the same frame came out different");
    // An expired ripple takes the general path but adds zero slope. Compare
    // every pixel with the single-piece pipeline, including the shadow.
    quads[n].shadow = half(0, 16, 0, 0);
    quads[n].second_ink = half(0, 0, 1000, 0);
    draw_quads(r, quads, n + 2u);
    CHECK(memcmp(other, pixels, sizeof(pixels)) == 0, "single glass differs from the general shader");
    // Glass takes on what goes on under it.
    n = stripes(quads, 0);
    quads[n] = glass(40, 40, 160, 60, 1);
    quads[n + 1] = material(40, 140, 160, 60, 1);
    draw_quads(r, quads, n + 2u);
    CHECK(at(120, 170).g < 8, "a material kept an old blur: %d", at(120, 170).g);
}

// A panel over other apps lies on its own color, with a clear window around it. That isn't black.
static void test_glass_in_a_clear_window(UiRenderer *r) {
    QuadInst quads[2] = { quad(0, 0, W, H, 1, 1, 1, 0), glass(40, 40, 160, 60, 1) };
    draw_quads(r, quads, 2u);
    const Rgba middle = at(120, 70), rim = at(44, 70);
    quads[0] = quad(40, 40, 160, 60, 1, 1, 1, 0);
    UiFrame clear = { .quads = quads, .quad_count = 2, .clear_rgba = 0x01010100u };
    draw(r, &clear, NULL);
    EXPECT(120, 70, middle.r, middle.g, middle.b, 4);
    EXPECT(44, 70, rim.r, rim.g, rim.b, 6);
    CHECK(at(39.5f, 70).a < 110, "the line around the glass hides what is behind the window: %d", at(39.5f, 70).a);
}

// Two parts of a panel, each on its own color with a soft shadow. Shadows aren't black things for the glass to show, or
// its straight edges get dark and its corners stay bright. So it looks as on a page of that color.
static uint32_t panel_parts(QuadInst *out, float ink) {
    uint32_t n = 0;
    for (uint32_t i = 0; i < 2u; i++) {
        const float y = 50.0f + 60.0f * (float)i;
        out[n] = quad(20, y, 280, 52, ink, ink, ink, 0);
        out[n].radii = half(i ? 26 : 16, i ? 26 : 16, i ? 26 : 16, i ? 26 : 16);
        out[n].fill[3] = (_Float16)0.96f;
        out[n++].shadow = half(12, 5, 0, 0.22f);
        out[n] = glass(20, y, 280, 52, 1);
        out[n].border = half(0.85f, 0, 0, 1);
        out[n].second_ink = half(0, 0, 0, ink < 0.5f ? 1 : 0);
        out[n].radii = out[n - 1u].radii;
        n++;
    }
    return n;
}
static void test_even_glass_in_a_clear_window(UiRenderer *r) {
    static const float inks[2] = { 0.95f, 0.014f };
    for (uint32_t k = 0; k < 2u; k++) {
        QuadInst quads[5] = { quad(0, 0, W, H, inks[k], inks[k], inks[k], 0) };
        draw_quads(r, quads, 1u + panel_parts(quads + 1, inks[k]));
        memcpy(other, pixels, sizeof(pixels));
        UiFrame clear = { .quads = quads, .quad_count = panel_parts(quads, inks[k]), .clear_rgba = 0x01010100u };
        draw(r, &clear, NULL);
        for (uint32_t part = 0; part < 2u; part++) {
            int off = 0, darkest = 255, brightest = 0;
            for (float y = 54.0f; y < 99.0f; y += 1.0f) {
                for (float x = 30.0f; x < 290.0f; x += 1.0f) {
                    const float py = y + 60.0f * (float)part;
                    const float in = part ? 26.0f : 16.0f, dx = fmaxf(fmaxf(20.0f + in - x, x - 300.0f + in), 0.0f);
                    const float dy = fmaxf(fmaxf(50.0f + in - y, y - 102.0f + in), 0.0f);
                    if (dx * dx + dy * dy > (in - 3.0f) * (in - 3.0f)) continue;
                    const int c = at(x, py).g, page = other[((uint32_t)(py * SCALE) * PX_W + (uint32_t)(x * SCALE)) * 4u + 1u];
                    if (abs(c - page) > off) off = abs(c - page);
                    if (c < darkest) darkest = c;
                    if (c > brightest) brightest = c;
                }
            }
            CHECK(off <= 3, "%s glass %u in a clear window is off by %d, from %d to %d", k ? "dark" : "light", part, off, darkest, brightest);
        }
    }
}

// Glass over glass in one band has to see the piece under it.
static void test_glass_over_glass(UiRenderer *r) {
    QuadInst quads[4] = { quad(0, 0, W, H, 0.2f, 0.4f, 0.6f, 0), glass(40, 40, 160, 100, 1), glass(80, 60, 60, 40, 1) };
    quads[1].fill = half(1, 0, 0, 1);
    quads[2].border = half(0, 0, 0, 0.02f);
    draw_quads(r, quads, 2);
    const Rgba under = at(110, 80);
    draw_quads(r, quads, 3);
    EXPECT(110, 80, under.r, under.g, under.b, 12);
}

static void wait_for(UiRenderer *r) {
    for (uint32_t i = 0; i < 100000000u && ui_renderer_pending(r, 0); i++) {}
    CHECK(!ui_renderer_pending(r, 0), "the GPU never finished");
}

// The first menu can arrive before or after the window goes idle. Both
// paths must paint the same pixels, including a field on top of the menu.
static void test_overlay(UiRenderer *r) {
    QuadInst q[] = {
        quad(0, 0, W, H, 0.1f, 0.4f, 0.5f, 0),
        quad(100, 0, 100, H, 1, 0, 0, 1),
        glass(6, 4, 48, 24, 0),
        glass(34, 50, 252, 162, 1),
        glass(55, 65, 210, 28, 2),
    };
    for (size_t i = 2; i < 5; ++i) q[i].flags |= OVERLAY;
    UiRenderer *fresh = open();
    CHECK(fresh, "could not open the menu comparison window");
    if (!fresh) return;
    draw_quads(r, q, 3);
    ui_renderer_wait(r);
    ui_renderer_prepare_overlay(r);
    draw_quads(r, q, 5);
    memcpy(other, pixels, sizeof(pixels));
    UiFrameCost warm, cold;
    ui_renderer_cost(r, &warm);
    draw_quads(fresh, q, 5);
    ui_renderer_cost(fresh, &cold);
    UiGpuInfo info;
    ui_renderer_info(r, &info);
    if (info.kind == UI_GPU_SOFTWARE) CHECK(warm.draws < cold.draws, "the overlay redrew the page");
    CHECK(memcmp(other, pixels, sizeof(pixels)) == 0, "an idle window changed the glass over the page");
    q[1].fill = half(0, 1, 0, 1);
    draw_quads(r, q, 5);
    CHECK(memcmp(other, pixels, sizeof(pixels)) != 0, "a changed page was lost under the menu");
    memcpy(other, pixels, sizeof(pixels));
    draw_quads(fresh, q, 5);
    CHECK(memcmp(other, pixels, sizeof(pixels)) == 0, "old pixels survived under the menu");
    ui_renderer_destroy(fresh);
}

static void test_watched(UiRenderer *r) {
    QuadInst quads[3] = { quad(0, 0, W, H, 0, 0, 0, 0), glass(40, 40, 160, 60, 1), glass(40, 140, 160, 60, 1) };
    quads[1].shadow = half(0, WATCHED(3), 0, 0);
    quads[2].shadow = half(0, WATCHED(5), 0, 0);
    QuadInst bright = quad(0, 120, W, 120, 1, 1, 1, 0);
    QuadInst all[4] = { quads[0], bright, quads[1], quads[2] };
    UiGlassTurn turns[8];
    draw_quads(r, all, 4);
    wait_for(r);
    uint32_t n = ui_renderer_glass(r, turns, 8);
    CHECK(n == 2u && turns[0].slot == 3u && turns[0].dark && turns[1].slot == 5u && !turns[1].dark, "%u pieces turned", n);
    CHECK(ui_renderer_glass(r, turns, 8) == 0u, "a turn was told twice");
    // The app knows now, so there is nothing to tell.
    all[2].shadow = half(2u << 8u, WATCHED(3), 0, 0);
    all[3].shadow = half(1u << 8u, WATCHED(5), 0, 0);
    draw_quads(r, all, 4);
    wait_for(r);
    CHECK(ui_renderer_glass(r, turns, 8) == 0u, "a turn was told that the app knew");
    // Many frames without a look at the answers.
    for (uint32_t i = 0; i < 12u; i++) {
        all[1].rect[1] = 100.0f + (float)i;
        UiFrame frame = { .quads = all, .quad_count = 4, .clear_rgba = 0xFFFFFFFFu };
        CHECK(ui_renderer_draw(r, &frame, NULL) > 0, "frame %u", i);
    }
    wait_for(r);
}

static void test_too_much_glass(UiRenderer *r) {
    static QuadInst quads[121];
    quads[0] = quad(0, 0, W, H, 0.2f, 0.4f, 0.6f, 0);
    for (uint32_t i = 0; i < 120u; i++) {
        quads[i + 1u] = glass((float)(i % 12u) * 26.0f, (float)(i / 12u) * 22.0f, 20, 18, 1u + i % 40u);
        quads[i + 1u].shadow = half(0, WATCHED(1u + i % 60u), 0, 0);
    }
    draw_quads(r, quads, 121);
    CHECK(at(10, 9).a == 255, "it has a hole");
}

static void test_window(UiRenderer *r) {
    UiFrame frame = { .clear_rgba = 0x80402080u };
    draw(r, &frame, NULL);
    Rgba c = at(100, 100);
    CHECK(c.a == 128 && near(c, 64, 32, 16, 1), "a see-through window is %d %d %d %d", c.r, c.g, c.b, c.a);
    CHECK(!ui_renderer_resize(r, (UiExtent){ 0, 10, 1, 0 }), "a window without a width was taken");
    CHECK(ui_renderer_resize(r, (UiExtent){ 100, 50, 1.5f, 0 }), "a new size was not taken");
    frame.clear_rgba = 0xFF0000FFu;
    CHECK(ui_renderer_draw(r, &frame, NULL) > 0, "the new size was not drawn");
    CHECK(!ui_renderer_read(r, pixels, 100u * 50u * 4u - 1u), "a buffer that is too small was written");
    CHECK(ui_renderer_read(r, pixels, 100u * 50u * 4u) && pixels[2] == 255 && pixels[100u * 50u * 4u - 2u] == 255, "the new size can't be read");
    CHECK(ui_renderer_resize(r, (UiExtent){ PX_W, PX_H, SCALE, 0 }), "the old size was not taken");
}

static void test_cost(UiRenderer *r) {
    const QuadInst q = quad(10, 10, 50, 50, 1, 0, 0, 0);
    UiFrame frame = { .quads = &q, .quad_count = 1, .clear_rgba = 0x000000FFu };
    UiFrameCost cost;
    uint64_t of = 0, gpu_ns = 0;
    draw(r, &frame, NULL);
    ui_renderer_cost(r, &cost);
    CHECK(cost.draws == 1 && cost.wait_ns == 0 && !cost.timed, "one draw without a window cost %u draws and %llu ns of waiting", cost.draws, (unsigned long long)cost.wait_ns);
    ui_renderer_time(r, true);
    // More than can wait at once, and nobody takes them.
    for (uint32_t i = 0; i < 20u; i++) draw(r, &frame, NULL);
    ui_renderer_wait(r);
    ui_renderer_cost(r, &cost);
    uint32_t n = 0;
    for (uint64_t last = 0; ui_renderer_timed(r, &of, &gpu_ns); last = of, n++) CHECK(of > last && of <= cost.frame && gpu_ns < 1000000000u, "frame %llu after %llu took %llu ns", (unsigned long long)of, (unsigned long long)last, (unsigned long long)gpu_ns);
    draw(r, &frame, NULL);
    ui_renderer_wait(r);
    ui_renderer_cost(r, &cost);
    const bool came = ui_renderer_timed(r, &of, &gpu_ns);
    CHECK(came == cost.timed && (!came || (n > 0 && of == cost.frame && gpu_ns > 0)), "the time of frame %llu is that of %llu, %llu ns", (unsigned long long)cost.frame, (unsigned long long)of, (unsigned long long)gpu_ns);
    ui_renderer_time(r, false);
    CHECK(!ui_renderer_timed(r, &of, &gpu_ns), "a time came that nobody asked for");
}

static void test_two_windows(UiRenderer *r) {
    UiRenderer *second = open();
    CHECK(second != NULL, "no second window");
    if (!second) return;
    QuadInst q = quad(0, 0, W, H, 1, 0, 0, 0);
    draw_quads(second, &q, 1);
    EXPECT(100, 100, 255, 0, 0, 0);
    ui_renderer_destroy(second);
    draw_quads(r, &q, 1);
    EXPECT(100, 100, 255, 0, 0, 0);
}

static void show_all(UiRenderer *r, const char *path) {
    static QuadInst quads[200];
    uint32_t n = 0;
    quads[n++] = quad(0, 0, W, H, 0.9f, 0.9f, 0.92f, 0);
    for (uint32_t i = 0; i < 40u; i++) quads[n++] = quad((float)(i % 8u) * 40.0f, (float)(i / 8u) * 48.0f, 30, 36, (float)(i % 3u) * 0.4f, (float)(i % 5u) * 0.2f, (float)(i % 7u) * 0.14f, 0);
    for (uint32_t i = 1; i < n; i++) quads[i].radii = half(8, 8, 8, 8);
    quads[n] = quad(210, 30, 80, 50, 1, 1, 1, 0);
    quads[n].radii = half(12, 12, 12, 12);
    quads[n++].shadow = half(12, 4, 0, 0.5f);
    quads[n++] = glass(20, 20, 120, 40, 1);
    quads[n] = glass(20, 80, 160, 90, 1);
    quads[n++].second_ink = half(0, 0, 0, 1);
    quads[n] = glass(200, 100, 90, 44, 1);
    quads[n++].shadow = half(0, 8, 0, 0);
    quads[n++] = material(20, 190, 120, 40, 1);
    quads[n] = material(150, 190, 160, 40, 1);
    quads[n++].second_ink = half(1, 1, 0, 0);
    draw_quads(r, quads, n);
    FILE *f = fopen(path, "wb");
    if (!f) { failures++; return; }
    fprintf(f, "P6 %u %u 255\n", PX_W, PX_H);
    for (uint32_t i = 0; i < PX_W * PX_H; i++) fwrite((uint8_t[]){ pixels[i * 4u + 2u], pixels[i * 4u + 1u], pixels[i * 4u] }, 1, 3, f);
    fclose(f);
}

int main(int count, char **args) {
    UiRenderer *r = open();
    if (!r) { printf("no renderer\n"); return 2; }
    UiGpuInfo info;
    ui_renderer_info(r, &info);
    if (count > 1) {
        show_all(r, args[1]);
    } else {
        void (*const tests[])(UiRenderer *) = {
            test_quads, test_clips, test_plain_areas, test_shapes, test_images, test_glyphs, test_glass,
            test_glass_in_a_clear_window, test_even_glass_in_a_clear_window, test_glass_over_glass, test_overlay, test_watched, test_too_much_glass,
            test_changes, test_window, test_cost, test_two_windows,
        };
        for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) tests[i](r);
    }
    ui_renderer_destroy(r);
    printf("%s, %s: %s\n", info.name, info.backend, failures ? "failed" : "ok");
    return failures ? 1 : 0;
}

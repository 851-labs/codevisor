// Glass blurs what is under it only when that changed.
#include "harness.h"
#include "ui_clips.h"

uint32_t ui_metal_test_glass_blurs(const UiMetal *m);

enum { W = 400u, H = 100u, LIQUID = 6u, FROST = 16u, BAND = 1u << 8, MANY = 66u };

static QuadInst rect(float x, float y, float w, float h, float r, float g, float b) {
    QuadInst q = { .rect = { x, y, w, h } };
    q.fill = (blood_f16x4){ (_Float16)r, (_Float16)g, (_Float16)b, 1 };
    return q;
}

static QuadInst glass(float x, float y, float w, float h, uint32_t band) {
    QuadInst q = rect(x, y, w, h, 0, 0, 0);
    q.kind = LIQUID;
    q.flags = band * BAND;
    q.fill = (blood_f16x4){ 0, 0, 0, 0 };
    q.second_ink = (blood_f16x4){ 0 };
    q.radii = (blood_f16x4){ 12, 12, 12, 12 };
    q.border = (blood_f16x4){ 1, 0, 0, 1 };
    q.shadow = (blood_f16x4){ 0, 0, 1, 1 };
    return q;
}

static uint32_t show(UiMetal *m, const QuadInst *quads, uint32_t n) {
    uint64_t drawn = ui_metal_render_frame(m, quads, n, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
                                           NULL, 0u, 0u);
    CHECK(drawn != 0u);
    return ui_metal_test_glass_blurs(m);
}

// A black page with a dark red mark under the glass, and one far from it at `far`.
static uint32_t draw(UiMetal *m, float red, float far) {
    QuadInst quads[4] = { rect(0, 0, W, H, 0, 0, 0), rect(40, 40, 20, 20, red, 0, 0), rect(far, 40, 10, 10, 0, 1, 0) };
    quads[3] = glass(20, 20, 60, 60, 1u);
    return show(m, quads, 4u);
}

// The same with a blurred bar that reaches over the far mark. The bar shows some of it, and the glass some of the bar.
static uint32_t draw_over_bar(UiMetal *m, float far) {
    QuadInst quads[4] = { rect(0, 0, W, H, 0, 0, 0), rect(far, 40, 10, 10, 0, 1, 0), rect(70, 20, 260, 60, 0, 0, 0) };
    quads[2].flags = BAND | FROST;
    quads[2].fill = (blood_f16x4){ 0, 0, 0, (_Float16)0.5f };
    quads[2].border = (blood_f16x4){ 0, 0, 0, 1 };
    quads[3] = glass(20, 20, 60, 60, 2u);
    return show(m, quads, 4u);
}

static const uint8_t *pixel(UiMetal *m, uint32_t x, uint32_t y) {
    static uint8_t px[W * H * 4u];
    CHECK(ui_metal_read_pixels(m, px, sizeof(px)) == sizeof(px));
    return px + (y * W + x) * 4u;
}

// A scroll edge over the top of the window as kit.scroll has it, with stripes 2 points wide under it from `left` on, and
// something white at `below`.
static uint32_t draw_bar(UiMetal *m, float left, float below, bool other) {
    static QuadInst quads[64];
    uint32_t n = 0u;
    quads[n++] = rect(0, 0, W, H, 0, 0, 0);
    for (float x = left; x < 200.0f; x += 4.0f) quads[n++] = rect(x, 0, 2, 52, 1, 1, 1);
    quads[n++] = rect(0, below, W, 4, 1, 1, 1);
    for (int i = 0; i < 1 + other; i++) {
        QuadInst q = rect(i ? 300 : 0, 0, i ? 90 : 200, 52, 0, 0, 0);
        q.flags = BAND | FROST;
        q.fill = (blood_f16x4){ 0, 0, 0, 0 };
        q.border = (blood_f16x4){ 0, 0, 0, 1 };
        q.second_ink = (blood_f16x4){ 1, 1, (_Float16)0.25f, 0 };
        q.shadow = (blood_f16x4){ (_Float16)0.6f, (_Float16)0.4f, 0, 0 };
        quads[n++] = q;
    }
    return show(m, quads, n);
}

// Light words on a dark page, cut at `wide` and drawn under the glass.
static uint32_t draw_words(UiMetal *m, float wide) {
    static const char words[] = "MMMMMM";
    QuadInst quads[2] = { rect(0, 0, W, H, 0, 0, 0), glass(20, 20, 60, 60, 1u) };
    ClipRect clip = { .rect = { 0, 0, wide, H } };
    TextRun run = { .rect = { 22, 40, 60, 20 }, .byte_len = sizeof(words) - 1u, .size_milli = 13u * 64u,
                    .align = UI_RUN_CLIP_INDEX | UI_RUN_ON_DARK, .rgba = { 255, 255, 255, 255 } };
    uint32_t first = 0u;
    memcpy(&run.clip, &first, sizeof(first));
    CHECK(ui_metal_render_frame(m, quads, 2u, NULL, 0u, NULL, 0u, &run, 1u, (const uint8_t *)words, sizeof(words) - 1u,
                                NULL, 0u, NULL, 0u, &clip, 1u, 0u) != 0u);
    return ui_metal_test_glass_blurs(m);
}

// What the last frame told about the glass in slot 5, and that in 6: 0 nothing, 1 bright, 2 dark.
static _Atomic uint32_t told, neighbor;
static void on_turned(uint64_t host, uint32_t slot, bool dark) {
    CHECK(host == 7u && (slot == 5u || slot == 6u));
    *(slot == 5u ? &told : &neighbor) = dark ? 2u : 1u;
}

// Watched glass over `gray`, by an app that holds `known` for true.
static uint32_t look(UiMetal *m, float gray, uint32_t known) {
    QuadInst quads[2] = { rect(0, 0, W, H, gray, gray, gray), glass(20, 20, 60, 60, 1u) };
    quads[1].shadow[0] = (_Float16)(known << 8u);
    quads[1].shadow[1] = 5u << 5u;
    told = 0u;
    show(m, quads, 2u);
    (void)pixel(m, 0, 0);
    // The handler of a finished frame can run a little after the frame can be read.
    for (int i = 0; i < 50 && !told; i++) usleep(1000);
    return told;
}

int main(void) {
    @autoreleasepool {
        UiMetal *m = ui_metal_create(NULL, W, H, 1.0f, true);
        CHECK(m != NULL);
        CHECK(draw(m, 0.3f, 300.0f) == 1u);
        CHECK(draw(m, 0.3f, 300.0f) == 1u, "the same frame blurred again");
        CHECK(draw(m, 0.3f, 320.0f) == 1u, "something far away counted");
        CHECK(pixel(m, 5, 5)[1] == 0u);
        uint8_t before = pixel(m, 50, 50)[2];
        CHECK(before > pixel(m, 50, 50)[1], "the mark doesn't show through");
        CHECK(pixel(m, 25, 50)[1] > 60u, "the glass has no color of its own");
        CHECK(draw(m, 1.0f, 320.0f) == 2u);
        CHECK(pixel(m, 50, 50)[2] > before);
        uint32_t blurs = draw_over_bar(m, 300.0f);
        CHECK(draw_over_bar(m, 300.0f) == blurs);
        CHECK(draw_over_bar(m, 310.0f) == blurs + 2u, "the glass kept a blur of the old bar");
        // A bar sees what is under it and nothing else.
        blurs = draw_bar(m, 100.0f, 60.0f, false);
        CHECK(draw_bar(m, 100.0f, 80.0f, false) == blurs, "something beside the bar counted");
        uint8_t alone[3];
        memcpy(alone, pixel(m, 150, 20), 3u);
        CHECK(pixel(m, 5, 50)[0] < 12u, "the light under the bar shines into it");
        // One moves with what scrolls: the same stripes a point further look the same a point further.
        uint8_t row[40];
        for (uint32_t x = 0; x < 40u; x++) row[x] = pixel(m, 130u + x, 30)[0];
        CHECK(draw_bar(m, 101.0f, 80.0f, false) == blurs + 1u);
        for (uint32_t x = 0; x < 40u; x++) {
            CHECK(abs(row[x] - pixel(m, 131u + x, 30)[0]) <= 3, "the blur has a grid at %u: %u and %u", x, row[x], pixel(m, 131u + x, 30)[0]);
        }
        // Another bar beside it changes nothing about it.
        draw_bar(m, 100.0f, 80.0f, true);
        for (int k = 0; k < 3; k++) CHECK(abs(alone[k] - pixel(m, 150, 20)[k]) <= 1, "one bar shines into another");
        // A word that is cut at another place looks different, although it lies where it did.
        blurs = draw_words(m, 50.0f);
        CHECK(draw_words(m, 50.0f) <= blurs + 1u);
        blurs = ui_metal_test_glass_blurs(m);
        CHECK(draw_words(m, 50.0f) == blurs, "words at rest blurred again");
        CHECK(draw_words(m, 35.0f) == blurs + 1u, "the glass kept a blur of the longer word");
        // An app hears once what its glass lies over, and again only when that has clearly changed.
        ui_metal_set_glass_cb(m, on_turned, 7u);
        CHECK(look(m, 0.05f, 0u) == 2u && look(m, 0.9f, 0u) == 1u);
        CHECK(look(m, 0.9f, 1u) == 0u && look(m, 0.05f, 2u) == 0u);
        CHECK(look(m, 0.9f, 2u) == 1u && look(m, 0.05f, 1u) == 2u);
        // The colors of quads are linear: this is 0.45 as sRGB has it.
        float half = 0.171f;
        CHECK(look(m, half, 1u) == 0u && look(m, half, 2u) == 0u, "it turns in the dead band");
        blurs = ui_metal_test_glass_blurs(m);
        CHECK(look(m, half, 2u) == 0u && ui_metal_test_glass_blurs(m) == blurs, "a frame at rest looked again");
        // A number that the buffer has no place for is no watched piece.
        QuadInst past[2] = { rect(0, 0, W, H, 1, 1, 1), glass(20, 20, 60, 60, 1u) };
        past[1].shadow[1] = (_Float16)(64u << 5u);
        show(m, past, 2u);
        (void)pixel(m, 0, 0);
        usleep(20000);
        // Pieces of one group turn together: one is over white here and the other over dark gray, and white wins.
        QuadInst both[4] = { rect(0, 0, W, H, 0.1f, 0.1f, 0.1f), rect(0, 0, 200, H, 1, 1, 1),
                             glass(20, 20, 60, 60, 1u), glass(300, 20, 60, 60, 1u) };
        for (int i = 2; i < 4; i++) both[i].shadow[0] = (_Float16)(3u | (2u << 8u));
        both[3].shadow[1] = 5u << 5u;
        both[2].shadow[1] = 6u << 5u;
        told = 0u;
        show(m, both, 4u);
        (void)pixel(m, 0, 0);
        for (int i = 0; i < 50 && !(told && neighbor); i++) usleep(1000);
        CHECK(told == 1u && neighbor == 1u, "a group of glass fell apart");
        // A lens makes what is under it smaller: AppKit's, 31 points tall, shows a track of 24 as a band of 17 or 18.
        // Tabs have words on the track. The lens over them leaves the middle alone, and the one under them draws in
        // the track, to 19 or 20.
        const float parts[3] = { 0.0f, 1.0f, 3.0f };
        const uint32_t least[3] = { 17u, 24u, 19u }, most[3] = { 18u, 24u, 20u };
        for (int i = 0; i < 3; i++) {
            QuadInst drop[3] = { rect(0, 0, W, H, 1, 1, 1), rect(20, 24, 200, 24, 0.2f, 0.2f, 0.2f), glass(80, 20.5f, 50, 31, 1u) };
            drop[2].radii = (blood_f16x4){ 15.5f, 15.5f, 15.5f, 15.5f };
            drop[2].border = (blood_f16x4){ parts[i], 0, 0, 1 };
            drop[2].shadow[1] = 8;
            show(m, drop, 3u);
            uint32_t band = 0u;
            for (uint32_t y = 22; y < 50u; y++) band += pixel(m, 105, y)[1] < 180u;
            CHECK(band >= least[i] && band <= most[i], "lens %d shows a band of %u", i, band);
        }
        // The thumb of a slider leaves the track and its color alone but for a veil, and bends it only at the rim.
        for (int held = 0; held < 2; held++) {
            QuadInst thumb[3] = { rect(0, 0, W, H, 1, 1, 1), rect(20, 27, 85, 6, 0, 0, 1), glass(92.5f, 20, 25, 20, 1u) };
            thumb[2].radii = (blood_f16x4){ 10, 10, 10, 10 };
            thumb[2].border = (blood_f16x4){ 4 + held, 0, 0, 1 };
            thumb[2].shadow[1] = 8;
            show(m, thumb, 3u);
            uint32_t tall = 0u;
            for (uint32_t y = 21; y < 39u; y++) tall += pixel(m, 100, y)[2] < 180u;
            CHECK(tall == 6u && pixel(m, 100, 30)[0] > 200u && pixel(m, 100, 30)[2] > 15u, "the thumb shows a track of %u", tall);
            CHECK((pixel(m, 105, 40)[0] < 240u) == (held == 1), "the line around the thumb: %u", pixel(m, 105, 40)[0]);
        }
        // Sharp glass has the tone of frosted glass and shows stripes as they are. Each of these is in a band of its own,
        // more than there are blurs, and none is looked at again while nothing under it changes.
        for (int dark = 0; dark < 2; dark++) {
            static QuadInst chosen[1 + 9 * 4];
            uint32_t n = 0u;
            chosen[n++] = rect(0, 0, W, H, 0, 0, 0);
            for (uint32_t i = 0; i < 9u; i++) {
                for (int k = 0; k < 3; k++) {
                    chosen[n] = rect(4 + 44 * i + 12 * k, 30, 6, 40, 1, 1, 1);
                    chosen[n++].flags = i * BAND;
                }
                chosen[n] = glass(4 + 44 * i, 38, 40, 24, i + 1u);
                chosen[n].border = (blood_f16x4){ 6, 0, 0, 1 };
                chosen[n].shadow[1] = (_Float16)(8u | (dark ? 1u : 0u));
                chosen[n++].second_ink[3] = (_Float16)dark;
            }
            show(m, chosen, n);
            uint32_t looks = show(m, chosen, n);
            CHECK(show(m, chosen, n) == looks, "lenses at rest are looked at again");
            uint8_t black = pixel(m, 4 + 352 + 21, 50)[1], white = pixel(m, 4 + 352 + 14, 50)[1];
            if (dark) CHECK(abs(black - 32) <= 3 && abs(white - 185) <= 4, "dark: %u and %u", black, white);
            else CHECK(abs(black - 133) <= 3 && abs(white - 253) <= 3, "light: %u and %u", black, white);
        }
        // Alone on its own color in a clear window, glass looks as it does on a page of that color, also at its corners.
        for (int dark = 0; dark < 2; dark++) {
            const float ink = dark ? 0.014f : 0.95f;
            static uint8_t page[W * H * 4u];
            QuadInst panel[3] = { rect(0, 0, W, H, ink, ink, ink), rect(50, 24, 293, 52, ink, ink, ink), glass(50, 24, 293, 52, 1u) };
            panel[1].fill[3] = (_Float16)0.96f;
            panel[1].radii = panel[2].radii = (blood_f16x4){ 16, 16, 16, 16 };
            panel[2].border[0] = (_Float16)0.85f;
            panel[2].shadow = (blood_f16x4){ 0, (_Float16)dark, 0, 1 };
            panel[2].second_ink[3] = (_Float16)dark;
            UiMetal *window = ui_metal_create(NULL, W, H, 1.0f, true), *alone = ui_metal_create(NULL, W, H, 1.0f, true);
            CHECK(window != NULL && alone != NULL);
            ui_metal_set_clear(window, ink, ink, ink);
            show(window, panel, 3u);
            CHECK(ui_metal_read_pixels(window, page, sizeof(page)) == sizeof(page));
            show(alone, panel + 1, 2u);
            const uint8_t *seen = pixel(alone, 0, 0);
            int off = 0;
            for (uint32_t y = 34; y < 66u; y++) for (uint32_t x = 60; x < 333u; x++) {
                off = MAX(off, abs(seen[(y * W + x) * 4u + 1u] - page[(y * W + x) * 4u + 1u]));
            }
            CHECK(off <= 3, "%s glass in a clear window is off by %d", dark ? "dark" : "light", off);
            ui_metal_destroy(window);
            ui_metal_destroy(alone);
        }
        // More glass than a frame has room for is plain.
        static QuadInst many[MANY];
        for (uint32_t i = 0; i < MANY; i++) many[i] = glass(0, 0, 10, 10, 1u);
        many[MANY - 1u] = glass(100, 20, 60, 60, 1u);
        show(m, many, MANY);
        CHECK(pixel(m, 130, 50)[0] > 225u && pixel(m, 130, 50)[2] > 225u);
        ui_metal_destroy(m);
        puts("ok");
    }
    return 0;
}

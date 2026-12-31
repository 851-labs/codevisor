// Requests for pictures that no app should make, and what the renderer keeps, drops and waits for.
#include "metal_mac.m"
#include "harness.h"

static UiPictureJob g_asked[8];
static int g_jobs;
static void ask(UiPictureJob job, const char *name, uint32_t w, uint32_t h, float scale) {
    (void)name; (void)w; (void)h; (void)scale;
    CHECK(g_jobs < 8);
    g_asked[g_jobs++] = job;
}

// One frame that asks for one picture. The name takes up what is left of `len` bytes.
static void frame(UiMetal *m, uint32_t id, uint32_t w, uint32_t h, uint32_t len) {
    char *text = malloc(len + 1u);
    int head = snprintf(text, len + 1u, "%s%u %u %u 0 0 0 0 0 0 0 late:", picture_tag, id, w, h);
    CHECK(head > 0 && (uint32_t)head < len);
    memset(text + head, 'x', len - (uint32_t)head);
    IconRun run = { .byte_len = len, .kind = UI_ICON_PREWARM };
    m->frame_ix++;
    pictures_collect(m, &run, 1u, (const uint8_t *)text, len);
    free(text);
}
static bool has(UiMetal *m, uint32_t id) { return m->pictures->all[@(id)] != nil; }

static void answer(UiPictureJob job) {
    CGContextRef c = ui_picture_context(8, 8);
    ui_picture_give(job, c);
    CGContextRelease(c);
    ui_picture_end(job);
}

UI_PICTURE_SOURCE(late_source, "late:", ask);

int main(void) {
    @autoreleasepool {
        atomic_store(&g_ui_pictures_late, true);
        UiMetal *m = ui_metal_create(NULL, 8, 8, 1, true);
        CHECK(m);

        // The longest request there is room for, and one byte more.
        frame(m, 1u, 8u, 8u, 4096u);
        frame(m, 2u, 8u, 8u, 4097u);
        CHECK(has(m, 1u) && !has(m, 2u));
        // Sides that no texture has.
        struct { uint32_t w, h; bool fits; } rows[] = {
            { PICTURE_SIDE, 1u, true }, { 0u, 8u, false }, { 8u, 0u, false },
            { PICTURE_SIDE + 1u, 8u, false }, { 8u, PICTURE_SIDE + 1u, false }, { UINT32_MAX, UINT32_MAX, false },
        };
        for (uint32_t i = 0u; i < sizeof rows / sizeof *rows; i++) {
            frame(m, 10u + i, rows[i].w, rows[i].h, 100u);
            CHECK(has(m, 10u + i) == rows[i].fits, "row %u", i);
        }

        // The window went to another display. The answer for the old one comes late and doesn't count.
        int before = g_jobs;
        frame(m, 20u, 8u, 8u, 100u);
        m->scale = 2.0f;
        frame(m, 20u, 8u, 8u, 100u);
        CHECK(g_jobs == before + 2);
        answer(g_asked[before]);
        uint32_t texels = 0u;
        CHECK(!picture_texture(m, 20u, &texels));
        answer(g_asked[before + 1]);
        CHECK(picture_texture(m, 20u, &texels));

        // Too much memory: what the last frame showed stays, and what is older goes.
        frame(m, 30u, 8u, 8u, 100u);
        frame(m, 31u, 8u, 8u, 100u);
        atomic_fetch_add(&m->pictures->bytes, 2u * PICTURE_BYTES);
        frame(m, 32u, 8u, 8u, 100u);
        CHECK(!has(m, 20u) && !has(m, 30u) && has(m, 31u) && has(m, 32u));

        // Nobody paints for a renderer that is gone.
        __block bool painted = false;
        dispatch_async(m->pictures->queue, ^{ usleep(200000); painted = true; });
        ui_metal_destroy(m);
        CHECK(painted);
        puts("ok");
    }
    return 0;
}

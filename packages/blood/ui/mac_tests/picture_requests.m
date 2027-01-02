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

// A frame `ms` after the start that shows the picture `id`, or only another one. How much of it shows, or -1 without pixels.
static float shown_at(UiMetal *m, uint32_t id, uint64_t ms, bool fades, bool in_sight) {
    char text[100];
    uint32_t asks = in_sight ? id : 99u, texels = 0u;
    uint32_t len = (uint32_t)snprintf(text, sizeof text, "%s%u 8 8 %u 0 0 0 0 0 0 late:fade", picture_tag, asks, fades ? PICTURE_FADES : 0u);
    IconRun run = { .byte_len = len, .kind = UI_ICON_PREWARM };
    m->frame_ix++;
    ui_metal_test_set_now_ns(m, (1000u + ms) * NSEC_PER_MSEC);
    pictures_collect(m, &run, 1u, (const uint8_t *)text, len);
    if (!in_sight) return -1.0f;
    ImageInst image = { .image = UI_IMAGE_PICTURE | id, .tint = { 1, 1, 1, 1 } };
    pictures_fade(m, &image, 1u);
    return picture_texture(m, id, &texels) ? (float)image.tint[3] : -1.0f;
}
static _Atomic int g_told;
static void told(void *ctx) { (void)ctx; g_told++; }

static void check_fades(UiMetal *m) {
    // Late: it fades in, never back, asks for frames meanwhile and then no more.
    g_jobs = 0;
    CHECK(shown_at(m, 50u, 0u, true, true) < 0.0f && shown_at(m, 50u, 60u, true, true) < 0.0f);
    answer(g_asked[0]);
    dispatch_sync(m->pictures->arrivals, ^{});
    ui_metal_set_icon_ready_cb(m, told, NULL);
    float last = shown_at(m, 50u, 100u, true, true);
    CHECK(last == 0.0f);
    for (uint64_t ms = 108u; ms < 300u; ms += 8u) {
        float now = shown_at(m, 50u, ms, true, true);
        CHECK(now >= last && now - last < 0.2f, "%f after %f", (double)now, (double)last);
        last = now;
    }
    usleep(100000);
    CHECK(g_told > 0);
    CHECK(shown_at(m, 50u, 500u, true, true) == 1.0f);
    int before = g_told;
    CHECK(shown_at(m, 50u, 600u, true, true) == 1.0f);
    usleep(100000);
    CHECK(g_told == before);
    ui_metal_set_icon_ready_cb(m, NULL, NULL);
    // Within a moment, for one that doesn't want to, and out of sight: there at once.
    struct { uint64_t came_ms; bool fades, leaves; } rows[] = { { 30u, true, false }, { 200u, false, false }, { 200u, true, true } };
    for (uint32_t i = 0u; i < sizeof rows / sizeof *rows; i++) {
        uint32_t id = 51u + i;
        uint64_t from = 1000u * (i + 1u);
        g_jobs = 0;
        CHECK(shown_at(m, id, from, rows[i].fades, true) < 0.0f);
        UiPictureJob job = g_asked[0];
        if (rows[i].leaves) for (uint64_t k = 1u; k < 4u; k++) (void)shown_at(m, id, from + k, true, false);
        answer(job);
        CHECK(shown_at(m, id, from + rows[i].came_ms, rows[i].fades, true) == 1.0f, "row %u", i);
    }
}

// Each side of what `solid:` paints is of one color, and it says how often it painted.
static _Atomic int g_painted;
static dispatch_semaphore_t g_go;
static bool solid(CGContextRef c, const char *name, uint32_t w, uint32_t h) {
    if (strstr(name, "slow")) dispatch_semaphore_wait(g_go, DISPATCH_TIME_FOREVER);
    g_painted++;
    CGContextSetRGBFillColor(c, 1, 0, 0, 1);
    CGContextFillRect(c, CGRectMake(0, 0, w, h));
    return true;
}
// A frame that asks for `name`, `side` pixels large, as a picture of the thing `thing`. How wide the one is that shows,
// or 0. All of it has to show.
static uint32_t width_shown(UiMetal *m, uint32_t number, uint32_t side, uint32_t thing, const char *name) {
    char text[1200];
    uint32_t texels = 0u, len = (uint32_t)snprintf(text, sizeof text, "%s%u %u %u %u 0 0 0 0 0 %u %s", picture_tag, number, side, side, PICTURE_FADES, thing, name);
    IconRun run = { .byte_len = len, .kind = UI_ICON_PREWARM };
    m->frame_ix++;
    pictures_collect(m, &run, 1u, (const uint8_t *)text, len);
    ImageInst image = { .image = UI_IMAGE_PICTURE | number, .tint = { 1, 1, 1, 1 } };
    pictures_fade(m, &image, 1u);
    id<MTLTexture> shown = picture_texture(m, number, &texels);
    CHECK(!shown || (float)image.tint[3] == 1.0f);
    return (uint32_t)shown.width;
}
static void check_sizes(UiMetal *m) {
    g_go = dispatch_semaphore_create(0);
    // The one before shows until the new size is there, and what nobody wants any more is never painted.
    (void)width_shown(m, 60u, 100u, 7u, "solid:slow");
    dispatch_semaphore_signal(g_go);
    dispatch_sync(m->pictures->queue, ^{});
    CHECK(width_shown(m, 60u, 100u, 7u, "solid:slow") == 100u && g_painted == 1);
    dispatch_async(m->pictures->queue, ^{ dispatch_semaphore_wait(g_go, DISPATCH_TIME_FOREVER); });
    for (uint32_t i = 1u; i < 20u; i++) CHECK(width_shown(m, 60u + i, 100u + i, 7u, "solid:slow") == 100u, "size %u", i);
    for (int i = 0; i < 20; i++) dispatch_semaphore_signal(g_go);
    dispatch_sync(m->pictures->queue, ^{});
    // The last two were in sight.
    CHECK(g_painted == 3, "%d", g_painted);
    CHECK(width_shown(m, 79u, 119u, 7u, "solid:slow") == 119u);
    // One that was given up is painted once a frame shows it again. The painter rests until the old one was looked at.
    dispatch_suspend(m->pictures->queue);
    CHECK(width_shown(m, 65u, 105u, 7u, "solid:slow") == 119u);
    dispatch_resume(m->pictures->queue);
    dispatch_sync(m->pictures->queue, ^{});
    CHECK(width_shown(m, 65u, 105u, 7u, "solid:slow") == 105u);

    // An icon that a source gives first doesn't take the place of the thumbnail in another size.
    g_jobs = 0;
    CHECK(width_shown(m, 90u, 200u, 8u, "late:a") == 0u);
    answer(g_asked[0]);
    CHECK(width_shown(m, 90u, 200u, 8u, "late:a") == 8u);
    (void)width_shown(m, 91u, 300u, 8u, "late:a");
    CGContextRef c = ui_picture_context(4, 4);
    ui_picture_give(g_asked[1], c);
    CHECK(width_shown(m, 91u, 300u, 8u, "late:a") == 8u);
    ui_picture_give(g_asked[1], c);
    ui_picture_end(g_asked[1]);
    CGContextRelease(c);
    CHECK(width_shown(m, 91u, 300u, 8u, "late:a") == 4u);
    // The thing changed: the new one takes over, also for sizes that come after it.
    (void)width_shown(m, 92u, 200u, 8u, "late:b");
    c = ui_picture_context(6, 6);
    ui_picture_give(g_asked[2], c);
    ui_picture_end(g_asked[2]);
    CGContextRelease(c);
    CHECK(width_shown(m, 93u, 250u, 8u, "late:b") == 6u);
    answer(g_asked[3]);
}

// What the renderer told about the pictures of one thing, and how often.
static _Atomic uint32_t g_same, g_failure, g_answers;
static void answered(uint64_t host, uint32_t same, uint32_t failure) {
    CHECK(host == 5u);
    g_same = same;
    g_failure = failure;
    g_answers++;
}
// A frame that asks for `name`, once its painter is done. Whether there are pixels to show.
static bool settled(UiMetal *m, uint32_t number, uint32_t side, uint32_t thing, const char *name) {
    (void)width_shown(m, number, side, thing, name);
    dispatch_sync(m->pictures->queue, ^{});
    uint32_t texels = 0u;
    return picture_texture(m, number, &texels) != nil;
}
static void check_failures(UiMetal *m) {
    ui_metal_set_picture_cb(m, answered, 5u);
    NSFileManager *files = NSFileManager.defaultManager;
    NSString *folder = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    CHECK([files createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL]);
    NSString *path = [folder stringByAppendingPathComponent:@"one.gif"];
    char name[1024];
    CHECK(snprintf(name, sizeof name, "file:%s", path.fileSystemRepresentation) < (int)sizeof name);
    static const uint8_t gif[] = { 0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x2c,
                                   0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, 0x0c, 0x0a, 0, 0x3b };
    NSData *whole = [NSData dataWithBytes:gif length:sizeof gif], *cut = [whole subdataWithRange:NSMakeRange(0, 12)];

    // Gone: it says so once, and nobody looks again while the picture stays in sight.
    CHECK(!settled(m, 200u, 8u, 21u, name));
    CHECK(g_same == 21u && g_failure == UI_PICTURE_MISSING && g_answers == 1u);
    CHECK([cut writeToFile:path atomically:NO]);
    for (int i = 0; i < 20; i++) CHECK(!settled(m, 200u, 8u, 21u, name));
    CHECK(g_answers == 1u);
    // Away and back: there is a file now, but half of one.
    (void)settled(m, 99u, 8u, 0u, "none:");
    CHECK(!settled(m, 200u, 8u, 21u, name) && g_failure == UI_PICTURE_UNREADABLE && g_answers == 2u);
    // Whole: it shows, and says that once.
    CHECK([whole writeToFile:path atomically:NO]);
    (void)settled(m, 99u, 8u, 0u, "none:");
    for (int i = 0; i < 5; i++) CHECK(settled(m, 200u, 8u, 21u, name));
    CHECK(g_failure == 0u && g_answers == 3u);
    // Deleted since: another size finds out.
    CHECK([files removeItemAtPath:folder error:NULL]);
    (void)settled(m, 201u, 16u, 21u, name);
    CHECK(g_failure == UI_PICTURE_MISSING && g_answers == 4u);
    // A painter that can't, and a picture that nobody paints.
    CHECK(!settled(m, 202u, 8u, 22u, "never:") && g_same == 22u && g_failure == UI_PICTURE_UNREADABLE && g_answers == 5u);
    CHECK(!settled(m, 203u, 8u, 23u, "none:") && g_answers == 5u);
    ui_metal_set_picture_cb(m, NULL, 0u);
}
static bool never(CGContextRef c, const char *name, uint32_t w, uint32_t h) { (void)c; (void)name; (void)w; (void)h; return false; }

UI_PICTURE_PAINTER(never_painter, "never:", never);
UI_PICTURE_SOURCE(late_source, "late:", ask);
UI_PICTURE_PAINTER(solid_painter, "solid:", solid);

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

        check_fades(m);
        check_sizes(m);
        check_failures(m);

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

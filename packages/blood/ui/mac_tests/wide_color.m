// What a frame holds of colors outside sRGB, and that frames without any stay as they were.
#include "metal_mac.m"
#include "harness.h"

enum { W = 64u, H = 32u, PICTURE = 7u, SLOT = 1u };
typedef struct { float c[4]; } Texel;

static NSString *g_folder;

// A file with one color, `r`, `g` and `b` in the color space `space`.
static NSString *file(NSString *name, CFStringRef space, float r, float g, float b, float a) {
    CGColorSpaceRef s = CGColorSpaceCreateWithName(space);
    CGContextRef c = CGBitmapContextCreate(NULL, 32, 32, 8, 0, s, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorRef ink = CGColorCreate(s, (CGFloat[]){ r, g, b, a });
    CGContextSetFillColorWithColor(c, ink);
    CGContextFillRect(c, CGRectMake(0, 0, 32, 32));
    CGImageRef image = CGBitmapContextCreateImage(c);
    NSString *path = [g_folder stringByAppendingPathComponent:name];
    CGImageDestinationRef to = CGImageDestinationCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:path], CFSTR("public.png"), 1, NULL);
    CGImageDestinationAddImage(to, image, NULL);
    CHECK(CGImageDestinationFinalize(to));
    CFRelease(to);
    CGImageRelease(image);
    CGColorRelease(ink);
    CGContextRelease(c);
    CGColorSpaceRelease(s);
    return path;
}

// A file that is red and larger than it has to be stays whole in a box of another shape, and nothing is around it.
static void check_fit(NSString *path) {
    CGContextRef c = picture_file(path.fileSystemRepresentation, 128, 32, true);
    CHECK(c);
    const uint32_t *px = CGBitmapContextGetData(c);
    size_t row = CGBitmapContextGetBytesPerRow(c) / 4u;
    CHECK(px[16u * row + 64u] >> 24 == 255u && px[16u * row + 50u] >> 24 == 255u && px[16u * row + 46u] == 0u && px[16u * row + 81u] == 0u);
    CGContextRelease(c);
    c = picture_file(path.fileSystemRepresentation, 128, 128, true);
    px = CGBitmapContextGetData(c);
    // No larger than it is: 32 pixels are 32 points, which are 64 pixels here.
    CHECK(px[64u * 128u + 34u] >> 24 == 255u && px[64u * 128u + 30u] == 0u);
    CGContextRelease(c);
}

// A gray page with the image on its left half, and a symbol of its own colors on the right one.
static void draw(UiMetal *m, uint32_t image, NSString *path, const char *icon) {
    static uint32_t number = PICTURE;
    QuadInst page = { .rect = { 0, 0, W, H }, .fill = { (_Float16)0.25f, (_Float16)0.25f, (_Float16)0.25f, 1 } };
    char text[1200];
    IconRun runs[2] = { 0 };
    uint32_t n = 0u, len = 0u;
    if (path) {
        image = UI_IMAGE_PICTURE | ++number;
        len = (uint32_t)snprintf(text, sizeof text, "%s%u 32 32 0 0 0 0 0 0 0 file:%s", picture_tag, number, path.fileSystemRepresentation);
        runs[n++] = (IconRun){ .byte_len = len, .kind = UI_ICON_PREWARM };
    }
    if (icon) {
        uint32_t size = (uint32_t)strlen(icon);
        memcpy(text + len, icon, size);
        runs[n++] = (IconRun){ .rect = { 32, 0, 32, 32 }, .byte_off = len, .byte_len = size, .kind = UI_ICON_SYMBOL,
                               .weight = UI_ICON_MULTICOLOR, .rgba = { 255, 255, 255, 255 } };
        len += size;
    }
    ImageInst inst = { .rect = { 0, 0, 32, 32 }, .uv = { 0, 0, 1, 1 }, .tint = { 1, 1, 1, 1 }, .image = image };
    CHECK(ui_metal_render_frame(m, &page, 1u, NULL, 0u, runs, n, NULL, 0u, (const uint8_t *)text, len, NULL, 0u,
                                &inst, image ? 1u : 0u, NULL, 0u, 0u) != 0u);
}

static Texel wide_at(UiMetal *m, uint32_t x, uint32_t y) {
    CHECK(m->offscreen_tex.pixelFormat == UI_WIDE_FORMAT);
    _Float16 px[4];
    [m->offscreen_tex getBytes:px bytesPerRow:W * 8u fromRegion:MTLRegionMake2D(x, y, 1, 1) mipmapLevel:0];
    return (Texel){ { (float)px[0], (float)px[1], (float)px[2], (float)px[3] } };
}
static bool near(Texel t, float r, float g, float b) {
    return fabsf(t.c[0] - r) < 0.012f && fabsf(t.c[1] - g) < 0.012f && fabsf(t.c[2] - b) < 0.012f;
}
#define SHOWS(t, r, g, b) do { Texel got = t; CHECK(near(got, r, g, b), "%f %f %f", got.c[0], got.c[1], got.c[2]); } while (0)

// Pure red and green of Display P3 as encoded sRGB, by ColorSync.
static Texel by_colorsync(float r, float g, float b) {
    CGColorSpaceRef p3 = CGColorSpaceCreateWithName(kCGColorSpaceDisplayP3), s = CGColorSpaceCreateWithName(kCGColorSpaceExtendedSRGB);
    CGColorRef from = CGColorCreate(p3, (CGFloat[]){ r, g, b, 1 }), to = CGColorCreateCopyByMatchingToColorSpace(s, kCGRenderingIntentRelativeColorimetric, from, NULL);
    const CGFloat *c = CGColorGetComponents(to);
    Texel t = { { (float)c[0], (float)c[1], (float)c[2], 1 } };
    CGColorRelease(from); CGColorRelease(to); CGColorSpaceRelease(p3); CGColorSpaceRelease(s);
    return t;
}

static const uint32_t greens[16] = { 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00,
                                     0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00, 0x00FF00 };
static const float square[] = { 0,0, 16,0, 16,16, 0,16 };
static const UiOutline outlines[] = {
    { "test.glow", { 0, 0, 16, 16 }, 0, false, "MLLLZ", square, NULL, (const uint8_t[]){ 100 }, (const uint32_t[]){ 0 },
      (const UiOutlineFade[]){ { 0 } }, (const UiOutlineMesh[]){ { 0, 4, greens }, { 0 } }, 0, false, NULL, NULL },
    { "test.flat", { 0, 0, 16, 16 }, 0, false, "MLLLZ", square, NULL, (const uint8_t[]){ 100 }, (const uint32_t[]){ 0x00FF00 },
      NULL, NULL, 0, false, NULL, NULL },
};
UI_OUTLINES(outlines);

// A surface as an app in a pane lends it, with one color everywhere.
static IOSurfaceRef lent(const _Float16 px[4]) {
    IOSurfaceRef s = IOSurfaceCreate((__bridge CFDictionaryRef)@{ (id)kIOSurfaceWidth: @32, (id)kIOSurfaceHeight: @32,
        (id)kIOSurfaceBytesPerElement: @8, (id)kIOSurfaceBytesPerRow: @(IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, 256u)),
        (id)kIOSurfacePixelFormat: @((uint32_t)kCVPixelFormatType_64RGBAHalf) });
    IOSurfaceLock(s, 0, NULL);
    for (size_t y = 0; y < 32u; y++) for (size_t x = 0; x < 32u; x++) {
        memcpy((uint8_t *)IOSurfaceGetBaseAddress(s) + y * IOSurfaceGetBytesPerRow(s) + x * 8u, px, 8u);
    }
    IOSurfaceUnlock(s, 0, NULL);
    return s;
}

int main(void) {
    @autoreleasepool {
        g_folder = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        CHECK([NSFileManager.defaultManager createDirectoryAtPath:g_folder withIntermediateDirectories:YES attributes:nil error:NULL]);
        NSString *red = file(@"red.png", kCGColorSpaceDisplayP3, 1, 0, 0, 1), *plain = file(@"plain.png", kCGColorSpaceSRGB, 1, 0, 0, 1);
        NSString *half = file(@"half.png", kCGColorSpaceDisplayP3, 1, 0, 0, 0.5f);
        Texel p3_red = by_colorsync(1, 0, 0), p3_green = by_colorsync(0, 1, 0);
        CHECK(p3_red.c[0] > 1.05f && p3_red.c[1] < -0.1f && p3_green.c[0] < -0.3f);
        check_fit(plain);
        UiMetal *m = ui_metal_create(NULL, W, H, 1, true);
        CHECK(m);
        m->test_wide_offscreen = true;

        // Red of P3 is redder than any sRGB has. The gray beside it is as in every other frame.
        draw(m, 0u, red, NULL);
        CHECK(m->last_frame.wide);
        SHOWS(wide_at(m, 16u, 16u), p3_red.c[0], p3_red.c[1], p3_red.c[2]);
        SHOWS(wide_at(m, 48u, 16u), 0.537f, 0.537f, 0.537f);
        // Where it is half there, it lies over the gray and still takes away from its green.
        draw(m, 0u, half, NULL);
        Texel mixed = wide_at(m, 16u, 16u);
        CHECK(mixed.c[0] > 0.6f && mixed.c[1] < 0.22f && fabsf(mixed.c[3] - 1.0f) < 0.01f, "%f %f", mixed.c[0], mixed.c[1]);
        // An icon with a mesh, and one of plain colors, which doesn't make the frame wide.
        draw(m, 0u, NULL, "test.glow");
        SHOWS(wide_at(m, 48u, 16u), p3_green.c[0], p3_green.c[1], p3_green.c[2]);

        uint8_t px[W * H * 4u];
        draw(m, 0u, plain, "test.flat");
        CHECK(!m->last_frame.wide && m->offscreen_tex.pixelFormat == UI_TARGET_FORMAT);
        CHECK(ui_metal_read_pixels(m, px, sizeof px) == sizeof px);
        const uint8_t *at = px + (16u * W + 16u) * 4u, *icon = px + (16u * W + 48u) * 4u;
        CHECK(at[0] == 0u && at[1] == 0u && at[2] == 255u && at[3] == 255u);
        CHECK(icon[0] == 0u && icon[1] == 255u && icon[2] == 0u);

        // The frame of an app in a pane goes on as it is, and what is no number doesn't spread.
        IOSurfaceRef pane = lent((_Float16[]){ (_Float16)p3_red.c[0], (_Float16)p3_red.c[1], (_Float16)p3_red.c[2], 1 });
        CHECK(ui_metal_show_surface(m, SLOT, pane));
        draw(m, UI_IMAGE_EXTERNAL | SLOT, nil, NULL);
        SHOWS(wide_at(m, 16u, 16u), p3_red.c[0], p3_red.c[1], p3_red.c[2]);
        IOSurfaceRef rogue = lent((_Float16[]){ (_Float16)NAN, (_Float16)INFINITY, 0, 1 });
        CHECK(ui_metal_show_surface(m, SLOT, rogue));
        draw(m, UI_IMAGE_EXTERNAL | SLOT, nil, NULL);
        SHOWS(wide_at(m, 16u, 16u), 0.0f, 2.0f, 0.0f);
        CHECK(ui_metal_clear_external(m, SLOT));
        CFRelease(rogue);

        // A capture is sRGB, and gets the nearest color that it has.
        m->test_wide_offscreen = false;
        draw(m, 0u, red, NULL);
        CHECK(m->last_frame.wide && ui_metal_read_pixels(m, px, sizeof px) == sizeof px);
        CHECK(at[0] == 0u && at[1] == 0u && at[2] == 255u && at[3] == 255u);

        // A window changes its surface with what it shows, and back.
        CAMetalLayer *layer = [CAMetalLayer layer];
        UiMetal *w = ui_metal_create((__bridge void *)layer, W, H, 1, false);
        CHECK(w && layer.pixelFormat == UI_TARGET_FORMAT);
        draw(w, 0u, NULL, "test.glow");
        CHECK(layer.pixelFormat == UI_WIDE_FORMAT && CFEqual(CGColorSpaceGetName(layer.colorspace), kCGColorSpaceExtendedSRGB));
        draw(w, 0u, NULL, "test.flat");
        CHECK(layer.pixelFormat == UI_TARGET_FORMAT && CFEqual(CGColorSpaceGetName(layer.colorspace), kCGColorSpaceSRGB));
        // So it does when the app in a pane begins to show such colors, though only that app drew.
        draw(w, UI_IMAGE_EXTERNAL | SLOT, nil, NULL);
        CHECK(layer.pixelFormat == UI_TARGET_FORMAT);
        CHECK(ui_metal_show_surface(w, SLOT, pane) && ui_metal_draw_again(w) && layer.pixelFormat == UI_WIDE_FORMAT);
        CFRelease(pane);
        ui_metal_destroy(w);
        ui_metal_destroy(m);
        CHECK([NSFileManager.defaultManager removeItemAtPath:g_folder error:NULL]);
        puts("ok");
    }
    return 0;
}

// Bars, materials and glass as AppKit draws them and as our shaders do, over the same pictures, pixel by pixel.
//
// Every case is `NAME SORT DARK ACTIVE` and the numbers of its quad, so what is measured is what the apps draw.
// AppKit's side is the layers of real views in a window behind all others. CARenderer puts them into a texture, which
// needs no screen capture. It leaves out the tint that the window server takes from the desktop picture.
//
// All numbers: MISO_SHOW_NATIVE=1 ./b test packages/blood/ui/mac_program_tests.blood -k "materials look" --show-output
#import <QuartzCore/CARenderer.h>
#include "harness.h"
#include "metal_mac.m"

enum { W = 1000, H = 700, SHARPEST = 2, FIELDS = 27, PICTURES = 5, EVEN = 4 };
enum { BAR = 1000, GLASS = 2000 }; // Sorts below BAR are values of NSVisualEffectMaterial, those from GLASS on glass styles.

typedef struct { const char *name; int sort; bool dark, active; QuadInst quad; } Case;
typedef struct { double most, sum, n; } Off;

// How far around glass counts too, in points: its shadow lies there.
#define AROUND 12.0f
// On a display with one pixel for each point, what bends under the rim looks a little different from AppKit's.
#define GLASS_MEAN (g_scale == 1 ? 1.2 : 0.8)
// The line along the rim, on an even ground. Elsewhere it bends letters, and a single pixel of one says nothing.
#define GLASS_MOST 24.0
// In a window that isn't active, AppKit's glass blurs only what lies inside its edge, so small glass differs more.
#define FLAT_MEAN 2.0
#define FLAT_MOST 170.0

// Pixels for each point. Glass is judged on both kinds of display, because the line along its rim is a point wide.
static int g_scale = SHARPEST;
#define PW (W * g_scale)
#define PH (H * g_scale)

static bool g_active;
@interface QuietWindow : NSWindow
@end
@implementation QuietWindow
- (BOOL)isKeyWindow { return g_active; }
- (BOOL)isMainWindow { return g_active; }
// What the views ask. The window itself never becomes active.
- (BOOL)_hasActiveAppearance { return g_active; }
- (BOOL)hasKeyAppearance { return g_active; }
- (BOOL)hasMainAppearance { return g_active; }
@end
@interface TopDown : NSView
@end
@implementation TopDown
- (BOOL)isFlipped { return YES; }
@end

enum { MOST_BYTES = W * SHARPEST * H * SHARPEST * 4 };
static uint8_t picture[MOST_BYTES], native[MOST_BYTES], ours[MOST_BYTES];

static CGContextRef canvas(uint8_t *bytes) {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(bytes, PW, PH, 8, PW * 4, space, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(space);
    CHECK(c != NULL);
    return c;
}

// Lines of text, a ramp through every color, hard edges, single dots on an even ground, and only that.
static void paint(int which, bool dark) {
    uint8_t paper = dark ? 30 : 255, ink = dark ? 221 : 38;
    for (int y = 0; y < PH; y++) {
        for (int x = 0; x < PW; x++) {
            uint8_t *p = picture + (y * PW + x) * 4;
            p[0] = p[1] = p[2] = paper;
            p[3] = 255;
            float t = (float)x / PW * 6.0f, v = 1.0f - (float)(y % 700) / 700.0f;
            float hue[3] = { fabsf(t - 3.0f) - 1.0f, 2.0f - fabsf(t - 2.0f), 2.0f - fabsf(t - 4.0f) };
            bool dot = which == 3 && x % 31 == 5 && y % 23 == 7;
            for (int k = 0; k < 3; k++) {
                if (which == 1) p[k] = (uint8_t)(255.0f * v * fminf(fmaxf(hue[k], 0.0f), 1.0f));
                if (which == 2) p[k] = (x / 160 + y / 120) % 2 ? 255 : (x / 160) % 3 == k ? 230 : 0;
                if (dot) p[k] = dark ? 255 : 0;
            }
        }
    }
    if (which != 0) return;
    CGContextRef c = canvas(picture);
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithCGContext:c flipped:NO];
    NSColor *color = [NSColor colorWithSRGBRed:ink / 255.0 green:ink / 255.0 blue:ink / 255.0 alpha:1];
    NSDictionary *look = @{ NSFontAttributeName: [NSFont systemFontOfSize:28], NSForegroundColorAttributeName: color };
    NSString *line = @"After pass 1, the largest value is in its final position. After pass 2, the two largest are, and so on.";
    for (int y = 0; y < PH; y += 40) [line drawAtPoint:NSMakePoint(20 + y % 90, y) withAttributes:look];
    [NSGraphicsContext restoreGraphicsState];
    CGContextRelease(c);
}

static id picture_image(void) {
    CGContextRef c = canvas(picture);
    CGImageRef image = CGBitmapContextCreateImage(c);
    CGContextRelease(c);
    return CFBridgingRelease(image);
}

static void wait_a_bit(double s) { [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:s]]; }

static void render_native(id<MTLDevice> gpu, CALayer *layer) {
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:PW height:PH mipmapped:NO];
    td.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    td.storageMode = MTLStorageModeShared;
    id<MTLTexture> to = [gpu newTextureWithDescriptor:td];
    id<MTLCommandQueue> queue = [gpu newCommandQueue];
    id space = CFBridgingRelease(CGColorSpaceCreateWithName(kCGColorSpaceSRGB));
    CARenderer *r = [CARenderer rendererWithMTLTexture:to options:@{ kCARendererMetalCommandQueue: queue, kCARendererColorSpace: space }];
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    CALayer *root = [CALayer layer];
    root.anchorPoint = root.position = CGPointZero;
    root.bounds = CGRectMake(0, 0, W, H);
    // CARenderer counts from the bottom.
    root.affineTransform = CGAffineTransformMake(g_scale, 0, 0, -g_scale, 0, PH);
    [layer removeFromSuperlayer];
    layer.anchorPoint = layer.position = CGPointZero;
    [root addSublayer:layer];
    r.layer = root;
    r.bounds = CGRectMake(0, 0, PW, PH);
    [CATransaction commit];
    [CATransaction flush];
    // A backdrop needs a frame or two before it has something to show.
    for (int i = 0; i < 3; i++) {
        [r beginFrameAtTime:CACurrentMediaTime() timeStamp:NULL];
        [r addUpdateRect:r.bounds];
        [r render];
        [r endFrame];
    }
    id<MTLCommandBuffer> last = [queue commandBuffer];
    [last commit];
    [last waitUntilCompleted];
    [to getBytes:native bytesPerRow:PW * 4 fromRegion:MTLRegionMake2D(0, 0, PW, PH) mipmapLevel:0];
}

static void draw_native(id<MTLDevice> gpu, const Case *cases, int n) {
    g_active = cases[0].active;
    NSWindowStyleMask mask = NSWindowStyleMaskTitled | NSWindowStyleMaskFullSizeContentView | NSWindowStyleMaskResizable;
    NSWindow *w = [[QuietWindow alloc] initWithContentRect:NSMakeRect(0, 0, W, H) styleMask:mask backing:NSBackingStoreBuffered defer:NO];
    w.releasedWhenClosed = NO;
    w.ignoresMouseEvents = YES;
    w.appearance = [NSAppearance appearanceNamed:cases[0].dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    NSRect all = NSMakeRect(0, 0, W, H);
    TopDown *page = [[TopDown alloc] initWithFrame:all], *under = [[TopDown alloc] initWithFrame:all];
    page.wantsLayer = under.wantsLayer = YES;
    under.layer = [CALayer layer];
    under.layer.contents = picture_image();
    NSView *top = page;
    if (cases[0].sort == BAR) {
        // A scroll view under a toolbar, scrolled so that the picture starts at the top of the window.
        NSScrollView *s = [[NSScrollView alloc] initWithFrame:all];
        page.frame = NSMakeRect(0, 0, W, H * 4);
        under.frame = NSMakeRect(0, H, W, H);
        [page addSubview:under];
        s.documentView = page;
        w.toolbar = [[NSToolbar alloc] initWithIdentifier:@"bar"];
        w.toolbarStyle = NSWindowToolbarStyleUnified;
        NSViewController *holder = [NSViewController new];
        holder.view = s;
        w.contentViewController = holder;
        [w setContentSize:all.size];
        [w orderBack:nil];
        wait_a_bit(0.15);
        [s.contentView scrollToPoint:NSMakePoint(0, H)];
        [s reflectScrolledClipView:s.contentView];
        CHECK(s.contentInsets.top == cases[0].quad.rect[3], "the bar is %g points tall", s.contentInsets.top);
        top = s;
    } else {
        [page addSubview:under];
        for (int i = 0; i < n; i++) {
            const QuadInst *q = &cases[i].quad;
            NSRect at = NSMakeRect(q->rect[0], q->rect[1], q->rect[2], q->rect[3]);
            if (cases[i].sort >= GLASS) {
                NSGlassEffectView *g = [[NSGlassEffectView alloc] initWithFrame:at];
                g.style = cases[i].sort - GLASS;
                g.cornerRadius = (float)q->radii[0];
                [page addSubview:g];
            } else {
                NSVisualEffectView *e = [[NSVisualEffectView alloc] initWithFrame:at];
                e.material = cases[i].sort;
                e.blendingMode = NSVisualEffectBlendingModeWithinWindow;
                e.state = g_active ? NSVisualEffectStateActive : NSVisualEffectStateInactive;
                [page addSubview:e];
            }
        }
        w.contentView = page;
        [w orderBack:nil];
    }
    // The bar shows a moment after the scroll. Views in a page are there at once.
    wait_a_bit(cases[0].sort == BAR ? 0.4 : 0.05);
    render_native(gpu, top.layer);
    [w close];
}

static void draw_ours(UiMetal *m, const Case *cases, int n) {
    QuadInst quads[32];
    CHECK(n <= 32);
    for (int i = 0; i < n; i++) {
        quads[i] = cases[i].quad;
        quads[i].flags |= 1u << 8;
    }
    CHECK(ui_metal_upload_image(m, 3u, picture, (size_t)PW * (size_t)PH * 4u, PW, PH));
    ImageInst image = { .rect = { 0, 0, W, H }, .uv = { 0, 0, 1, 1 }, .tint = { 1, 1, 1, 1 }, .image = 3u };
    for (int i = 0; i < 2; i++) {
        CHECK(ui_metal_render_frame(m, quads, (uint32_t)n, NULL, 0u, NULL, 0u, NULL, 0u, (const uint8_t *)"", 0u, NULL, 0u,
                                    &image, 1u, NULL, 0u, 0u) != 0u);
    }
    CHECK(ui_metal_read_pixels(m, ours, (size_t)PW * (size_t)PH * 4u) == (size_t)PW * (size_t)PH * 4u);
}

static Off compare(const QuadInst *q, float around) {
    Off off = { 0 };
    int x0 = (int)((q->rect[0] - around) * g_scale), y0 = (int)((q->rect[1] - around) * g_scale);
    for (int y = y0; y < y0 + (int)((q->rect[3] + 2.0f * around) * g_scale); y++) {
        for (int x = x0; x < x0 + (int)((q->rect[2] + 2.0f * around) * g_scale); x++) {
            const uint8_t *a = native + (y * PW + x) * 4, *b = ours + (y * PW + x) * 4;
            // Our target is BGRA.
            for (int k = 0; k < 3; k++) {
                double d = abs(a[k] - b[2 - k]);
                off.most = fmax(off.most, d);
                off.sum += d;
                off.n++;
            }
        }
    }
    return off;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (![NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){ 27, 0, 0 }]) { puts("ok"); return 0; }
        setenv("MISO_BACKGROUND", "1", 1);
        // How tinted a person wants the glass of the Mac to be changes AppKit's side only. This is what a new Mac has.
        [NSUserDefaults.standardUserDefaults setVolatileDomain:@{ @"NSGlassTintAmount": @0.5 } forName:NSArgumentDomain];
        [NSApplication sharedApplication];
        NSApp.activationPolicy = NSApplicationActivationPolicyAccessory;
        id<MTLDevice> gpu = MTLCreateSystemDefaultDevice();
        CHECK(gpu && argc > 1 && (argc - 1) % FIELDS == 0);
        int n = (argc - 1) / FIELDS;
        Case *cases = calloc((size_t)n, sizeof(Case));
        for (int i = 0; i < n; i++) {
            char **v = argv + 1 + i * FIELDS;
            float f[FIELDS];
            for (int k = 1; k < FIELDS; k++) f[k] = strtof(v[k], NULL);
            Case *c = &cases[i];
            *c = (Case){ v[0], (int)f[1], f[2] > 0, f[3] > 0, { .kind = (uint32_t)f[4], .flags = (uint32_t)f[5] } };
            for (int k = 0; k < 4; k++) {
                c->quad.rect[k] = f[6 + k];
                c->quad.radii[k] = (_Float16)f[10];
                c->quad.border[k] = (_Float16)f[11 + k];
                c->quad.fill[k] = (_Float16)f[15 + k];
                c->quad.second_ink[k] = (_Float16)f[19 + k];
            }
            for (int k = 0; k < 4; k++) c->quad.shadow[k] = (_Float16)f[23 + k];
        }
        bool good = true;
        for (g_scale = SHARPEST; g_scale > 0; g_scale--) {
            UiMetal *m = ui_metal_create(NULL, W, H, (float)g_scale, true);
            CHECK(m);
            for (int from = 0, to; from < n; from = to) {
                // The cases of one window: the same look, and one sort of thing.
                for (to = from + 1; to < n && cases[to].dark == cases[from].dark && cases[to].active == cases[from].active
                     && cases[to].sort / BAR == cases[from].sort / BAR; to++) {}
                bool glass = cases[from].sort >= GLASS;
                if (g_scale == 1 && !glass) continue;
                Off all[32] = { 0 };
                for (int which = 0; which < PICTURES; which++) {
                    @autoreleasepool {
                        paint(which, cases[from].dark);
                        draw_native(gpu, cases + from, to - from);
                        draw_ours(m, cases + from, to - from);
                    }
                    for (int i = from; i < to; i++) {
                        Off one = compare(&cases[i].quad, cases[i].sort >= GLASS ? AROUND : 0.0f);
                        if (!glass || which == EVEN) all[i - from].most = fmax(all[i - from].most, one.most);
                        all[i - from].sum += one.sum;
                        all[i - from].n += one.n;
                    }
                }
                for (int i = from; i < to; i++) {
                    double mean = all[i - from].sum / all[i - from].n, most = all[i - from].most;
                    printf("%-22s %d× %-5s %-8s largest %3.0f  mean %.2f\n", cases[i].name, g_scale, cases[i].dark ? "dark" : "light",
                           cases[i].active ? "active" : "inactive", most, mean);
                    // Out of 255. AppKit's own noise is up to 2.
                    bool flat = !cases[i].active;
                    if (mean > (glass ? flat ? FLAT_MEAN : GLASS_MEAN : 1.0) || most > (glass ? flat ? FLAT_MOST : GLASS_MOST : 14.0)) {
                        fprintf(stderr, "%s, %s, %s: %g at most and %g on average\n", cases[i].name, cases[i].dark ? "dark" : "light",
                                cases[i].active ? "active" : "inactive", most, mean);
                        good = false;
                    }
                }
            }
            ui_metal_destroy(m);
        }
        if (good) puts("ok");
        return good ? 0 : 1;
    }
}

// Which window macOS gives a press to, over a panel that is made of parts and what is behind it.
#include "harness.h"
#include <dlfcn.h>

// The panel, and what is left of it on each side for the larger one.
enum { W = 341, H = 160, AROUND = 100 };
static const float PILL[5] = { 24, 84, 293, 52, 26 }, CAPTION[5] = { 24, 24, 293, 52, 16 };
static NSWindow *g_under;

static void draw(uint64_t panel) {
    // Opaque parts, and something faint all over the panel, as their shadows are.
    QuadInst quads[3] = { { .rect = { 0, 0, W, H }, .fill = { 0, 0, 0, 0.1f } },
                          { .rect = { PILL[0], PILL[1], PILL[2], PILL[3] }, .fill = { 1, 0, 0, 1 } },
                          { .rect = { CAPTION[0], CAPTION[1], CAPTION[2], CAPTION[3] }, .fill = { 1, 0, 0, 1 } } };
    HostEvent rest[64];
    (void)blood_ui_present_frame(panel, quads, 3u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, 0u);
    (void)blood_ui_poll(panel, 30u, rest, 64u);
}

// Who gets a press at this point of the panel, counted from its top left: 'p' for the panel, 'u' for what is below it.
static char taker(NSWindow *panel, CGFloat x, CGFloat y) {
    NSPoint at = NSMakePoint(NSMinX(panel.frame) + x, NSMaxY(panel.frame) - y);
    NSInteger n = [NSWindow windowNumberAtPoint:at belowWindowWithWindowNumber:0];
    return n == panel.windowNumber ? 'p' : n == g_under.windowNumber ? 'u' : '?';
}

// Puts the window below where nothing of another app lies over it, as a question of macOS in the middle of the screen does.
static bool finds_room(void) {
    NSRect all = NSScreen.screens[0].visibleFrame;
    CGFloat w = W + 2 * AROUND, h = H + 2 * AROUND;
    for (int i = 0; i < 9; i++) {
        CGFloat x = NSMinX(all) + (all.size.width - w) * (i % 3) / 2.0, y = NSMinY(all) + (all.size.height - h) * (i / 3) / 2.0;
        [g_under setFrame:NSMakeRect(round(x), round(y), w, h) display:YES];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.3]];
        bool is_free = true;
        for (int k = 0; k < 100; k++) {
            NSPoint at = NSMakePoint(round(x) + w * (k % 10 + 0.5) / 10.0, round(y) + h * (k / 10 + 0.5) / 10.0);
            is_free = is_free && [NSWindow windowNumberAtPoint:at belowWindowWithWindowNumber:0] == g_under.windowNumber;
        }
        if (is_free) return true;
    }
    return false;
}

// Draws until a press at this point goes to `who`. The screen shows a change a little later, and a busy Mac much later.
static bool comes_to(uint64_t host, NSWindow *panel, CGFloat x, CGFloat y, char who) {
    NSTimeInterval end = NSProcessInfo.processInfo.systemUptime + 8.0;
    do {
        draw(host);
        if (taker(panel, x, y) == who) return true;
    } while (NSProcessInfo.processInfo.systemUptime < end);
    fprintf(stderr, "a press at %.0f, %.0f goes to %c\n", x, y, taker(panel, x, y));
    return false;
}

// How much of the panel one sees at a point, from 0 to 1.
static CGFloat seen(NSWindow *panel, CGFloat x, CGFloat y) {
    typedef CGImageRef (*WindowImage)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption);
    WindowImage image = (WindowImage)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    CGImageRef all = image ? image(CGRectNull, kCGWindowListOptionIncludingWindow, (CGWindowID)panel.windowNumber,
                                   kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution) : NULL;
    CHECK(all != NULL, "no picture of the panel");
    NSBitmapImageRep *pixels = [[NSBitmapImageRep alloc] initWithCGImage:all];
    CGImageRelease(all);
    return [pixels colorAtX:(NSInteger)x y:(NSInteger)y].alphaComponent;
}

int main(void) {
    @autoreleasepool {
        uint64_t kind = UI_WINDOW_FLOATING_PANEL | UI_WINDOW_IN_PARTS | UI_WINDOW_NO_KEY | UI_WINDOW_START_HIDDEN;
        uint64_t host = blood_ui_open(W, H, (const uint8_t *)"Panel", 5u, kind);
        CHECK(host != 0u);
        NSWindow *panel = (__bridge NSWindow *)blood_mac_nswindow(host);
        CHECK(!panel.canBecomeKeyWindow, "a press on the panel takes the keyboard from the window in front");
        g_under = [[NSWindow alloc] initWithContentRect:NSMakeRect(0.0, 0.0, W, H) styleMask:NSWindowStyleMaskBorderless
                                                backing:NSBackingStoreBuffered defer:NO];
        g_under.releasedWhenClosed = NO;
        g_under.level = panel.level = NSScreenSaverWindowLevel;
        [g_under orderFrontRegardless];
        CHECK(finds_room(), "other windows cover the screen");
        CHECK(blood_ui_set_panel_origin(host, (float)NSMinX(g_under.frame) + AROUND, (float)NSMinY(g_under.frame) + AROUND) == 1u);
        CHECK(NSContainsRect(g_under.frame, panel.frame));
        float both[10];
        memcpy(both, PILL, sizeof PILL);
        memcpy(both + 5, CAPTION, sizeof CAPTION);
        CHECK(blood_ui_set_panel_parts(host, both, 10u) == 1u);
        CHECK(blood_ui_set_panel_parts(host, both, 7u) == 0u && blood_ui_set_panel_parts(host, both, 1000u) == 0u);
        CHECK(blood_ui_set_visible(host, 1u));
        CHECK(comes_to(host, panel, 170, 110, 'p') && comes_to(host, panel, 170, 50, 'p'), "a part doesn't take a press");
        CHECK(taker(panel, 170, 80) == 'u', "the gap between the parts takes a press");
        CHECK(taker(panel, 170, 10) == 'u' && taker(panel, 170, 150) == 'u' && taker(panel, 8, 110) == 'u', "the strip around the parts takes a press");
        CHECK(taker(panel, 26, 86) == 'u', "a round corner takes a press");
        CHECK(fabs(seen(panel, 170, 10) - 0.1) < 0.03, "what is drawn around the parts is cut off: %.2f", seen(panel, 170, 10));

        // Without the caption its room belongs to the window below.
        CHECK(blood_ui_set_panel_parts(host, both, 5u) == 1u);
        CHECK(comes_to(host, panel, 170, 50, 'u') && taker(panel, 170, 110) == 'p');

        // Larger text makes the panel and its parts larger.
        CHECK(blood_ui_set_ui_scale(host, 1500u) == 1u);
        CHECK(comes_to(host, panel, 170 * 1.5, 130 * 1.5, 'p') && taker(panel, 170 * 1.5, 80 * 1.5) == 'u');
        CHECK(fabs(seen(panel, 500, 230) - 0.1) < 0.03, "the larger panel is cut off");
        blood_ui_close(host);
        puts("ok");
    }
    return 0;
}

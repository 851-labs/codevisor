// A click into a native view, such as a web page, goes to the view. The app hears of it too, so that it can choose the pane
// of the page.
#include "harness.h"

uint64_t blood_mac_surface_view(uint64_t host, uint64_t slot, uint64_t view);
uint64_t blood_ui_place_surfaces(uint64_t host, const uint32_t *slots, uint64_t slot_count, const float *geometry, uint64_t geometry_len);

static int g_presses;
@interface Page : NSView
@end
@implementation Page
// The window is behind all others here.
- (BOOL)acceptsFirstMouse:(NSEvent *)e { (void)e; return YES; }
- (void)mouseDown:(NSEvent *)e { (void)e; g_presses++; }
- (void)rightMouseDown:(NSEvent *)e { (void)e; g_presses++; }
@end

static void click(NSEventType down, NSEventType up, double x, double y) {
    g_presses = 0;
    for (int i = 0; i < 2; i++) {
        NSEvent *e = [NSEvent mouseEventWithType:i ? up : down location:NSMakePoint(x, g_window.contentView.bounds.size.height - y)
                                   modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:g_window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1.0f];
        [NSApp postEvent:e atStart:NO];
    }
    take(4u);
}
static void place(float shows) {
    const uint32_t slot = 1;
    float g[37] = {40, 60, 100, 80, 40, 60, 100, 80, [12] = shows};
    CHECK(blood_ui_place_surfaces(g_host, &slot, 1, g, 37), "no place for the page");
}

int main(void) {
    @autoreleasepool {
        start();
        Page *page = [[Page alloc] initWithFrame:NSMakeRect(0, 0, 100, 80)];
        CHECK(blood_mac_surface_view(g_host, 1, (uintptr_t)(__bridge void *)page), "no page");
        place(1);
        click(NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp, 60, 100);
        CHECK(g_presses == 1 && g_count == 1 && g_got[0].a == 60 * 16 && g_got[0].b == 100 * 16, "%d %llu %d %d", g_presses, g_count, g_got[0].a, g_got[0].b);
        // Its menu is for the page that it opens over.
        click(NSEventTypeRightMouseDown, NSEventTypeRightMouseUp, 60, 100);
        CHECK(g_presses == 1 && g_count == 1 && g_got[0].mods == 0u, "%d %llu", g_presses, g_count);
        click(NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp, 200, 200);
        CHECK(g_presses == 0 && g_count == 1, "%d %llu", g_presses, g_count);
        place(0);
        click(NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp, 60, 100);
        CHECK(g_presses == 0 && g_count == 1, "%d %llu", g_presses, g_count);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

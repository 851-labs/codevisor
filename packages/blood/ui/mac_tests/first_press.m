// A press on a window without the keyboard says so.
#include "harness.h"

static void click_at(NSPoint at, NSEventModifierFlags flags) {
    for (int up = 0; up < 2; up++) {
        NSEvent *e = [NSEvent mouseEventWithType:up ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown location:at
                                   modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:g_window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1.0f];
        [NSApp postEvent:e atStart:NO];
    }
    take(4u);
}

static void click(NSEventModifierFlags flags) { click_at(NSMakePoint(200.0, 150.0), flags); }

int main(void) {
    @autoreleasepool {
        start();
        click(0);
        CHECK(g_count == 1u && g_got[0].mods == UI_PRESS_FIRST, "%llu %x", g_count, g_got[0].mods);
        click(NSEventModifierFlagControl);
        CHECK(g_count == 1u && g_got[0].mods == (CTRL | 1u << 16), "%x", g_got[0].mods);
        // macOS keeps a press on the top edge for itself. The next one is not the first because of it.
        click_at(NSMakePoint(200.0, g_window.frame.size.height - 1.0), 0);
        CHECK(g_count == 0u, "%llu", g_count);
        // AppKit doesn't ask a view of the key window about its first press. This window can't be the key one.
        NSEvent *press = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:NSMakePoint(200.0, 150.0)
                                       modifierFlags:0 timestamp:0.0 windowNumber:g_window.windowNumber context:nil
                                         eventNumber:2 clickCount:1 pressure:1.0f];
        [g_window.firstResponder mouseDown:press];
        take(4u);
        CHECK(g_count == 1u && g_got[0].mods == 0u, "%llu %x", g_count, g_got[0].mods);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

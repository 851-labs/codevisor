// A press on the title bar goes to the app, which may have a tab or a button there. macOS moves the window only from
// one that the app hands back. The window is behind all others throughout.
#include "harness.h"
#import <objc/runtime.h>

enum { GOT_MOVE = UI_INBOX_EV_MOVE, GOT_DOWN = UI_INBOX_EV_DOWN };

static int g_drags, g_zooms, g_fills, g_minimizes;

// Counts what macOS is asked to do instead of doing it: the real mouse isn't down.
static void count_calls(SEL sel, int *calls) {
    IMP count = imp_implementationWithBlock(^(id win, id arg) { (void)win; (void)arg; (*calls)++; });
    class_replaceMethod(g_window.class, sel, count, "v@:@");
}

static void post(NSEventType type, CGFloat x, CGFloat below_top, NSInteger clicks) {
    NSPoint at = NSMakePoint(x, g_window.frame.size.height - below_top);
    [NSApp postEvent:[NSEvent mouseEventWithType:type location:at modifierFlags:0
                                       timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:g_window.windowNumber context:nil eventNumber:1 clickCount:clicks
                                        pressure:1.0f] atStart:NO];
}

// Presses, moves 80 points without letting go, and lets go. `free` is the app's answer to the press.
static void drag(CGFloat below_top, bool free) {
    g_drags = 0;
    NSRect was = g_window.frame;
    post(NSEventTypeLeftMouseDown, 200.0, below_top, 1);
    take(GOT_DOWN);
    CHECK(g_count == 1u && g_got[0].a == 200 * 16, "%g: %llu", below_top, g_count);
    if (free) (void)blood_ui_move_window(g_host);
    int moves = 0;
    for (int i = 1; i <= 4; i++) {
        post(NSEventTypeLeftMouseDragged, 200.0 + 20.0 * i, below_top, 1);
        take(GOT_MOVE);
        if (g_count > 0u && g_got[g_count - 1u].a == (200 + 20 * i) * 16) moves++;
    }
    post(NSEventTypeLeftMouseUp, 280.0, below_top, 1);
    take(5u);
    CHECK(moves == 4, "%g: %d", below_top, moves);
    CHECK(NSEqualRects(was, g_window.frame), "%g", below_top);
}

// Chooses what a double click does, only for this process, and gives one.
static void double_click(NSDictionary *chosen) {
    [NSUserDefaults.standardUserDefaults setVolatileDomain:chosen forName:NSArgumentDomain];
    g_drags = g_zooms = g_fills = g_minimizes = 0;
    post(NSEventTypeLeftMouseDown, 200.0, 20.0, 2);
    post(NSEventTypeLeftMouseUp, 200.0, 20.0, 2);
    take(GOT_DOWN);
    CHECK(blood_ui_move_window(g_host) == 1u);
    take(GOT_DOWN);
    CHECK(g_drags == 0);
}

int main(void) {
    @autoreleasepool {
        start();
        count_calls(@selector(performWindowDragWithEvent:), &g_drags);
        count_calls(@selector(performZoom:), &g_zooms);
        count_calls(NSSelectorFromString(@"_zoomFill:"), &g_fills);
        count_calls(@selector(performMiniaturize:), &g_minimizes);
        NSView *content = g_window.contentView.subviews.firstObject;
        CHECK(!content.mouseDownCanMoveWindow, "WindowServer would move the window before the app hears of the press");
        for (CGFloat y = 8.0; y < 52.0; y += 14.0) {
            drag(y, false);
            CHECK(g_drags == 0, "%g: a tab moved the window", y);
            drag(y, true);
            CHECK(g_drags == 1, "%g: empty room didn't move it: %d", y, g_drags);
        }
        drag(80.0, true);
        CHECK(g_drags == 0, "a press under the title bar moved the window");

        // The answer comes too late to drag, but not to zoom.
        post(NSEventTypeLeftMouseDown, 200.0, 20.0, 1);
        post(NSEventTypeLeftMouseUp, 200.0, 20.0, 1);
        take(GOT_DOWN);
        CHECK(blood_ui_move_window(g_host) == 0u && g_drags == 0);
        double_click(@{ @"AppleActionOnDoubleClick": @"Maximize" });
        CHECK(g_zooms == 1 && g_fills == 0 && g_minimizes == 0);
        double_click(@{ @"AppleActionOnDoubleClick": @"Fill" });
        CHECK(g_zooms == 0 && g_fills == 1 && g_minimizes == 0);
        double_click(@{ @"AppleActionOnDoubleClick": @"Minimize" });
        CHECK(g_zooms == 0 && g_fills == 0 && g_minimizes == 1);
        double_click(@{ @"AppleActionOnDoubleClick": @"None", @"AppleMiniaturizeOnDoubleClick": @YES });
        CHECK(g_zooms == 0 && g_fills == 0 && g_minimizes == 0);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

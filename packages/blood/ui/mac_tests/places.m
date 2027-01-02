// Windows open again where the last ones of their kind were. None of them ever shows, and the preferences are in a home
// folder that is made up.
#include "harness.h"
#include <unistd.h>

static uint64_t open_hidden(void) {
    uint64_t host = blood_ui_open(900, 600, NULL, 0, UI_WINDOW_START_HIDDEN);
    CHECK(host);
    return host;
}
// Programs in the background leave places alone, so for this call it isn't one.
static uint64_t remember(uint64_t host, const char *former) {
    unsetenv("MISO_BACKGROUND");
    uint64_t size = blood_ui_remember_place(host, (const uint8_t *)"main", 4u, (const uint8_t *)former, strlen(former));
    setenv("MISO_BACKGROUND", "1", 1);
    return size;
}
static NSWindow *window_of(uint64_t host) { return (__bridge NSWindow *)blood_mac_nswindow(host); }
// A move is kept once the window rests.
static void let_it_rest(uint64_t host) {
    HostEvent some[64];
    NSDate *rested = [NSDate dateWithTimeIntervalSinceNow:0.6];
    while (rested.timeIntervalSinceNow > 0.0) (void)blood_ui_poll(host, 20u, some, 64u);
}

int main(void) {
    char home[] = "/tmp/places.XXXXXX";
    CHECK(mkdtemp(home));
    setenv("CFFIXED_USER_HOME", home, 1);
    setenv("MISO_BACKGROUND", "1", 1);
    @autoreleasepool {
        NSUserDefaults *preferences = NSUserDefaults.standardUserDefaults;
        [preferences removeObjectForKey:@"WindowPlaces"];
        NSRect room = NSScreen.mainScreen.visibleFrame;
        NSRect before = NSMakeRect(NSMinX(room) + 40, NSMinY(room) + 30, 820, 560);
        // The first start after an update of the app finds what AppKit kept for the version before.
        [preferences setObject:[NSString stringWithFormat:@"%g %g %g %g 0 0 1 1 ", before.origin.x, before.origin.y, before.size.width, before.size.height]
                        forKey:@"NSWindow Frame main-AppWindow-1"];
        uint64_t first = open_hidden();
        CHECK(!remember(first, ""), "nothing was kept");
        blood_ui_close(first);
        [preferences removeObjectForKey:@"WindowPlaces"];
        first = open_hidden();
        CHECK(remember(first, "main-AppWindow-1") == (820uLL << 32 | 560u));
        CHECK(NSEqualRects(window_of(first).frame, before), "it is at %s", NSStringFromRect(window_of(first).frame).UTF8String);
        // Another one beside it gets a place of its own.
        uint64_t second = open_hidden();
        NSRect moved = NSOffsetRect(before, 60, 40);
        [window_of(first) setFrame:moved display:NO];
        let_it_rest(first);
        CHECK(remember(second, ""));
        CHECK(NSEqualPoints(window_of(second).frame.origin, NSMakePoint(moved.origin.x + 28, moved.origin.y - 28)),
              "the second is at %s", NSStringFromRect(window_of(second).frame).UTF8String);
        // Keep both saved title bars inside the visible area even on a short display.
        NSRect apart = NSOffsetRect(before, 10, 20);
        [window_of(second) setFrame:apart display:NO];
        CHECK(NSEqualRects(window_of(second).frame, apart), "set to %s", NSStringFromRect(window_of(second).frame).UTF8String);
        // Closing keeps what has not rested yet.
        blood_ui_close(second);
        blood_ui_close(first);
        first = open_hidden();
        CHECK(remember(first, "main-AppWindow-1") && NSEqualRects(window_of(first).frame, moved));
        second = open_hidden();
        CHECK(remember(second, ""));
        CHECK(NSEqualRects(window_of(second).frame, apart), "restored to %s", NSStringFromRect(window_of(second).frame).UTF8String);
        blood_ui_close(second);
        const float grip[] = { 100.0f, 50.0f, 30.0f, 20.0f };
        CHECK(blood_ui_set_grips(first, grip, 4u) && !blood_ui_set_grips(first, grip, 3u));
        NSView *view = window_of(first).contentView.subviews.firstObject;
        for (int inside = 0; inside < 2; inside++) {
            NSPoint at = [view convertPoint:NSMakePoint(inside ? 110 : 90, 60) toView:nil];
            NSEvent *press = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:at modifierFlags:0 timestamp:0
                windowNumber:window_of(first).windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
            CHECK([view shouldDelayWindowOrderingForEvent:press] == (inside == 1));
        }
        blood_ui_close(first);
        [preferences removePersistentDomainForName:NSProcessInfo.processInfo.processName];
        [NSFileManager.defaultManager removeItemAtPath:@(home) error:NULL];
        puts("ok");
    }
    return 0;
}

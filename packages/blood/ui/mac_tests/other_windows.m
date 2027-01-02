// A window that isn't ours, as the developer tools of a web page, closes with Command-W and leaves the keyboard to ours.
#include "harness.h"

static void turn(NSTimeInterval seconds) {
    HostEvent rest[64];
    NSTimeInterval end = NSProcessInfo.processInfo.systemUptime + seconds;
    while (NSProcessInfo.processInfo.systemUptime < end) (void)blood_ui_poll(g_host, 10u, rest, 64u);
}

static bool comes(bool (^what)(void)) {
    for (int i = 0; i < 60 && !what(); i++) turn(0.05);
    return what();
}

static NSWindow *open_other(void) {
    NSWindow *other = [[NSWindow alloc] initWithContentRect:NSMakeRect(80.0, 80.0, 300.0, 200.0)
                                                 styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                                                   backing:NSBackingStoreBuffered defer:NO];
    other.releasedWhenClosed = NO;
    [other makeKeyAndOrderFront:nil];
    CHECK(comes(^bool { return other.isKeyWindow; }), "the other window doesn't get the keyboard");
    return other;
}

int main(void) {
    @autoreleasepool {
        uint64_t app = blood_ui_app_open(0u);
        CHECK(app != 0u);
        g_host = open_window();
        g_window = (__bridge NSWindow *)blood_mac_nswindow(g_host);
        [NSApp activateIgnoringOtherApps:YES];
        CHECK(comes(^bool { return NSApp.isActive && g_window.isKeyWindow; }), "another app keeps the front");

        NSWindow *other = open_other();
        [other orderOut:nil];
        CHECK(comes(^bool { return g_window.isKeyWindow; }), "no window has the keyboard after another one went away");

        other = open_other();
        [NSApp sendEvent:[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                                     modifierFlags:NSEventModifierFlagCommand timestamp:NSProcessInfo.processInfo.systemUptime
                                      windowNumber:other.windowNumber context:nil characters:@"w"
                       charactersIgnoringModifiers:@"w" isARepeat:NO keyCode:kVK_ANSI_W]];
        CHECK(comes(^bool { return !other.isVisible; }), "Command-W leaves the window in front open");
        CHECK(comes(^bool { return g_window.isKeyWindow; }), "no window has the keyboard after Command-W");
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

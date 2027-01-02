// A window that isn't ours, as the developer tools of a web page, closes with Command-W and leaves the keyboard to ours.
#include "harness.h"

static uint64_t g_app;
static int g_chosen;  // How often the app heard of an item in its menu bar.

static void turn(NSTimeInterval seconds) {
    HostEvent some[64];
    NSTimeInterval end = NSProcessInfo.processInfo.systemUptime + seconds;
    while (NSProcessInfo.processInfo.systemUptime < end) {
        for (int k = 0; k < 2; k++) {
            uint64_t n = blood_ui_poll(k ? g_app : g_host, 5u, some, 64u);
            for (uint64_t i = 0u; i < n; i++) if (some[i].kind == UI_INBOX_EV_MENU && some[i].mods == UI_ANSWER_BAR) g_chosen++;
        }
    }
}

// The bar of an app that closes a part of its window with Command-W.
static void put(NSMutableData *wire, uint32_t value, NSUInteger bytes) { [wire appendBytes:&value length:bytes]; }
static void put_text(NSMutableData *wire, const char *text) {
    put(wire, (uint32_t)strlen(text), 2);
    [wire appendBytes:text length:strlen(text)];
}
static void show_bar(void) {
    enum { VERSION = 2, SUBMENU = 3, END = 4, ITEM = 1, ENABLED = 1, HAS_KEY = 4, COMMAND = 8 };
    NSMutableData *wire = [NSMutableData data];
    put(wire, VERSION, 1);
    for (int i = 0; i < 2; i++) {
        put(wire, SUBMENU, 1);
        put_text(wire, i ? "File" : "Lamp");
        put_text(wire, "");
        if (i) {
            put(wire, ITEM, 1);
            put(wire, ENABLED | HAS_KEY, 1);
            put(wire, 1u, 4);
            put_text(wire, "Close Split");
            put(wire, 'w', 4);
            put(wire, COMMAND, 2);
        }
        put(wire, END, 1);
    }
    CHECK(blood_ui_ask(g_host, UI_ASK_BAR, 1u, wire.bytes, wire.length) == 1u);
}

static NSEvent *command_w(NSWindow *window, NSEventType type) {
    return [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand
                           timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil
                          characters:@"w" charactersIgnoringModifiers:@"w" isARepeat:NO keyCode:kVK_ANSI_W];
}
static void press_w(NSWindow *window) {
    [NSApp postEvent:command_w(window, NSEventTypeKeyDown) atStart:NO];
    [NSApp postEvent:command_w(window, NSEventTypeKeyUp) atStart:NO];
    turn(0.3);
}
// As Chromium does: the page has the key first, and the menu gets it once the key is up again.
static void hand_on_w_late(NSWindow *window) {
    NSEvent *down = command_w(window, NSEventTypeKeyDown);
    [NSApp postEvent:command_w(window, NSEventTypeKeyUp) atStart:NO];
    turn(0.1);
    [NSApp.mainMenu performKeyEquivalent:down];
    turn(0.3);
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
        g_app = blood_ui_app_open(0u);
        CHECK(g_app != 0u);
        g_host = open_window();
        g_window = (__bridge NSWindow *)blood_mac_nswindow(g_host);
        [NSApp activateIgnoringOtherApps:YES];
        CHECK(comes(^bool { return NSApp.isActive && g_window.isKeyWindow; }), "another app keeps the front");

        NSWindow *other = open_other();
        [other orderOut:nil];
        CHECK(comes(^bool { return g_window.isKeyWindow; }), "no window has the keyboard after another one went away");

        show_bar();
        for (int late = 0; late < 2; late++) {
            other = open_other();
            if (late) hand_on_w_late(other);
            else press_w(other);
            CHECK(g_chosen == 0, "Command-W closed something in the window behind, late %d", late);
            CHECK(comes(^bool { return !other.isVisible; }), "Command-W leaves the window in front open, late %d", late);
            CHECK(comes(^bool { return g_window.isKeyWindow; }), "no window has the keyboard after Command-W, late %d", late);
        }
        press_w(g_window);
        CHECK(g_chosen == 1, "our own Command-W was heard %d times", g_chosen);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

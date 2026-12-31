// The window's own shortcuts reach its app while a pane has the keyboard, and everything else reaches the pane.
#include "panes.h"

// Says every key it hears of.
static int guest(void) {
    g_host = open_window();
    NSMutableString *heard = [NSMutableString stringWithString:@"-"];
    say(g_host, heard);
    for (;;) @autoreleasepool {
        HostEvent some[64];
        uint64_t n = blood_ui_poll(g_host, 100u, some, 64u);
        for (uint64_t i = 0u; i < n; i++) {
            HostEvent ev = some[i];
            if (ev.kind == GOT_QUIT) { blood_ui_close(g_host); return 0; }
            if (ev.kind == GOT_KEY) [heard appendFormat:@" k%u:%x", ev.mods, (unsigned)ev.a];
            if (ev.kind == GOT_TEXT) [heard appendFormat:@" t%c", (char)ev.b];
            if (ev.kind == UI_EV_KEY_UP) [heard appendFormat:@" u%x", (unsigned)ev.a];
        }
        if (n) say(g_host, heard);
    }
}

static NSMutableString *g_own;

// Presses and lets go of a key, and adds what the window's app was told.
static void tap(NSString *text, uint16_t code, uint32_t mods) {
    [NSApp postEvent:key_event(NSEventTypeKeyDown, text, code, mods) atStart:NO];
    [NSApp postEvent:key_event(NSEventTypeKeyUp, text, code, mods) atStart:NO];
    HostEvent some[64];
    for (int i = 0; i < 4; i++) {
        uint64_t n = blood_ui_poll(g_host, 5u, some, 64u);
        for (uint64_t k = 0u; k < n; k++) {
            if (some[k].kind == GOT_KEY) [g_own appendFormat:@" k%u:%x", some[k].mods, (unsigned)some[k].a];
            if (some[k].kind == GOT_TEXT) [g_own appendFormat:@" t%c", (char)some[k].b];
            if (some[k].kind == UI_EV_KEY_UP) [g_own appendFormat:@" u%x", (unsigned)some[k].a];
        }
    }
}

int main(int argc, char **argv) {
    (void)argv;
    @autoreleasepool {
        if (argc > 1) return guest();
        start();
        g_own = [NSMutableString string];
        uint64_t pane = start_sized(g_host, 1u, 200u, 200u, "guest");
        CHECK(pane != 0u);
        expect_title(pane, @"-");
        CHECK(blood_mac_pane_place(pane, 0, 0, 200u, 200u, 1u) == 1u);
        CHECK(blood_mac_pane_focus(g_host, pane) == 1u);

        // Without shortcuts of the window's own, the pane gets them all.
        tap(@"j", kVK_ANSI_J, CMD);
        expect_title(pane, @"- k1:6a u6a");
        CHECK(g_own.length == 0u, "%s", g_own.UTF8String);

        const PaneKey keys[] = { { CMD, 'j' }, { CTRL | OPT, 'k' }, { OPT, 'h' }, { SHIFT, 0xF700u } };
        CHECK(blood_mac_pane_keys(g_host, keys, 4u) == 1u);
        CHECK(blood_mac_pane_keys(g_host, NULL, 1u) == 0u);
        CHECK(blood_mac_pane_keys(g_host, keys, 1u << 20) == 0u);
        tap(@"j", kVK_ANSI_J, CMD);
        tap(@"k", kVK_ANSI_K, CTRL | OPT);
        tap(@"h", kVK_ANSI_H, OPT);
        tap(@"\uF700", kVK_UpArrow, SHIFT);
        CHECK([g_own isEqualToString:@" k1:6a u6a k12:6b u6b k4:68 u68 k2:f700 uf700"], "%s", g_own.UTF8String);

        // Other modifiers are another shortcut. What is typed right after one is the pane's.
        [g_own setString:@""];
        tap(@"J", kVK_ANSI_J, CMD | SHIFT);
        tap(@"j", kVK_ANSI_J, 0u);
        expect_title(pane, @"- k1:6a u6a k3:6a u6a tj u6a");
        CHECK(g_own.length == 0u, "%s", g_own.UTF8String);

        // The release goes where the press went, also when the keyboard moves in between.
        [NSApp postEvent:key_event(NSEventTypeKeyDown, @"\r", kVK_Return, 0u) atStart:NO];
        CHECK(blood_mac_pane_focus(g_host, 0u) == 1u);
        take(GOT_KEY);
        CHECK(g_count == 1u);
        CHECK(blood_mac_pane_focus(g_host, pane) == 1u);
        [NSApp postEvent:key_event(NSEventTypeKeyUp, @"\r", kVK_Return, 0u) atStart:NO];
        take(UI_EV_KEY_UP);
        CHECK(g_count == 1u);

        CHECK(blood_mac_pane_keys(g_host, NULL, 0u) == 1u);
        tap(@"j", kVK_ANSI_J, CMD);
        expect_title(pane, @"- k1:6a u6a k3:6a u6a tj u6a k1:6a u6a");
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

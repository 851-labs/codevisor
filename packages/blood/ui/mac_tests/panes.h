// For the programs that test an app in a pane. The program starts itself again as that app, which says what it was told
// in the title of its window.
#pragma once
#include "harness.h"
#include <mach-o/dyld.h>
#include <signal.h>

uint64_t blood_mac_pane_start(uint64_t host, uint64_t slot, uint64_t w, uint64_t h, const uint8_t *program, uint64_t program_len, const uint8_t *args, uint64_t args_len);
uint64_t blood_mac_pane_place(uint64_t pane, int64_t x, int64_t y, uint64_t w, uint64_t h, uint64_t shown);
uint64_t blood_mac_pane_focus(uint64_t host, uint64_t pane);
uint64_t blood_mac_pane_focused(uint64_t host);
uint64_t blood_mac_pane_keys(uint64_t host, const PaneKey *keys, uint64_t count);
uint64_t blood_mac_pane_own(uint64_t host, const PaneArea *areas, uint64_t count);
uint64_t blood_mac_pane_picture(uint64_t pane);
uint64_t blood_mac_pane_over(uint64_t pane);
uint64_t blood_mac_pane_title(uint64_t pane, uint8_t *out, uint64_t cap);
uint64_t blood_mac_pane_ask_close(uint64_t pane);
uint64_t blood_mac_pane_drop(uint64_t pane);
uint64_t blood_ui_private_board(const uint8_t *type, uint64_t type_len, const uint8_t *bytes, uint64_t len, uint64_t more);

static HostEvent g_told[64];  // What the window's own app got since `told` was last reset.
static uint64_t g_told_n;

// Opens the window, with a clipboard of its own that the apps in its panes share. The person's stays as it is.
__attribute__((unused)) static void start_with_board(void) {
    uint8_t nothing = 0u;
    CHECK(blood_ui_private_board((const uint8_t *)"public.data", 11u, &nothing, 1u, 0u) == 1u);
    start();
}
__attribute__((unused)) static void end_with_board(void) {
    blood_ui_close(g_host);
    (void)blood_ui_private_board(NULL, 0u, NULL, 0u, 0u);
    puts("ok");
}

__attribute__((unused)) static const char *program(void) {
    static char path[4096];
    uint32_t cap = sizeof path;
    CHECK(_NSGetExecutablePath(path, &cap) == 0);
    return path;
}

// Starts this program as `name`, in a pane that has no place yet, or gives 0.
__attribute__((unused)) static uint64_t start_sized(uint64_t host, uint64_t slot, uint64_t w, uint64_t h, const char *name) {
    return blood_mac_pane_start(host, slot, w, h, (const uint8_t *)program(), strlen(program()), (const uint8_t *)name, strlen(name) + 1u);
}

// Starts this program as `name`, in a pane at `x`.
__attribute__((unused)) static uint64_t start_pane(uint64_t slot, const char *name, int64_t x) {
    uint64_t pane = start_sized(g_host, slot, 200u, 300u, name);
    CHECK(pane != 0u);
    CHECK(blood_mac_pane_place(pane, x, 0, 200u, 300u, 1u) == 1u);
    return pane;
}

static void turn(void) {
    HostEvent some[64];
    uint64_t n = blood_ui_poll(g_host, 5u, some, 64u);
    for (uint64_t i = 0u; i < n && g_told_n < 64u; i++) g_told[g_told_n++] = some[i];
}

__attribute__((unused)) static NSString *title_of(uint64_t pane) {
    uint8_t text[256];
    uint64_t n = blood_mac_pane_title(pane, text, sizeof text);
    return [[NSString alloc] initWithBytes:text length:n encoding:NSUTF8StringEncoding];
}

// Lets everything go on until `done`, or fails.
static bool wait_for(bool (^done)(void), double seconds) {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while (!done()) {
        if (end.timeIntervalSinceNow < 0) return false;
        @autoreleasepool { turn(); }
    }
    return true;
}
__attribute__((unused)) static bool until(bool (^done)(void)) { return wait_for(done, 5); }

#define SAYS(pane, text) CHECK(until(^bool { return [title_of(pane) isEqualToString:text]; }), "%s", title_of(pane).UTF8String)

__attribute__((unused)) static void say(uint64_t host, NSString *text) {
    (void)blood_ui_set_title(host, (const uint8_t *)text.UTF8String, strlen(text.UTF8String));
}

// Waits until the app in a pane calls itself this.
__attribute__((unused)) static void expect_title(uint64_t pane, NSString *title) {
    bool same = wait_for(^{ return (bool)[title_of(pane) isEqualToString:title]; }, 10.0);
    CHECK(same, "\"%s\" and not \"%s\"", title_of(pane).UTF8String, title.UTF8String);
}

__attribute__((unused)) static NSString *text_of(const uint8_t *bytes, uint64_t n) {
    return [[NSString alloc] initWithBytes:bytes length:n encoding:NSUTF8StringEncoding];
}

// An app that says what it hears: k a key, t typed text, u a key let go of, d and l a button, m the pointer, s a
// scroll, c a commit, p marked text, f the keyboard, b that it lost it. A typed 0 makes it forget
// that. Each size gets a frame.
__attribute__((unused)) static int echo_app(void) {
    g_host = open_window();
    CHECK(g_host != 0u);
    NSMutableString *heard = [NSMutableString stringWithString:@"-"];
    say(g_host, heard);
    (void)blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, 0u);
    for (;;) @autoreleasepool {
        HostEvent some[64];
        uint64_t n = blood_ui_poll(g_host, 1000u, some, 64u);
        NSUInteger was = heard.length;
        bool draws = false;
        for (uint64_t i = 0u; i < n; i++) {
            HostEvent ev = some[i];
            int x = ev.a / 16, y = ev.b / 16;
            uint8_t text[4096];
            switch (ev.kind) {
                case GOT_QUIT: blood_ui_close(g_host); return 0;
                case GOT_KEY: [heard appendFormat:@" k%u:%x", ev.mods, (unsigned)ev.a]; break;
                case GOT_TEXT:
                    if (ev.b == '0') [heard setString:@"-"];
                    else [heard appendFormat:@" t%c", (char)ev.b];
                    break;
                case UI_EV_KEY_UP: [heard appendFormat:@" u%x", (unsigned)ev.a]; break;
                case 2u: draws = true; break;
                case 3u: [heard appendFormat:@" m%d,%d", x, y]; break;
                case 4u: [heard appendFormat:@" d%d,%d", x, y]; break;
                case 5u: [heard appendFormat:@" l%d,%d", x, y]; break;
                case 6u: [heard appendFormat:@" s%d", y]; break;
                case UI_EV_FOCUS: [heard appendString:@" f"]; break;
                case UI_EV_BLUR: [heard appendString:@" b"]; break;
                case UI_EV_COMMIT: {
                    uint8_t *all = malloc((size_t)ev.a + 1u);
                    uint64_t got = blood_ui_ime_commit(g_host, all, (uint64_t)ev.a + 1u);
                    if (got > 20u) [heard appendFormat:@" c#%llu", got];
                    else [heard appendFormat:@" c%@", text_of(all, got)];
                    free(all);
                    break;
                }
                case UI_EV_PREEDIT: [heard appendFormat:@" p%@", text_of(text, ev.mods ? blood_ui_ime_preedit(g_host, text, sizeof text) : 0u)]; break;
                default: break;
            }
        }
        if (draws) (void)blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, 0u);
        if (heard.length != was) say(g_host, heard);
    }
}

// Draws the window with the pictures of the slots up to `slots`, side by side in squares of 200 points.
__attribute__((unused)) static void draw_panes(uint32_t slots) {
    ImageInst all[4] = { 0 };
    for (uint32_t i = 0u; i < slots && i < 4u; i++) {
        all[i].rect = (typeof(all[i].rect)){ (float)i * 200.0f, 0.0f, 200.0f, 200.0f };
        all[i].uv = (typeof(all[i].uv)){ 0.0f, 0.0f, 1.0f, 1.0f };
        all[i].tint = (typeof(all[i].tint)){ 1, 1, 1, 1 };
        all[i].image = 0x80000000u | (i + 1u);
    }
    (void)blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, all, slots, NULL, 0u, 0u);
}

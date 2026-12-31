// For the programs that mac_program_tests.blood builds and runs: a real window behind all others, and real
// NSEvents that go through the shell's own pump.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#include <stdio.h>
#include <stdlib.h>
#include "ui_abi.h"
#include "ui_host_abi.h"
#include "ui_inbox.h"
#include "host_numbers_mac.h"

#define CHECK(what, ...) do { if (!(what)) { \
    fprintf(stderr, "%s:%d: %s: ", __FILE__, __LINE__, #what); \
    fprintf(stderr, "" __VA_ARGS__); fputc('\n', stderr); exit(1); } } while (0)

enum { CMD = UI_MOD_CMD, SHIFT = UI_MOD_SHIFT, OPT = UI_MOD_OPT, CTRL = UI_MOD_CTRL, FN = 16u };
enum { GOT_KEY = UI_INBOX_EV_KEY, GOT_TEXT = UI_INBOX_EV_TEXT, GOT_QUIT = UI_INBOX_EV_QUIT };

static uint64_t g_host;
static NSWindow *g_window;
static HostEvent g_got[64];
static uint64_t g_count;

void *blood_mac_nswindow(uint64_t host);

// A window as the apps have it: content up to the top edge.
static uint64_t open_window(void) {
    uint64_t kind = UI_WINDOW_STANDARD | UI_WINDOW_UNIFIED_TOOLBAR;
    uint64_t host = blood_ui_open(400u, 300u, (const uint8_t *)"Test", 4u, kind);
    CHECK(host != 0u);
    return host;
}

__attribute__((unused)) static void start(void) {
    setenv("MISO_BACKGROUND", "1", 1);
    g_host = open_window();
    g_window = (__bridge NSWindow *)blood_mac_nswindow(g_host);
    CHECK(g_window != nil);
    HostEvent rest[64];
    for (int i = 0; i < 5; i++) (void)blood_ui_poll(g_host, 10u, rest, 64u);
}

// Lets the shell handle what was posted, and keeps the events of one kind that it told the app.
static void take(uint32_t kind) {
    HostEvent some[64];
    g_count = 0u;
    for (int i = 0; i < 3; i++) {
        uint64_t n = blood_ui_poll(g_host, 5u, some, 64u);
        for (uint64_t k = 0u; k < n && g_count < 64u; k++) if (some[k].kind == kind) g_got[g_count++] = some[k];
    }
}

static NSEvent *key_event(NSEventType type, NSString *text, uint16_t code, uint32_t mods) {
    NSEventModifierFlags flags = ((mods & CMD) ? NSEventModifierFlagCommand : 0)
        | ((mods & SHIFT) ? NSEventModifierFlagShift : 0) | ((mods & OPT) ? NSEventModifierFlagOption : 0)
        | ((mods & CTRL) ? NSEventModifierFlagControl : 0) | ((mods & FN) ? NSEventModifierFlagFunction : 0);
    return [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:flags
                           timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:g_window.windowNumber
                             context:nil characters:text charactersIgnoringModifiers:text isARepeat:NO keyCode:code];
}

// Presses a key and keeps what the app was told.
__attribute__((unused)) static void press(NSString *text, uint16_t code, uint32_t mods) {
    [NSApp postEvent:key_event(NSEventTypeKeyDown, text, code, mods) atStart:NO];
    take(GOT_KEY);
}

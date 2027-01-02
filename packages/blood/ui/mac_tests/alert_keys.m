// Which button of an alert Return and Escape press.
#include "harness.h"
#import <objc/runtime.h>

enum { NORMAL, CANCEL, DESTRUCTIVE };

static uint8_t g_wire[256];
static uint64_t g_size;
static uint32_t g_token;

static void put(uint32_t value, int bytes) {
    for (int i = 0; i < bytes; i++) g_wire[g_size++] = (uint8_t)(value >> (8 * i));
}
static void put_text(const char *text) {
    put((uint32_t)strlen(text), 4);
    for (; *text; text++) put((uint8_t)*text, 1);
}

// The window of the test never has the keyboard, and AppKit gives Return only to the alert of one that does.
static BOOL has_keyboard(id self, SEL command) { (void)self; (void)command; return YES; }

// The number of the button that the key presses in an alert with these buttons, or 0.
static int pressed(const int *roles, int count, NSString *text, uint16_t code) {
    g_size = 0u;
    put(0u, 1);
    put_text("Title");
    put_text("Text");
    for (int i = 0; i < count; i++) { put((uint32_t)roles[i], 1); put_text("Button"); }
    CHECK(blood_ui_ask(g_host, UI_ASK_ALERT, ++g_token, g_wire, g_size) == 1u);
    take(UI_INBOX_EV_MENU);
    NSWindow *sheet = g_window.attachedSheet;
    CHECK(sheet != nil);
    [sheet becomeKeyWindow];
    take(UI_INBOX_EV_MENU);
    NSEvent *key = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0
                                   timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:sheet.windowNumber
                                     context:nil characters:text charactersIgnoringModifiers:text isARepeat:NO keyCode:code];
    [NSApp postEvent:key atStart:NO];
    for (int i = 0; i < 100; i++) {
        take(UI_INBOX_EV_MENU);
        for (uint64_t k = 0u; k < g_count; k++) {
            if (g_got[k].b == (int32_t)g_token && g_got[k].a > 0) {
                while (g_window.attachedSheet) take(UI_INBOX_EV_MENU);
                return g_got[k].a;
            }
        }
    }
    [g_window endSheet:sheet];
    while (g_window.attachedSheet) take(UI_INBOX_EV_MENU);
    return 0;
}

static void check(const int *roles, int count, int on_return, int on_escape) {
    int got = pressed(roles, count, @"\r", kVK_Return);
    CHECK(got == on_return, "Return pressed %d", got);
    got = pressed(roles, count, @"\033", kVK_Escape);
    CHECK(got == on_escape, "Escape pressed %d", got);
}

int main(void) {
    @autoreleasepool {
        start();
        class_replaceMethod(NSPanel.class, @selector(isKeyWindow), (IMP)has_keyboard, "c@:");
        check((int[]){ NORMAL, NORMAL, CANCEL }, 3, 1, 3);
        check((int[]){ NORMAL, DESTRUCTIVE, CANCEL }, 3, 1, 3);
        check((int[]){ DESTRUCTIVE, CANCEL }, 2, 2, 2);
        check((int[]){ CANCEL, DESTRUCTIVE }, 2, 1, 1);
        check((int[]){ CANCEL }, 1, 1, 1);
        check((int[]){ DESTRUCTIVE }, 1, 0, 0);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

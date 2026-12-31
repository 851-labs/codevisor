// Input methods hear of modifier keys from AppKit, as when a tap on Shift switches from Chinese to Latin letters.
#include "harness.h"
#import <objc/runtime.h>

enum { GOT_MODS = UI_EV_MODS };

static int g_routed;

static void press_modifier(NSEventModifierFlags flags) {
    [NSApp postEvent:[NSEvent keyEventWithType:NSEventTypeFlagsChanged location:NSZeroPoint modifierFlags:flags
                                     timestamp:NSProcessInfo.processInfo.systemUptime
                                  windowNumber:g_window.windowNumber context:nil characters:@""
                   charactersIgnoringModifiers:@"" isARepeat:NO keyCode:kVK_Shift] atStart:NO];
    take(GOT_MODS);
}

int main(void) {
    @autoreleasepool {
        start();
        Method send = class_getInstanceMethod(NSApplication.class, @selector(sendEvent:));
        void (*original)(id, SEL, NSEvent *) = (void (*)(id, SEL, NSEvent *))method_getImplementation(send);
        method_setImplementation(send, imp_implementationWithBlock(^(id app, NSEvent *e) {
            if (e.type == NSEventTypeFlagsChanged) g_routed++;
            original(app, @selector(sendEvent:), e);
        }));
        press_modifier(NSEventModifierFlagShift);
        CHECK(g_routed == 1 && g_count == 1u && g_got[0].mods == SHIFT, "%d %llu", g_routed, g_count);
        press_modifier(0);
        CHECK(g_routed == 2 && g_count == 1u && g_got[0].mods == 0u, "%d %llu", g_routed, g_count);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

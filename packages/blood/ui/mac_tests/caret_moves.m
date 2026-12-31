// An input method hears that the caret is somewhere else, so its candidates follow.
#include "harness.h"
#import <objc/runtime.h>

static int g_told;
static void told(id self, SEL _cmd) { (void)self; (void)_cmd; g_told++; }

static int after(void (^change)(void)) {
    g_told = 0;
    change();
    take(0u);
    return g_told;
}

static void set_caret(float y, uint32_t at, uint32_t active) {
    UiImeCursor caret = { .x = 20.0f, .y = y, .w = 1.0f, .h = 16.0f, .sel_start = at, .sel_end = at, .active = active };
    CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
}

int main(void) {
    @autoreleasepool {
        start();
        class_replaceMethod(NSTextInputContext.class, @selector(invalidateCharacterCoordinates), (IMP)told, "v@:");
        NSRect frame = g_window.frame;
        void (^move)(void) = ^{ [g_window setFrameOrigin:NSMakePoint(frame.origin.x + 10.0, frame.origin.y)]; };
        void (^resize)(void) = ^{ [g_window setContentSize:NSMakeSize(420.0, 320.0)]; };

        // Nothing has the caret.
        CHECK(after(move) == 0);
        [g_window setFrame:frame display:NO];
        set_caret(50.0f, 0u, 1u);
        CHECK(after(^{ set_caret(50.0f, 0u, 1u); }) == 0);
        CHECK(after(^{ set_caret(30.0f, 0u, 1u); }) == 1, "%d", g_told);  // As when the text scrolls.
        CHECK(after(move) >= 1);
        CHECK(after(resize) >= 1);
        CHECK(after(^{ CHECK(blood_ui_set_ui_scale(g_host, 1200u) == 1u); }) >= 1);
        CHECK(after(^{ set_caret(0.0f, 0u, 0u); }) == 0);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

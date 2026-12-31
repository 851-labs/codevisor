// The pointer hides until it moves when a key goes to an editor, and only then.
#include "harness.h"
#import <objc/runtime.h>

static int g_hidden;

static int hidden_by(NSString *text, uint16_t code, uint32_t mods) {
    g_hidden = 0;
    press(text, code, mods);
    return g_hidden;
}

int main(void) {
    @autoreleasepool {
        start();
        // It may not really hide on the person's screen.
        Method hide = class_getClassMethod(NSCursor.class, @selector(setHiddenUntilMouseMoves:));
        method_setImplementation(hide, imp_implementationWithBlock(^(id cursor, BOOL on) { (void)cursor; g_hidden += on; }));

        CHECK(hidden_by(@"a", kVK_ANSI_A, 0) == 0);
        CHECK(hidden_by(@"\uF701", kVK_DownArrow, FN) == 0);
        UiImeCursor caret = { .w = 1.0f, .h = 16.0f, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
        CHECK(hidden_by(@"a", kVK_ANSI_A, 0) == 1);
        CHECK(hidden_by(@"\uF701", kVK_DownArrow, FN) == 1);
        CHECK(hidden_by(@"\r", kVK_Return, 0) == 1);
        CHECK(hidden_by(@"y", kVK_ANSI_Y, CMD) == 0);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

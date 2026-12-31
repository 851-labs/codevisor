// Which items of the Edit menu are on.
#include "harness.h"

static bool on(SEL action) {
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:@"" action:action keyEquivalent:@""];
    return [(id<NSMenuItemValidation>)g_window.firstResponder validateMenuItem:item];
}

int main(void) {
    @autoreleasepool {
        start();
        CHECK(!on(@selector(undo:)) && !on(@selector(redo:)) && !on(@selector(cut:)));
        for (uint32_t steps = 0u; steps < 4u; steps++) {
            UiImeCursor caret = { .w = 1.0f, .h = 16.0f, .active = 1u | steps << 1 };
            CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
            CHECK(on(@selector(undo:)) == ((steps & 1u) != 0u), "%u", steps);
            CHECK(on(@selector(redo:)) == ((steps & 2u) != 0u), "%u", steps);
            CHECK(!on(@selector(cut:)) && on(@selector(selectAll:)));
        }
        UiImeCursor chosen = { .w = 1.0f, .h = 16.0f, .sel_end = 2u, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &chosen, 1u) == 1u);
        CHECK(on(@selector(cut:)) && on(@selector(copy:)));
        chosen.active = 1u | 8u;  // ui.IME_READ_ONLY
        CHECK(blood_ui_set_ime_cursor(g_host, &chosen, 1u) == 1u);
        CHECK(!on(@selector(cut:)) && on(@selector(copy:)) && on(@selector(selectAll:)));
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

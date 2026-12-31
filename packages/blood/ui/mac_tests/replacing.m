// Dictation and assistive apps replace a part of the text: they select it and then type. While the app is too busy to
// take events, there may be no room for both, and then neither may arrive.
#include "harness.h"

enum { GOT_SELECT = UI_EV_SELECT, GOT_COMMIT = UI_EV_COMMIT, FULL = 255 };

int main(void) {
    @autoreleasepool {
        start();
        NSView<UiTextGeometry, NSTextInputClient> *view = (id)g_window.firstResponder;
        UiImeCursor caret = { .w = 1.0f, .h = 16.0f, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
        UiTextSpot spots[3] = { { 0u, 0.0f, 0.0f }, { 1u, 8.0f, 0.0f }, { 2u, 16.0f, 0.0f } };
        CHECK(blood_ui_set_text_spots(g_host, spots, 3u) == 1u);
        take(GOT_SELECT);
        NSRange word = NSMakeRange(0, 2), none = NSMakeRange(NSNotFound, 0);

        [view replaceText:word with:@"x"];
        [view insertText:@"y" replacementRange:word];
        HostEvent got[256];
        CHECK(blood_ui_poll(g_host, 5u, got, 256u) == 4u);
        for (int i = 0; i < 4; i += 2) {
            CHECK(got[i].kind == GOT_SELECT && got[i].a == 0 && got[i].b == 2 && got[i + 1].kind == GOT_COMMIT);
        }

        // Room for one more event.
        for (int i = 0; i < FULL - 1; i++) [view selectText:NSMakeRange(1, 0)];
        [view replaceText:word with:@"x"];
        [view replaceText:word with:@""];
        [view insertText:@"y" replacementRange:word];
        [view insertText:@"" replacementRange:word];
        [view setMarkedText:@"k" selectedRange:NSMakeRange(1, 0) replacementRange:word];
        uint64_t n = blood_ui_poll(g_host, 5u, got, 256u);
        CHECK(n == FULL - 1u, "%llu", n);
        for (uint64_t i = 0u; i < n; i++) CHECK(got[i].kind == GOT_SELECT && got[i].a == 1 && got[i].b == 1);

        [view setMarkedText:@"k" selectedRange:NSMakeRange(1, 0) replacementRange:word];
        n = blood_ui_poll(g_host, 5u, got, 256u);
        CHECK(n == 2u && got[0].kind == GOT_SELECT && got[0].b == 2 && got[1].kind == UI_EV_PREEDIT, "%llu", n);
        [view unmarkText];
        (void)blood_ui_poll(g_host, 5u, got, 256u);

        // Typing at the caret needs no more than one.
        for (int i = 0; i < FULL - 1; i++) [view selectText:NSMakeRange(1, 0)];
        [view insertText:@"z" replacementRange:none];
        n = blood_ui_poll(g_host, 5u, got, 256u);
        CHECK(n == FULL && got[FULL - 1].kind == GOT_COMMIT);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

// An input method asks where letters are, also of the text it is composing, to put its candidates there. The text
// is "ab cd", wrapped behind the space, and "ni" is being composed at its end.
#include "harness.h"

enum { WIDE = 8, LINE = 20 };

static NSView<NSTextInputClient> *g_view;

static void expect(NSRange asked, NSRange seen, NSRect place) {
    NSRange actual = NSMakeRange(NSNotFound, 0);
    NSRect on_screen = [g_view firstRectForCharacterRange:asked actualRange:&actual];
    NSRect got = [g_view convertRect:[g_window convertRectFromScreen:on_screen] fromView:nil];
    CHECK(NSEqualRanges(actual, seen) && NSEqualRects(got, place), "%s: %s of %s, not %s of %s",
          NSStringFromRange(asked).UTF8String, NSStringFromRect(got).UTF8String, NSStringFromRange(actual).UTF8String,
          NSStringFromRect(place).UTF8String, NSStringFromRange(seen).UTF8String);
}

int main(void) {
    @autoreleasepool {
        start();
        g_view = (id)g_window.firstResponder;
        // The caret is where the marked text starts, behind "cd".
        float x = 50.0f + 2 * WIDE, y = 40.0f + LINE;
        UiImeCursor caret = { .x = x, .y = y, .w = 1.0f, .h = LINE, .sel_start = 5u, .sel_end = 5u, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
        NSRange none = NSMakeRange(NSNotFound, 0);
        [g_view setMarkedText:@"ni" selectedRange:NSMakeRange(2, 0) replacementRange:none];
        UiTextSpot spots[9];
        for (uint32_t i = 0u; i < 4u; i++) spots[i] = (UiTextSpot){ i, (float)(i * WIDE) + 50.0f - x, 40.0f - y };
        for (uint32_t i = 0u; i < 5u; i++) spots[4u + i] = (UiTextSpot){ 3u + i, (float)(i * WIDE) + 50.0f - x, 0.0f };
        CHECK(blood_ui_set_text_spots(g_host, spots, 9u) == 1u);

        NSRange marked = g_view.markedRange;
        CHECK(NSEqualRanges(marked, NSMakeRange(5, 2)));
        expect(marked, marked, NSMakeRect(66, 60, 16, 20));
        expect(NSMakeRange(6, 1), NSMakeRange(6, 1), NSMakeRect(74, 60, 8, 20));
        expect(NSMakeRange(7, 0), NSMakeRange(7, 0), NSMakeRect(82, 60, 1, 20));
        // Only what is on the first line of the range.
        expect(NSMakeRange(1, 6), NSMakeRange(1, 2), NSMakeRect(58, 40, 16, 20));
        // The place where the line wraps belongs to the next one.
        expect(NSMakeRange(3, 2), NSMakeRange(3, 2), NSMakeRect(50, 60, 16, 20));
        expect(NSMakeRange(2, 1), NSMakeRange(2, 1), NSMakeRect(66, 40, 8, 20));
        // A place that isn't in the picture yet: the caret.
        expect(NSMakeRange(9, 0), NSMakeRange(9, 0), NSMakeRect(66, 60, 1, 20));
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

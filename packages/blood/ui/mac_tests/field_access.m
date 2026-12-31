// An assistive app reads where the letters of a field of one line are, selects in it and changes it.
#include "harness.h"

static NSAccessibilityElement *field(uint8_t role, const char *value) {
    char text[64];
    int all = snprintf(text, sizeof text, "Name%s", value);
    UiA11yNode node = { .id = 7u, .x = 40.0f, .y = 60.0f, .w = 200.0f, .h = 24.0f, .label_len = 4u,
                        .value_at = 4u, .value_len = (uint32_t)all - 4u, .role = role };
    CHECK(blood_ui_a11y_update(g_host, &node, 1u, NULL, 0u, (const uint8_t *)text, (uint64_t)all, 7u, 1u) == 1u);
    for (id child in [(NSView *)g_window.firstResponder accessibilityChildren]) {
        if ([[child accessibilityLabel] isEqual:@"Name"]) return child;
    }
    CHECK(false, "no field");
    return nil;
}

int main(void) {
    @autoreleasepool {
        start();
        NSView *view = (NSView *)g_window.firstResponder;
        // "plum" with its caret at the end, 10 points a letter.
        UiImeCursor caret = { .x = 90.0f, .y = 64.0f, .w = 1.5f, .h = 16.0f, .sel_start = 4u, .sel_end = 4u, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
        UiTextSpot spots[5];
        for (uint32_t i = 0u; i < 5u; i++) spots[i] = (UiTextSpot){ i, (float)i * 10.0f - 40.0f, 0.0f };
        CHECK(blood_ui_set_text_spots(g_host, spots, 5u) == 1u);

        NSAccessibilityElement *name = field(UI_A11Y_ROLE_TEXT_FIELD, "plum");
        NSRect r = [name accessibilityFrameForRange:NSMakeRange(1, 2)];
        NSRect got = [view convertRect:[g_window convertRectFromScreen:r] fromView:nil];
        CHECK(NSEqualRects(got, NSMakeRect(60, 64, 20, 16)), "%s", NSStringFromRect(got).UTF8String);
        NSRange at = [name accessibilityRangeForPosition:NSMakePoint(NSMidX(r) + 5, NSMidY(r))];
        CHECK(NSEqualRanges(at, NSMakeRange(2, 1)), "%s", NSStringFromRange(at).UTF8String);

        [name setAccessibilitySelectedTextRange:NSMakeRange(1, 2)];
        take(UI_EV_SELECT);
        CHECK(g_count == 1u && g_got[0].a == 1 && g_got[0].b == 3);
        [name setAccessibilityValue:@"pear"];
        take(UI_EV_SELECT);
        CHECK(g_count == 1u && g_got[0].a == 0 && g_got[0].b == 4);
        [name setAccessibilityValue:@"pear"];
        take(UI_EV_COMMIT);
        CHECK(g_count == 1u);

        // A secret can be set too, but says nothing about its letters.
        CHECK(blood_ui_set_text_spots(g_host, NULL, 0u) == 1u);
        NSAccessibilityElement *secret = field(UI_A11Y_ROLE_SECRET_FIELD, "****");
        CHECK(NSIsEmptyRect([secret accessibilityFrameForRange:NSMakeRange(1, 2)]));
        [secret setAccessibilityValue:@"pear"];
        take(UI_EV_SELECT);
        CHECK(g_count == 1u && g_got[0].a == 0 && g_got[0].b == 4);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

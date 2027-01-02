// Control keys while an input method composes, as when Japanese input turns the text into katakana with Control-K.
#include "harness.h"
#import <objc/runtime.h>

static int g_asked;

// Stand in for an input method without changing the keyboard layout of the Mac.
@interface NSView (Harness) @end
@implementation NSView (Harness)
- (void)take:(NSArray<NSEvent *> *)events {
    g_asked++;
    id<NSTextInputClient> client = (id)self;
    NSRange all = NSMakeRange(NSNotFound, 0);
    if (events.firstObject.keyCode == kVK_ANSI_K) [client setMarkedText:@"カ" selectedRange:NSMakeRange(1, 0) replacementRange:all];
    else if (events.firstObject.keyCode == kVK_Return) {
        if (client.hasMarkedText) [client insertText:@"한" replacementRange:all];
        [client doCommandBySelector:@selector(insertNewline:)];
    } else if (events.firstObject.keyCode == kVK_DownArrow) [client insertText:@"\037" replacementRange:all];
    else [client doCommandBySelector:@selector(moveToBeginningOfParagraph:)];
}
@end

int main(void) {
    @autoreleasepool {
        start();
        NSView<NSTextInputClient> *view = (id)g_window.firstResponder;
        CHECK([view conformsToProtocol:@protocol(NSTextInputClient)]);
        method_setImplementation(class_getInstanceMethod(view.class, @selector(interpretKeyEvents:)),
                                 [NSView instanceMethodForSelector:@selector(take:)]);
        UiImeCursor caret = { .w = 1.0f, .h = 16.0f, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);

        press(@"e", kVK_ANSI_E, CTRL);
        CHECK(g_asked == 1 && g_count == 1u && g_got[0].a == 'e' && g_got[0].mods == CTRL);
        g_asked = 0;

        [view setMarkedText:@"か" selectedRange:NSMakeRange(1, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
        take(GOT_KEY);
        press(@"k", kVK_ANSI_K, CTRL);
        CHECK(g_asked == 1 && g_count == 0u, "%d %llu", g_asked, g_count);
        uint8_t text[16] = { 0 };
        CHECK(blood_ui_ime_preedit(g_host, text, sizeof text) == 3u && strcmp((char *)text, "カ") == 0);

        // An arrow that comes back as its old character isn't text, and what is being composed stays.
        take(GOT_KEY);
        press(@"\uF701", kVK_DownArrow, 0);
        CHECK(g_count == 0u, "%llu", g_count);
        CHECK(blood_ui_ime_commit(g_host, text, sizeof text) == 0u);
        CHECK(blood_ui_ime_preedit(g_host, text, sizeof text) == 3u && strcmp((char *)text, "カ") == 0);

        // What the input method has no use for still arrives.
        press(@"a", kVK_ANSI_A, CTRL);
        CHECK(g_asked == 3 && g_count == 1u && g_got[0].a == 'a' && g_got[0].mods == CTRL);
        // Command chords belong to the menu bar and the app.
        press(@"y", kVK_ANSI_Y, CMD);
        CHECK(g_asked == 3 && g_count == 1u && g_got[0].a == 'y');

        // The same Return can commit the last Hangul syllable and come back as a command.
        [view setMarkedText:@"한" selectedRange:NSMakeRange(1, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
        take(GOT_KEY);
        press(@"\r", kVK_Return, 0);
        CHECK(blood_ui_ime_commit(g_host, text, sizeof text) == 3u && !memcmp(text, "한", 3));
        CHECK(g_count == 1u && g_got[0].a == 13 && g_got[0].mods == UI_MOD_CONFIRMED);
        press(@"\r", kVK_Return, 0);
        CHECK(g_count == 1u && g_got[0].a == 13 && g_got[0].mods == 0u);
        // macOS can end a composition by itself, as when another keyboard is chosen. The text stays, as in its own text view.
        const NSRange all = NSMakeRange(NSNotFound, 0);
        NSTextView *own = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
        [own setMarkedText:@"か" selectedRange:NSMakeRange(1, 0) replacementRange:all];
        [own unmarkText];
        CHECK([own.string isEqualToString:@"か"]);
        [view setMarkedText:@"か" selectedRange:NSMakeRange(1, 0) replacementRange:all];
        take(GOT_KEY);
        [view unmarkText];
        CHECK(!view.hasMarkedText);
        take(UI_EV_COMMIT);
        CHECK(g_count == 1u && g_got[0].mods == UI_COMMIT_COMPOSED, "%llu", g_count);
        CHECK(blood_ui_ime_commit(g_host, text, sizeof text) == 3u && !memcmp(text, "か", 3));
        [view unmarkText];
        take(UI_EV_COMMIT);
        CHECK(g_count == 0u);
        // With nothing composed, the app gets the arrow itself.
        press(@"\uF701", kVK_DownArrow, 0);
        CHECK(blood_ui_ime_commit(g_host, text, sizeof text) == 0u);
        CHECK(g_count == 1u && g_got[0].kind == GOT_KEY && g_got[0].a == 0xF701);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

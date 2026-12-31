// While an editor has the caret, an input method is offered every key without Command, as in NSTextView, and a key
// it doesn't want arrives as if nobody had been asked.
#include "harness.h"
#import <objc/runtime.h>

typedef struct { NSString *text; uint16_t code; uint32_t mods; } Key;


static int g_offered;

static void offer_all(void) {
    Method ask = class_getInstanceMethod(g_window.firstResponder.class, @selector(interpretKeyEvents:));
    void (*original)(id, SEL, id) = (void (*)(id, SEL, id))method_getImplementation(ask);
    method_setImplementation(ask, imp_implementationWithBlock(^(id view, NSArray<NSEvent *> *events) {
        g_offered++;
        original(view, @selector(interpretKeyEvents:), events);
    }));
}

// Everything the app hears of one press, without news about the window.
static void hear(Key key) {
    [NSApp postEvent:key_event(NSEventTypeKeyDown, key.text, key.code, key.mods) atStart:NO];
    HostEvent some[64];
    g_count = 0u;
    for (int i = 0; i < 3; i++) {
        uint64_t n = blood_ui_poll(g_host, 5u, some, 64u);
        for (uint64_t k = 0u; k < n && g_count < 64u; k++) if (some[k].kind != UI_EV_LOOK) g_got[g_count++] = some[k];
    }
}

static void set_editing(bool on) {
    UiImeCursor caret = { .w = 1.0f, .h = 16.0f, .active = on ? 1u : 0u };
    CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);
    take(GOT_KEY);
}

int main(void) {
    @autoreleasepool {
        start();
        offer_all();
        unichar f8 = NSF8FunctionKey;
        const Key keys[] = {
            { @"\uF702", kVK_LeftArrow, FN }, { @"\uF703", kVK_RightArrow, FN }, { @"\uF700", kVK_UpArrow, FN },
            { @"\uF701", kVK_DownArrow, FN }, { @"\uF702", kVK_LeftArrow, FN | SHIFT },
            { @"\uF703", kVK_RightArrow, FN | OPT }, { @"\uF701", kVK_DownArrow, FN | CTRL },
            { @"\uF729", kVK_Home, FN }, { @"\uF72B", kVK_End, FN }, { @"\uF72C", kVK_PageUp, FN },
            { @"\uF72D", kVK_PageDown, FN }, { @"\uF728", kVK_ForwardDelete, FN }, { @"\177", kVK_Delete, 0 },
            { @"\177", kVK_Delete, OPT }, { @"\r", kVK_Return, 0 }, { @"\r", kVK_Return, SHIFT },
            { @"\r", kVK_Return, OPT }, { @"\r", kVK_Return, CTRL }, { @"\003", kVK_ANSI_KeypadEnter, 0 },
            { @"\t", kVK_Tab, 0 }, { @"\031", kVK_Tab, SHIFT }, { @"\t", kVK_Tab, CTRL }, { @"\033", kVK_Escape, 0 },
            { [NSString stringWithCharacters:&f8 length:1], kVK_F8, FN }, { @"a", kVK_ANSI_A, CTRL },
            { @"k", kVK_ANSI_K, CTRL }, { @"o", kVK_ANSI_O, CTRL }, { @"g", kVK_ANSI_G, CTRL },
            { @"`", kVK_ANSI_Grave, CTRL }, { @"1", kVK_ANSI_1, CTRL },
            { @" ", kVK_Space, CTRL }, { @" ", kVK_Space, CTRL | SHIFT }, { @"a", kVK_ANSI_A, CTRL | OPT },
            { @"\020", kVK_ContextualMenu, FN },
        };
        for (size_t i = 0; i < sizeof keys / sizeof *keys; i++) {
            set_editing(false);
            g_offered = 0;
            hear(keys[i]);
            CHECK(g_offered == 0 && g_count == 1u && g_got[0].kind == GOT_KEY, "%zu: %d %llu", i, g_offered, g_count);
            HostEvent alone = g_got[0];
            set_editing(true);
            hear(keys[i]);
            CHECK(g_offered == 1, "%zu: offered %d times", i, g_offered);
            CHECK(g_count == 1u, "%zu: %llu", i, g_count);
            CHECK(g_got[0].kind == GOT_KEY && g_got[0].a == alone.a && g_got[0].b == alone.b && g_got[0].mods == alone.mods, "%zu", i);
        }
        // AppKit would type the key after Control-Q as it is.
        g_offered = 0;
        hear((Key){ @"q", kVK_ANSI_Q, CTRL });
        CHECK(g_offered == 0 && g_count == 1u && g_got[0].kind == GOT_KEY && g_got[0].a == 'q');
        // Command stays with the menu bar and the app.
        hear((Key){ @"y", kVK_ANSI_Y, CMD });
        CHECK(g_offered == 0 && g_count == 1u && g_got[0].kind == GOT_KEY);

        // An editor whose letters are commands: past the input method, as the letter of the layout.
        UiImeCursor commands = { .w = 1.0f, .h = 16.0f, .active = 1u | 32u };
        CHECK(blood_ui_set_ime_cursor(g_host, &commands, 1u) == 1u);
        take(GOT_KEY);
        g_offered = 0;
        const struct { Key key; uint32_t kind; int32_t letter; } plain[] = {
            { { @"d", kVK_ANSI_D, 0 }, GOT_TEXT, 'd' }, { { @"$", kVK_ANSI_4, SHIFT }, GOT_TEXT, '$' },
            { { @"[", kVK_ANSI_5, OPT }, GOT_TEXT, '[' }, { { @"r", kVK_ANSI_R, CTRL }, GOT_KEY, 'r' },
            { { @"y", kVK_ANSI_Y, CMD }, GOT_KEY, 'y' },
        };
        for (size_t i = 0; i < sizeof plain / sizeof *plain; i++) {
            hear(plain[i].key);
            CHECK(g_offered == 0 && g_count == 1u && g_got[0].kind == plain[i].kind, "%zu: %llu", i, g_count);
            int32_t letter = g_got[0].kind == GOT_TEXT ? g_got[0].b : g_got[0].a;
            CHECK(letter == plain[i].letter, "%zu: %d", i, letter);
        }
        // An accent that waits for its letter has no characters yet.
        hear((Key){ @"", kVK_ANSI_A, 0 });
        CHECK(g_count == 1u && g_got[0].kind == GOT_TEXT && g_got[0].b != 0);
        set_editing(true);

        // What the input method takes, such as an arrow among its candidates, the app never sees.
        Class view = g_window.firstResponder.class;
        IMP takes = imp_implementationWithBlock(^(id self, NSArray *events) { (void)self; (void)events; g_offered++; });
        method_setImplementation(class_getInstanceMethod(view, @selector(interpretKeyEvents:)), takes);
        for (size_t i = 0; i < sizeof keys / sizeof *keys; i++) {
            g_offered = 0;
            hear(keys[i]);
            CHECK(g_offered == 1 && g_count == 0u, "%zu: %d %llu", i, g_offered, g_count);
        }
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

// Which keys go to the menu bar and to the system, and which to the app.
#include "harness.h"
#import <objc/runtime.h>

static int g_palettes, g_sent, g_menu;
static void show_palette(id self, SEL _cmd, id sender) { (void)self; (void)_cmd; (void)sender; g_palettes++; }

@interface Target : NSObject @end
@implementation Target
- (void)ran:(id)sender { (void)sender; g_menu++; }
@end

static NSMenuItem *find(NSMenu *menu, SEL action, NSString *key) {
    for (NSMenuItem *item in menu.itemArray) {
        NSMenuItem *inside = item.submenu ? find(item.submenu, action, key) : nil;
        if (inside) return inside;
        if (item.action == action && (!key || [item.keyEquivalent isEqualToString:key])) return item;
    }
    return nil;
}

static void add(NSMenu *menu, Target *target, NSString *key, NSEventModifierFlags flags) {
    NSMenuItem *item = [menu addItemWithTitle:@"Test" action:@selector(ran:) keyEquivalent:key];
    item.target = target;
    item.keyEquivalentModifierMask = flags;
}

int main(void) {
    @autoreleasepool {
        start();
        // It may not really open on the person's screen.
        class_replaceMethod(NSApplication.class, @selector(orderFrontCharacterPalette:), (IMP)show_palette, "v@:@");

        press(@" ", kVK_Space, CMD | CTRL);
        CHECK(g_palettes == 1 && g_count == 0u, "%d %llu", g_palettes, g_count);
        press(@"e", kVK_ANSI_E, FN);
        CHECK(g_palettes == 2 && g_count == 0u, "%d %llu", g_palettes, g_count);

        // Shortcuts without Command, as a person can give an item in System Settings.
        Target *target = [[Target alloc] init];
        NSMenu *edit = find(NSApp.mainMenu, @selector(copy:), nil).menu;
        add(edit, target, @"j", NSEventModifierFlagControl);
        unichar f6 = NSF6FunctionKey;
        add(edit, target, [NSString stringWithCharacters:&f6 length:1], 0);
        press(@"j", kVK_ANSI_J, CTRL);
        CHECK(g_menu == 1 && g_count == 0u);
        press([NSString stringWithCharacters:&f6 length:1], kVK_F6, FN);
        CHECK(g_menu == 2 && g_count == 0u);

        // The editing keys are the app's, and so is everything that nobody took.
        static const struct { NSString *text; uint16_t code; uint32_t mods; } ours[] = {
            { @"z", kVK_ANSI_Z, CMD }, { @"z", kVK_ANSI_Z, CMD | SHIFT }, { @"x", kVK_ANSI_X, CMD },
            { @"c", kVK_ANSI_C, CMD }, { @"v", kVK_ANSI_V, CMD }, { @"a", kVK_ANSI_A, CMD },
            { @"y", kVK_ANSI_Y, CMD }, { @"a", kVK_ANSI_A, CTRL }, { @"\t", kVK_Tab, CTRL },
            { @"\t", kVK_Tab, CTRL | SHIFT }, { @".", kVK_ANSI_Period, CMD }, { @"\r", kVK_Return, CMD },
            { @"\uF702", kVK_LeftArrow, FN }, { @"\uF702", kVK_LeftArrow, FN | CMD }, { @"\uF708", kVK_F5, FN },
            { @"\uF729", kVK_Home, FN }, { @"\033", kVK_Escape, 0 }, { @"\uF701", kVK_DownArrow, FN | CTRL },
        };
        for (size_t i = 0; i < sizeof ours / sizeof *ours; i++) {
            press(ours[i].text, ours[i].code, ours[i].mods);
            CHECK(g_count == 1u && g_got[0].mods == (ours[i].mods & 15u) && g_got[0].b == ours[i].code, "%zu: %llu", i, g_count);
        }
        CHECK(g_menu == 2);

        // While the app waits for the next key of a sequence, all of them are its own, with an editor or without.
        for (uint32_t editor = 0u; editor < 2u; editor++) {
            UiImeCursor cursor = { .w = 1.0f, .h = 10.0f, .active = editor | 16u };
            CHECK(blood_ui_set_ime_cursor(g_host, &cursor, 1u) == 1u);
            press(@"j", kVK_ANSI_J, CTRL);
            CHECK(g_menu == 2 && g_count == 1u && g_got[0].a == 'j');
            [NSApp postEvent:key_event(NSEventTypeKeyDown, @"%", kVK_ANSI_5, SHIFT) atStart:NO];
            take(GOT_TEXT);
            CHECK(g_count == 1u && g_got[0].b == '%');
            cursor.active = editor;
            CHECK(blood_ui_set_ime_cursor(g_host, &cursor, 1u) == 1u);
            press(@"j", kVK_ANSI_J, CTRL);
            CHECK(g_menu == 3 && g_count == 0u);
            g_menu = 2;
        }

        // NSApplication itself moves to the next window for Cmd+`, once it gets to see the key. It doesn't do so in
        // an app that isn't in front, so this only checks that it sees it.
        Method send = class_getInstanceMethod(NSApplication.class, @selector(sendEvent:));
        void (*original)(id, SEL, NSEvent *) = (void (*)(id, SEL, NSEvent *))method_getImplementation(send);
        method_setImplementation(send, imp_implementationWithBlock(^(id app, NSEvent *e) {
            if (e.type == NSEventTypeKeyDown && e.keyCode == kVK_ANSI_Grave) g_sent++;
            original(app, @selector(sendEvent:), e);
        }));
        press(@"`", kVK_ANSI_Grave, CMD);
        CHECK(g_sent == 1);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

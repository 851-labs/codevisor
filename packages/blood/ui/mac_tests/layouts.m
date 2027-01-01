// Command shortcuts on keyboard layouts that don't write Latin letters, or write other ones with Command.
#include "harness.h"

void ui_shell_test_layout(NSData *layout);

static NSData *layout_named(NSString *name) {
    NSArray *all = CFBridgingRelease(TISCreateInputSourceList(NULL, true));
    for (id one in all) {
        TISInputSourceRef source = (__bridge TISInputSourceRef)one;
        NSString *found = (__bridge id)TISGetInputSourceProperty(source, kTISPropertyInputSourceID);
        if (![found isEqualToString:[@"com.apple.keylayout." stringByAppendingString:name]]) continue;
        return (__bridge id)TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    }
    return nil;
}

int main(void) {
    @autoreleasepool {
        start();
        NSApp.mainMenu = nil;
        static const struct { uint16_t code; int32_t latin; } keys[] = {
            { kVK_ANSI_C, 'c' }, { kVK_ANSI_V, 'v' }, { kVK_ANSI_X, 'x' }, { kVK_ANSI_A, 'a' }, { kVK_ANSI_Z, 'z' },
        };
        for (NSString *name in @[ @"US", @"Russian", @"Greek", @"Hebrew", @"DVORAK-QWERTYCMD" ]) {
            NSData *layout = layout_named(name);
            CHECK(layout != nil, "%s", name.UTF8String);
            ui_shell_test_layout(layout);
            for (size_t i = 0; i < sizeof keys / sizeof *keys; i++) {
                press(@"?", keys[i].code, CMD);
                CHECK(g_count == 1u && g_got[0].a == keys[i].latin, "%s %c: %d", name.UTF8String, keys[i].latin, g_got[0].a);
                press(@"?", keys[i].code, CMD | SHIFT);
                CHECK(g_count == 1u && g_got[0].a == keys[i].latin && g_got[0].mods == (CMD | SHIFT));
                [NSApp postEvent:key_event(NSEventTypeKeyUp, @"?", keys[i].code, CMD) atStart:NO];
                take(UI_EV_KEY_UP);
                CHECK(g_count == 1u && g_got[0].a == keys[i].latin);
            }
        }
        // What the keys type, for ui.KeyLayout: the digits are 0 to 9, then - = [ ] \ ; '. The app finds [ and ] by it.
        static const struct { const char *name; uint32_t at, types; uint16_t code; } others[] = {
            { "German", 15u, 0xF6u, kVK_ANSI_Semicolon }, { "German", 16u, 0xE4u, kVK_ANSI_Quote }, { "German", 13u, '+', kVK_ANSI_RightBracket },
            { "French", 0u, '&', kVK_ANSI_1 }, { "French", 12u, '^', kVK_ANSI_LeftBracket }, { "French", 11u, '-', kVK_ANSI_Equal },
            { "Spanish-ISO", 15u, 0xF1u, kVK_ANSI_Semicolon }, { "US", 12u, '[', kVK_ANSI_LeftBracket }, { "Russian", 12u, '[', kVK_ANSI_LeftBracket },
        };
        for (size_t i = 0; i < sizeof others / sizeof *others; i++) {
            ui_shell_test_layout(layout_named(@(others[i].name)));
            uint32_t keys[51] = { 0 };
            CHECK(blood_ui_key_layout(g_host, keys, 50u) == 0u && blood_ui_key_layout(g_host, keys, 51u) == 1u);
            CHECK(keys[others[i].at] == others[i].types, "%s %u: %u", others[i].name, others[i].at, keys[others[i].at]);
            CHECK(keys[21] == (strcmp(others[i].name, "French") == 0 ? 'a' : 'q'), "%s: %u", others[i].name, keys[21]);
            // A shortcut tells of the same key.
            press(@"?", others[i].code, CMD);
            CHECK(g_count == 1u && g_got[0].a == (int32_t)others[i].types, "%s: %d", others[i].name, g_got[0].a);
        }
        ui_shell_test_layout(layout_named(@"US"));
        uint32_t american[51] = { 0 };
        CHECK(blood_ui_key_layout(g_host, american, 51u) == 1u && american[50] == '=', "%u", american[50]);

        // Without Command a key keeps the letter it has.
        ui_shell_test_layout(layout_named(@"Russian"));
        press(@"?", kVK_ANSI_C, OPT);
        CHECK(g_count == 1u && g_got[0].a == 0x441, "%d", g_got[0].a);

        // A window's own keys come before the menu bar on these layouts too.
        NSMenu *bar = [[NSMenu alloc] init];
        NSMenuItem *top = [bar addItemWithTitle:@"File" action:nil keyEquivalent:@""];
        top.submenu = [[NSMenu alloc] initWithTitle:@"File"];
        [top.submenu addItemWithTitle:@"One" action:@selector(hash) keyEquivalent:@"1"];
        NSApp.mainMenu = bar;
        uint32_t own = 'c' | CMD << 24;
        CHECK(blood_ui_set_own_keys(g_host, &own, 1u) == 1u);
        [top.submenu addItemWithTitle:@"C" action:@selector(hash) keyEquivalent:@"c"].target = NSApp;
        press(@"c", kVK_ANSI_C, CMD);
        CHECK(g_count == 1u && g_got[0].a == 'c');
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

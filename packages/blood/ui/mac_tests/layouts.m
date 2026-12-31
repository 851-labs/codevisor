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

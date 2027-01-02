// Submenus that are filled when they open. No menu shows: its delegate is told what AppKit would tell it.
#include "harness.h"

NSMenu *ui_shell_test_popup(uint64_t host, uint32_t token, NSData *wire);
enum { ASK_FILL = UI_ASK_FILL, LATER = UI_ANSWER_LATER, TOKEN = 7u, GOT_MENU = UI_INBOX_EV_MENU };

// One item in color, and a submenu with the number 2 that waits.
static const uint8_t first[] = { 2,
    1, 1 | 8 | 64, 1, 0, 0, 0, 1, 0, 'A', 4, 0, 'g', 'e', 'a', 'r', 200, 40, 20,
    8, 64, 2, 0, 0, 0, 1, 0, 'B', 6, 0, 'f', 'o', 'l', 'd', 'e', 'r', 10, 20, 250, 1, 1, 9, 0, 0, 0, 1, 0, 'L', 4 };

static bool fill(uint32_t token, uint8_t number, uint8_t name) {
    uint8_t bytes[] = { number, 0, 0, 0, 2, 1, 1, 5, 0, 0, 0, 1, 0, name };
    uint64_t took = blood_ui_ask(g_host, ASK_FILL, token, bytes, sizeof bytes);
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.02, true);
    return took == 1u;
}

int main(void) {
    @autoreleasepool {
        start();
        NSMenu *menu = ui_shell_test_popup(g_host, TOKEN, [NSData dataWithBytes:first length:sizeof first]);
        CHECK(menu.numberOfItems == 2);
        NSMenuItem *folder = [menu itemAtIndex:1];
        CHECK(folder.image && !folder.image.template && folder.submenu.numberOfItems == 1);
#if defined(__MAC_27_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= __MAC_27_0
        if (@available(macOS 27.0, *)) CHECK(folder.preferredImageVisibility == NSMenuItemImageVisibilityVisible);
#endif

        // Icons give up their colors on the selection, and get them back.
        NSMenuItem *gear = [menu itemAtIndex:0];
        NSImage *colored = folder.image;
        CHECK(!gear.image.template);
        [menu.delegate menu:menu willHighlightItem:folder];
        CHECK(folder.image.template && NSEqualSizes(folder.image.size, colored.size) && !gear.image.template);
#if defined(__MAC_27_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= __MAC_27_0
        if (@available(macOS 27.0, *)) CHECK(folder.preferredImageVisibility == NSMenuItemImageVisibilityVisible);
#endif
        // The row stays lit while the pointer is in its submenu.
        [menu.delegate menu:folder.submenu willHighlightItem:[folder.submenu itemAtIndex:0]];
        CHECK(folder.image.template);
        [menu.delegate menu:menu willHighlightItem:gear];
        CHECK(folder.image == colored && gear.image.template);
        [menu.delegate menu:menu willHighlightItem:nil];
        CHECK(!gear.image.template);
        [menu.delegate menu:menu willHighlightItem:gear];

        [menu.delegate menuWillOpen:menu];
        CHECK(!gear.image.template, "a menu that opens again has no row lit");
        [menu.delegate menuWillOpen:folder.submenu];
        [menu.delegate menuWillOpen:folder.submenu];
        take(GOT_MENU);
        CHECK(g_count == 1u, "asked %llu times", g_count);
        CHECK(g_got[0].mods == LATER && g_got[0].a == 2 && g_got[0].b == (int32_t)TOKEN);

        CHECK(fill(TOKEN, 2, 'C'));
        CHECK(folder.submenu.numberOfItems == 1 && [[folder.submenu itemAtIndex:0].title isEqualToString:@"C"]);
        CHECK(!fill(TOKEN + 1u, 2, 'D'), "it was for a menu from before");
        CHECK(fill(TOKEN, 0, 'E'));
        CHECK(menu.numberOfItems == 1 && [[menu itemAtIndex:0].title isEqualToString:@"E"]);
        // The submenu is gone, and nothing happens.
        CHECK(fill(TOKEN, 2, 'F') && menu.numberOfItems == 1);
        // A red row has its words in both states: without an attributed title it would be empty while the menu is open.
        static const uint8_t red[] = { 2, 1, 1 | 16, 3, 0, 0, 0, 1, 0, 'X' };
        NSMenu *danger = ui_shell_test_popup(g_host, TOKEN, [NSData dataWithBytes:red length:sizeof red]);
        NSMenuItem *remove = [danger itemAtIndex:0];
        for (int lit = 0; lit < 3; lit++) {
            [danger.delegate menu:danger willHighlightItem:lit == 1 ? remove : nil];
            NSColor *ink = [remove.attributedTitle attribute:NSForegroundColorAttributeName atIndex:0 effectiveRange:NULL];
            CHECK([remove.attributedTitle.string isEqualToString:@"X"]);
            CHECK(ink == (lit == 1 ? NSColor.selectedMenuItemTextColor : NSColor.systemRedColor), "%s", ink.description.UTF8String);
        }
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

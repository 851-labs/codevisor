// What Hide and Quit in the menu bar call the app.
#include "harness.h"

enum { ASK_BAR = UI_ASK_BAR };

static NSString *title(SEL action) {
    for (NSMenuItem *item in NSApp.mainMenu.itemArray.firstObject.submenu.itemArray) {
        if (item.action == action) return item.title;
    }
    return nil;
}

static NSString *with_name(NSString *verb, NSString *name) { return [NSString stringWithFormat:@"%@ %@", verb, name]; }

int main(void) {
    @autoreleasepool {
        start();
        // Not "Test", the title of the window.
        NSString *process = NSProcessInfo.processInfo.processName;
        CHECK([title(@selector(hide:)) isEqualToString:with_name(@"Hide", process)], "%s", title(@selector(hide:)).UTF8String);
        CHECK([title(NSSelectorFromString(@"cmdQuit:")) isEqualToString:with_name(@"Quit", process)]);

        // A menu bar of the app's own: a menu named "Miso" with Hide and Quit.
        static const uint8_t bar[] = { 2, 3, 4, 0, 'M', 'i', 's', 'o', 0, 0, 6, 7, 6, 10, 4 };
        CHECK(blood_ui_ask(g_host, ASK_BAR, 1u, bar, sizeof bar) == 1u);
        take(0u);
        CHECK([title(@selector(hide:)) isEqualToString:@"Hide Miso"], "%s", title(@selector(hide:)).UTF8String);
        CHECK([title(NSSelectorFromString(@"cmdQuit:")) isEqualToString:@"Quit Miso"]);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

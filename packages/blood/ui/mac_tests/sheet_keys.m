// Which items of the menu bar work while the window has a sheet, one that Metal draws or one of macOS.
#include "harness.h"

enum { ASK_BAR = UI_ASK_BAR, ASK_SHEET = UI_ASK_SHEET, GOT_MENU = UI_INBOX_EV_MENU, NEXT = 1, SETTINGS = 2 };

static uint8_t g_wire[256];
static uint64_t g_size;

static void put(uint32_t value, int bytes) {
    for (int i = 0; i < bytes; i++) g_wire[g_size++] = (uint8_t)(value >> (8 * i));
}
static void put_text(const char *text) {
    put((uint32_t)strlen(text), 2);
    for (; *text; text++) put((uint8_t)*text, 1);
}
static void put_item(uint32_t flags, uint32_t number, const char *title, char key) {
    put(1u, 1);
    put(flags | 1u | 4u, 1);
    put(number, 4);
    put_text(title);
    put((uint8_t)key, 4);
    put(8u, 2);
}

static void set_bar(void) {
    put(2u, 1);
    put(3u, 1);
    put_text("Test");
    put_text("");
    put_item(0u, NEXT, "Next", ']');
    put_item(32u, SETTINGS, "Settings", ',');
    for (uint32_t command = 1u; command <= 16u; command++) {
        put(6u, 1);
        put(command, 1);
    }
    put(4u, 1);
    CHECK(blood_ui_ask(g_host, ASK_BAR, 1u, g_wire, g_size) == 1u);
    take(GOT_MENU);
}

static void set_sheet(uint8_t open) {
    CHECK(blood_ui_ask(g_host, ASK_SHEET, 0u, &open, 1u) == 1u);
    take(GOT_MENU);
}

static void press_for(uint32_t kind, NSString *text, uint16_t code) {
    [NSApp postEvent:key_event(NSEventTypeKeyDown, text, code, CMD) atStart:NO];
    take(kind);
}

static bool chosen(NSString *text, uint16_t code, int number) {
    press_for(GOT_MENU, text, code);
    return g_count == 1u && g_got[0].a == number;
}

static bool on(NSString *title) {
    NSMenu *menu = NSApp.mainMenu.itemArray[0].submenu;
    [menu update];
    NSMenuItem *item = [menu itemWithTitle:title];
    CHECK(item != nil, "%s", title.UTF8String);
    return item.enabled;
}

// Whether only macOS decides if an item works. It turns Bring All to Front off by itself at times, by the state of the
// main screen, though the window shows.
static bool left_to_mac(NSString *title) {
    NSMenuItem *item = [NSApp.mainMenu.itemArray[0].submenu itemWithTitle:title];
    CHECK(item != nil, "%s", title.UTF8String);
    if ([NSApp targetForAction:item.action to:item.target from:item] != NSApp) return false;
    // The state can change between the two answers.
    for (int i = 0; i < 20; i++) {
        if (on(title) == [NSApp validateMenuItem:item]) return true;
        [NSThread sleepForTimeInterval:0.05];
    }
    return false;
}

static bool window_allows(SEL action) {
    return [g_window validateMenuItem:[[NSMenuItem alloc] initWithTitle:@"" action:action keyEquivalent:@""]];
}

static void check_open(void) {
    CHECK(chosen(@"]", kVK_ANSI_RightBracket, NEXT) && on(@"Next"));
    CHECK(chosen(@",", kVK_ANSI_Comma, SETTINGS) && on(@"Settings"));
    CHECK(window_allows(@selector(performClose:)) && window_allows(@selector(toggleFullScreen:)));
}

int main(void) {
    @autoreleasepool {
        start();
        set_bar();
        check_open();

        set_sheet(1u);
        CHECK(!on(@"Next") && on(@"Settings"));
        press_for(GOT_MENU, @"]", kVK_ANSI_RightBracket);
        CHECK(g_count == 0u, "the menu bar took the key");
        CHECK(chosen(@",", kVK_ANSI_Comma, SETTINGS));
        CHECK(!window_allows(@selector(performClose:)) && !window_allows(@selector(toggleFullScreen:)));
        CHECK(window_allows(@selector(performMiniaturize:)) && window_allows(@selector(performZoom:)));
        CHECK(on(@"Quit Test"));
        CHECK(on(@"About Test"));
        CHECK(left_to_mac(@"Hide Others"));
        CHECK(left_to_mac(@"Bring All to Front"));
        NSMenuItem *all = [[NSMenuItem alloc] initWithTitle:@"" action:@selector(selectAll:) keyEquivalent:@""];
        CHECK([(id<NSMenuItemValidation>)g_window.firstResponder validateMenuItem:all]);

        set_sheet(0u);
        check_open();

        NSWindow *sheet = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 100, 80)
                                                      styleMask:NSWindowStyleMaskTitled
                                                        backing:NSBackingStoreBuffered defer:NO];
        [g_window beginSheet:sheet completionHandler:nil];
        take(GOT_MENU);
        CHECK(g_window.attachedSheet == sheet && !on(@"Next") && on(@"Settings"));
        [g_window endSheet:sheet];
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

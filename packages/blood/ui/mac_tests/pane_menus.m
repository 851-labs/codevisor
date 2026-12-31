// The menu bar of a window with two apps in panes, and where its shortcuts go.
#include "panes.h"

// ---- The wire of a menu bar (menu_host.blood)

typedef struct Bar { uint8_t bytes[2048]; uint64_t size; } Bar;

static void put(Bar *b, uint32_t value, int bytes) { for (int i = 0; i < bytes; i++) b->bytes[b->size++] = (uint8_t)(value >> (8 * i)); }
static void put_text(Bar *b, const char *text) {
    put(b, (uint32_t)strlen(text), 2);
    for (; *text; text++) put(b, (uint8_t)*text, 1);
}
static void begin_menu(Bar *b, const char *title) {
    if (b->size == 0u) put(b, 2u, 1);
    put(b, 3u, 1);
    put_text(b, title);
    put_text(b, "");
}
static void end_menu(Bar *b) { put(b, 4u, 1); }
static void standard(Bar *b, uint32_t command) { put(b, 6u, 1); put(b, command, 1); }
// `flags`: 1 is on, 2 is checked, 32 works under a sheet.
static void put_item(Bar *b, uint32_t flags, uint32_t number, const char *title, char key) {
    put(b, 1u, 1);
    put(b, flags | (key ? 4u : 0u), 1);
    put(b, number, 4);
    put_text(b, title);
    if (key) { put(b, (uint8_t)key, 4); put(b, 8u, 2); }
}

enum { ASK_BAR = UI_ASK_BAR, ASK_SHEET = UI_ASK_SHEET, GOT_MENU = UI_INBOX_EV_MENU, ANSWER_BAR = UI_ANSWER_BAR };
enum { UNDO = 1, CUT = 3, COPY = 4, PASTE = 5, ALL = 6, HIDE = 7, QUIT = 10, CLOSE = 11, MINIMIZE = 12, ZOOM = 13, ABOUT = 16 };

// An app with menus like those of ours. The second bar has Save off and checked.
static void show_bar_of(uint64_t host, const char *name, uint32_t token) {
    Bar b = { 0 };
    char quit[64];
    snprintf(quit, sizeof quit, "Quit %s", name);
    begin_menu(&b, name);
    standard(&b, ABOUT);
    put_item(&b, 1u, 1u, "Settings…", ',');
    standard(&b, HIDE);
    put_item(&b, 33u, 2u, quit, 'q');
    end_menu(&b);
    begin_menu(&b, "File");
    put_item(&b, token > 1u ? 2u : 1u, 3u, "Save", 's');
    put_item(&b, 1u, 4u, "New Tab", 't');
    standard(&b, CLOSE);
    end_menu(&b);
    begin_menu(&b, "Edit");
    // The third copies files, with an item of its own.
    if (strcmp(name, "Three") == 0) put_item(&b, 1u, 6u, "Copy", 'c');
    else for (uint32_t c = UNDO; c <= ALL; c++) standard(&b, c);
    end_menu(&b);
    begin_menu(&b, "Window");
    standard(&b, MINIMIZE);
    standard(&b, ZOOM);
    put_item(&b, 1u, 5u, "Next Tab", ']');
    end_menu(&b);
    CHECK(blood_ui_ask(host, ASK_BAR, token, b.bytes, b.size) == 1u);
}

static int run_app(const char *name) {
    uint64_t host = open_window();
    show_bar_of(host, name, 1u);
    uint32_t own = 'k' | CMD << 24;
    CHECK(blood_ui_set_own_keys(host, &own, 1u) == 1u);
    NSMutableString *told = [NSMutableString stringWithString:@"ready"];
    say(host, told);
    for (;;) {
        @autoreleasepool {
            HostEvent some[64];
            uint64_t n = blood_ui_poll(host, 1000u, some, 64u);
            for (uint64_t i = 0u; i < n; i++) {
                HostEvent e = some[i];
                if (e.kind == GOT_QUIT) { blood_ui_close(host); return 0; }
                if (e.kind == GOT_TEXT) [told appendFormat:@" %c", e.b];
                else if (e.kind == GOT_KEY && e.mods == CMD && e.a == 'c') {
                    CHECK(blood_ui_clipboard_write(host, (const uint8_t *)name, strlen(name)) == 1u);
                    [told appendString:@" copied"];
                } else if (e.kind == GOT_KEY && e.mods == CMD && e.a == 'v') {
                    uint8_t text[64];
                    uint64_t size = blood_ui_clipboard_read(host, text, sizeof text);
                    [told appendFormat:@" pasted %.*s", (int)size, text];
                } else if (e.kind == GOT_KEY) [told appendFormat:@" %u+%c", e.mods, e.a];
                else if (e.kind == GOT_MENU && e.mods == ANSWER_BAR) {
                    [told appendFormat:@" #%d", e.a];
                    if (e.a == 3) show_bar_of(host, name, 2u);
                    uint8_t open = 1u;
                    if (e.a == 4) CHECK(blood_ui_ask(host, ASK_SHEET, 0u, &open, 1u) == 1u);
                } else continue;
                say(host, told);
            }
        }
    }
}

@interface MenuWatch : NSObject
@property (copy) void (^changed)(void);
@end
@implementation MenuWatch
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    (void)path; (void)object; (void)change; (void)context;
    self.changed();
}
@end

static NSString *titles(void) {
    NSMutableArray *all = [NSMutableArray array];
    for (NSMenuItem *top in NSApp.mainMenu.itemArray) [all addObject:top.submenu.title];
    return [all componentsJoinedByString:@"|"];
}
static NSString *items_of(NSUInteger menu) {
    NSMutableArray *all = [NSMutableArray array];
    for (NSMenuItem *item in NSApp.mainMenu.itemArray[menu].submenu.itemArray) {
        // macOS adds some of its own to the menus of an app.
        if (item.hidden || [item.identifier hasPrefix:@"_NS"]) continue;
        [all addObject:item.separatorItem ? @"-" : [NSString stringWithFormat:@"%@%@", item.title, item.keyEquivalent.length ? [@" " stringByAppendingString:item.keyEquivalent] : @""]];
    }
    return [all componentsJoinedByString:@"|"];
}
static NSMenuItem *item_named(NSString *title) {
    for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
        NSMenuItem *item = [top.submenu itemWithTitle:title];
        if (item) { [top.submenu update]; return item; }
    }
    CHECK(false, "%s", title.UTF8String);
    return nil;
}

#define BAR(text) CHECK(until(^bool { return [titles() isEqualToString:text]; }), "%s", titles().UTF8String)
#define ITEMS(menu, text) CHECK([items_of(menu) isEqualToString:text], "%s", items_of(menu).UTF8String)

static void type(NSString *text, uint16_t code, uint32_t mods) { [NSApp postEvent:key_event(NSEventTypeKeyDown, text, code, mods) atStart:NO]; }

static bool blocks_chose(int32_t number) {
    g_told_n = 0u;
    return until(^bool {
        for (uint64_t i = 0u; i < g_told_n; i++) if (g_told[i].kind == GOT_MENU && g_told[i].mods == ANSWER_BAR && g_told[i].a == number) return true;
        return false;
    });
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc > 1) return run_app(argv[1]);
        start_with_board();
        Bar b = { 0 };
        begin_menu(&b, "Miso Blocks");
        put_item(&b, 1u, 1u, "Settings…", ',');
        standard(&b, QUIT);
        end_menu(&b);
        begin_menu(&b, "Edit");
        for (uint32_t c = UNDO; c <= ALL; c++) standard(&b, c);
        end_menu(&b);
        begin_menu(&b, "Pane");
        put_item(&b, 1u, 2u, "New Pane", 't');
        end_menu(&b);
        begin_menu(&b, "Window");
        standard(&b, MINIMIZE);
        standard(&b, ZOOM);
        end_menu(&b);
        CHECK(blood_ui_ask(g_host, ASK_BAR, 1u, b.bytes, b.size) == 1u);
        BAR(@"Miso Blocks|Edit|Pane|Window");

        uint64_t one = start_pane(1u, "One", 0), two = start_pane(2u, "Two", 200);
        SAYS(one, @"ready");
        SAYS(two, @"ready");
        BAR(@"Miso Blocks|Edit|Pane|Window");

        CHECK(blood_mac_pane_focus(g_host, one) == 1u);
        BAR(@"Miso Blocks|One|File|Edit|Pane|Window");
        ITEMS(0, @"Settings… ,|Quit Miso Blocks q");
        // Miso Blocks has the same shortcut for its Settings and for a new pane.
        ITEMS(1, @"About One|Settings…");
        ITEMS(2, @"Save s|New Tab|Close Window w");
        ITEMS(4, @"New Pane t");
        CHECK([items_of(5) hasPrefix:@"Next Tab ]|-|Minimize m|Zoom"], "%s", items_of(5).UTF8String);
        CHECK(item_named(@"Copy").action == @selector(copy:));

        // What was typed before a shortcut arrives before it.
        type(@"a", kVK_ANSI_A, 0u);
        type(@"s", kVK_ANSI_S, CMD);
        type(@"b", kVK_ANSI_B, 0u);
        type(@"a", kVK_ANSI_A, CMD);
        SAYS(one, @"ready a #3 b 1+a");
        SAYS(two, @"ready");
        CHECK(until(^bool { return item_named(@"Save").state == NSControlStateValueOn; }));
        CHECK(!item_named(@"Save").enabled && item_named(@"New Tab").enabled);
        type(@"k", kVK_ANSI_K, CMD);
        SAYS(one, @"ready a #3 b 1+a 1+k");

        // Copy and Paste of the Edit menu, from one app to the other.
        NSMenuItem *copy = item_named(@"Copy");
        CHECK([NSApp sendAction:copy.action to:g_window.firstResponder from:copy]);
        SAYS(one, @"ready a #3 b 1+a 1+k copied");
        CHECK(blood_mac_pane_focus(g_host, two) == 1u);
        type(@"v", kVK_ANSI_V, CMD);
        SAYS(two, @"ready pasted One");
        CHECK(blood_mac_pane_focus(g_host, one) == 1u);
        BAR(@"Miso Blocks|One|File|Edit|Pane|Window");

        type(@"t", kVK_ANSI_T, CMD);
        CHECK(blocks_chose(2));
        type(@",", kVK_ANSI_Comma, CMD);
        CHECK(blocks_chose(1));
        SAYS(one, @"ready a #3 b 1+a 1+k copied");

        // From one app to the other the bar never is Miso Blocks' alone.
        NSMutableSet *bars = [NSMutableSet set];
        __block int alone = 0;
        MenuWatch *watch = [[MenuWatch alloc] init];
        watch.changed = ^{ [bars addObject:NSApp.mainMenu]; alone += [titles() isEqualToString:@"Miso Blocks|Edit|Pane|Window"]; };
        [NSApp addObserver:watch forKeyPath:@"mainMenu" options:0 context:NULL];
        CHECK(blood_mac_pane_focus(g_host, two) == 1u);
        BAR(@"Miso Blocks|Two|File|Edit|Pane|Window");
        CHECK(bars.count == 1u && alone == 0, "%lu %d", (unsigned long)bars.count, alone);
        [NSApp removeObserver:watch forKeyPath:@"mainMenu"];

        // A sheet of the app stops its own menus, and Miso Blocks' go on.
        NSMenuItem *tab = item_named(@"New Tab");
        [tab.menu performActionForItemAtIndex:[tab.menu indexOfItem:tab]];
        SAYS(two, @"ready pasted One #4");
        CHECK(until(^bool { return !item_named(@"New Tab").enabled; }));
        CHECK(item_named(@"New Pane").enabled);

        CHECK(blood_mac_pane_focus(g_host, 0u) == 1u);
        BAR(@"Miso Blocks|Edit|Pane|Window");
        CHECK([item_named(@"Quit Miso Blocks").target respondsToSelector:@selector(applicationShouldTerminate:)]);

        // Close Window closes the app in the pane, and then the menus are Miso Blocks'.
        CHECK(blood_mac_pane_focus(g_host, one) == 1u);
        BAR(@"Miso Blocks|One|File|Edit|Pane|Window");
        type(@"w", kVK_ANSI_W, CMD);
        CHECK(until(^bool { return blood_mac_pane_over(one) == 1u; }));
        BAR(@"Miso Blocks|Edit|Pane|Window");
        CHECK(blood_mac_pane_over(two) == 0u && g_window.visible);
        (void)blood_mac_pane_drop(one);

        uint64_t three = start_pane(3u, "Three", 0);
        CHECK(blood_mac_pane_focus(g_host, three) == 1u);
        BAR(@"Miso Blocks|Three|File|Edit|Pane|Window");
        CHECK([items_of(3) hasPrefix:@"Copy c|"] && [items_of(3) componentsSeparatedByString:@"Copy"].count == 2u, "%s", items_of(3).UTF8String);
        type(@"c", kVK_ANSI_C, CMD);
        SAYS(three, @"ready #6");
        (void)blood_mac_pane_drop(three);
        (void)blood_mac_pane_drop(two);
        end_with_board();
    }
    return 0;
}

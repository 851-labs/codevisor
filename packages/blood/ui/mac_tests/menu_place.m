// Where macOS puts the menus that the app opens, on every screen: under a button as an NSPopUpButton opens its own, on
// top of it without room below, and at the pointer. Each menu is open for less than a tenth of a second.
#include "harness.h"

enum { TOKEN = 7u, CONTEXT = 0u, PULL_DOWN = 1u };

// "One", "Two" and "Three".
static const uint8_t items[] = { 2, 1, 1, 1, 0, 0, 0, 3, 0, 'O', 'n', 'e', 1, 1, 2, 0, 0, 0, 3, 0, 'T', 'w', 'o',
    1, 1, 3, 0, 0, 0, 5, 0, 'T', 'h', 'r', 'e', 'e' };

static NSRect open_menu(void) {
    for (NSWindow *w in NSApp.windows) if (w.isVisible && [w.className isEqual:@"NSPopupMenuWindow"]) return w.frame;
    return NSZeroRect;
}

// The frame of the menu that the shell opens. `at` is what `ui.menu_place` says, in points from the top left.
static NSRect ours(uint32_t style, NSRect at) {
    HostEvent some[64];
    CHECK(blood_ui_popup_menu(g_host, TOKEN, style, (float)at.origin.x, (float)at.origin.y, (float)at.size.width,
                              (float)at.size.height, items, sizeof items) == 1u);
    NSRect frame = NSZeroRect;
    for (int i = 0; i < 10 && NSIsEmptyRect(frame); i++) { (void)blood_ui_poll(g_host, 5u, some, 64u); frame = open_menu(); }
    (void)blood_ui_pick_menu_item(g_host, 0u);
    for (int i = 0; i < 100 && !NSIsEmptyRect(open_menu()); i++) (void)blood_ui_poll(g_host, 5u, some, 64u);
    CHECK(!NSIsEmptyRect(frame), "no menu opened");
    CHECK(NSIsEmptyRect(open_menu()), "the menu stays open");
    // The last poll still ends the menu.
    for (int i = 0; i < 3; i++) (void)blood_ui_poll(g_host, 5u, some, 64u);
    return frame;
}

// The same for a pull-down button of AppKit at `r` from the top left of the window.
static NSRect theirs(NSRect r) {
    NSView *view = g_window.contentView;
    CGFloat y = view.isFlipped ? r.origin.y : view.bounds.size.height - NSMaxY(r);
    NSPopUpButton *button = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(r.origin.x, y, r.size.width, r.size.height) pullsDown:YES];
    [button addItemsWithTitles:@[ @"Menu", @"One", @"Two", @"Three" ]];
    [view addSubview:button];
    __block NSRect frame = NSZeroRect;
    NSTimer *stop = [NSTimer timerWithTimeInterval:0.05 repeats:NO block:^(NSTimer *t) {
        (void)t;
        frame = open_menu();
        [button.menu cancelTrackingWithoutAnimation];
    }];
    [NSRunLoop.currentRunLoop addTimer:stop forMode:NSRunLoopCommonModes];
    [button performClick:nil];
    [button removeFromSuperview];
    CHECK(!NSIsEmptyRect(frame), "AppKit's menu didn't open");
    return frame;
}

static void same(NSRect a, NSRect b, const char *where) {
    CHECK(fabs(a.origin.x - b.origin.x) <= 0.5 && fabs(NSMaxY(a) - NSMaxY(b)) <= 0.5, "%s: ours is at %s, AppKit's at %s",
          where, NSStringFromRect(a).UTF8String, NSStringFromRect(b).UTF8String);
}

int main(void) {
    @autoreleasepool {
        start();
        const NSRect button = NSMakeRect(60, 200, 90, 24);
        // As `ui.menu_place` has it: 5 to the left, 3 under the button.
        const NSRect under = NSMakeRect(55, 227, 0, 27);
        for (NSScreen *screen in NSScreen.screens) {
            NSRect room = screen.visibleFrame;
            NSSize size = g_window.frame.size;
            const struct { const char *name; NSPoint at; } places[] = {
                { "with room", { NSMidX(room) - size.width / 2, NSMidY(room) - size.height / 2 } },
                { "without room below", { NSMidX(room) - size.width / 2, NSMinY(room) - 40 } },
                { "at the right edge", { NSMaxX(room) - 160, NSMidY(room) - size.height / 2 } },
            };
            for (size_t i = 0; i < sizeof places / sizeof *places; i++) {
                [g_window setFrameOrigin:places[i].at];
                same(ours(PULL_DOWN, under), theirs(button), places[i].name);
            }
            [g_window setFrameOrigin:places[0].at];
            NSRect at = ours(CONTEXT, NSMakeRect(40, 50, 0, 0));
            NSRect window = g_window.frame;
            CHECK(fabs(at.origin.x - window.origin.x - 40) <= 1 && fabs(NSMaxY(window) - NSMaxY(at) - 50) <= 6,
                  "a context menu is at %s in the window %s", NSStringFromRect(at).UTF8String, NSStringFromRect(window).UTF8String);
        }
        puts("ok");
    }
    return 0;
}

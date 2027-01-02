// Shortcuts of several presses in a menu that opens at a place: they end in one column with those of one press, without
// AppKit's own column. No menu shows.
//
//     menu_shortcuts [PICTURE.png]   // also opens it for a moment and keeps how it looks, with the first row selected
#include "harness.h"
#include <dlfcn.h>

NSMenu *ui_shell_test_popup(uint64_t host, uint32_t token, NSData *wire);
enum { ENABLED = 1, HAS_KEY = 4, SYMBOL = 8, RED = 16, CONTROL = 4 };

static NSMutableData *g_wire;
static void put(uint32_t value, NSUInteger bytes) { uint32_t le = NSSwapHostIntToLittle(value); [g_wire appendBytes:&le length:bytes]; }
static void put_text(const char *text) { put((uint32_t)strlen(text), 2); [g_wire appendBytes:text length:strlen(text)]; }
static void begin(void) { g_wire = [NSMutableData data]; put(2, 1); }
static void item(const char *title, uint32_t flags, uint32_t key, const char *symbol) {
    static uint32_t number;
    put(1, 1); put(flags | (key ? HAS_KEY : 0) | (symbol ? SYMBOL : 0), 1); put(++number, 4); put_text(title);
    if (key) { put(key, 4); put(CONTROL, 2); }
    if (symbol) put_text(symbol);
}

static CGFloat keys_end(NSMenuItem *row) {
    NSParagraphStyle *line = [row.attributedTitle attribute:NSParagraphStyleAttributeName atIndex:0 effectiveRange:NULL];
    return line.tabStops.firstObject.location;
}

typedef CGImageRef (*ListImage)(CGRect, CFArrayRef, CGWindowImageOption);
@interface NSMenu (Tracking)
- (void)highlightItem:(NSMenuItem *)item;
@end
static void keep_picture(NSMenu *menu, NSString *path) {
    ListImage image = (ListImage)dlsym(RTLD_DEFAULT, "CGWindowListCreateImageFromArray");
    CHECK(image);
    __block bool lit = false;
    NSTimer *steps = [NSTimer timerWithTimeInterval:0.15 repeats:YES block:^(NSTimer *t) {
        if (!lit) { lit = true; [menu highlightItem:[menu itemAtIndex:0]]; return; }
        [t invalidate];
        const void *ids[8];
        CFIndex n = 0;
        CGRect at = CGRectNull;
        for (NSWindow *w in NSApp.windows) {
            if (!w.isVisible || w == g_window || n == 8) continue;
            ids[n++] = (void *)(uintptr_t)w.windowNumber;
            if ([w.className isEqual:@"NSPopupMenuWindow"]) at = w.frame;
        }
        at.origin.y = NSMaxY(NSScreen.screens[0].frame) - NSMaxY(at);
        CGImageRef got = image(at, CFArrayCreate(NULL, ids, n, NULL), kCGWindowImageBoundsIgnoreFraming | kCGWindowImageBestResolution);
        NSImage *read = got ? [[NSImage alloc] initWithCGImage:got size:NSZeroSize] : nil;
        NSBitmapImageRep *pixels = [NSBitmapImageRep imageRepWithData:read.TIFFRepresentation];
        [[pixels representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:path atomically:YES];
        [menu cancelTrackingWithoutAnimation];
    }];
    [NSRunLoop.currentRunLoop addTimer:steps forMode:NSRunLoopCommonModes];
    [menu popUpMenuPositioningItem:nil atLocation:NSMakePoint(20, 40) inView:g_window.contentView];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        start();
        begin();
        item("Split Pane  ⌃B %", ENABLED, 0, "rectangle.split.3x1");
        item("Next Pane  ⌃B O", ENABLED, 0, NULL);
        item("Find", ENABLED, 'f', "magnifyingglass");
        item("Two  spaces", ENABLED, 0, NULL);
        item("Close Pane  ⌃B X", 0, 0, NULL);
        item("Reload", ENABLED, 57368, NULL);  // F5
        item("Delete  ⌘K ⌘D", ENABLED | RED, 0, "trash");
        NSMenu *menu = ui_shell_test_popup(g_host, 7u, g_wire);
        CHECK(menu.numberOfItems == 7);
        static NSString *const texts[] = { @"Split Pane\t⌃B %", @"Next Pane\t⌃B O", @"Find\t⌃F", nil, @"Close Pane\t⌃B X",
            @"Reload\t⌃F5", @"Delete\t⌘K ⌘D" };
        for (int i = 0; i < 7; i++) {
            NSMenuItem *row = [menu itemAtIndex:i];
            CHECK(row.keyEquivalent.length == 0, "AppKit makes room for the key of row %d", i);
            CHECK(texts[i] ? [row.attributedTitle.string isEqual:texts[i]] : !row.attributedTitle,
                  "row %d is %s", i, row.attributedTitle.string.UTF8String);
        }
        CHECK([[menu itemAtIndex:3].title isEqual:@"Two  spaces"]);
        CHECK([[menu itemAtIndex:0].accessibilityLabel isEqual:@"Split Pane  Control-B %"]);
        CHECK([[menu itemAtIndex:2].accessibilityLabel isEqual:@"Find  Control-F"]);
        const CGFloat plain = keys_end([menu itemAtIndex:1]), image = keys_end([menu itemAtIndex:0]);
        CHECK(plain > 0 && keys_end([menu itemAtIndex:4]) == plain && keys_end([menu itemAtIndex:5]) == plain);
        CHECK(image > 0 && keys_end([menu itemAtIndex:2]) == image && keys_end([menu itemAtIndex:6]) == image);
        // Titles beside an image start further in, by at least the widest image.
        CHECK(plain - image >= [menu itemAtIndex:0].image.size.width, "%g and %g", plain, image);
        // Without a column of AppKit only the images and the edges come on top. It has room for images beside every title.
        CGFloat rest = menu.size.width - plain - (plain - image);
        CHECK(rest > 28 && rest < 38, "the menu is %g wide, and the shortcuts end at %g", menu.size.width, plain);

        // A red row that is lit keeps its shortcut.
        [menu.delegate menu:menu willHighlightItem:[menu itemAtIndex:6]];
        CHECK([[menu itemAtIndex:6].attributedTitle.string isEqual:texts[6]]);
        [menu.delegate menu:menu willHighlightItem:nil];
        if (argc > 1) keep_picture(menu, @(argv[1]));

        // A menu with only single presses is AppKit's own affair.
        begin();
        item("Find", ENABLED, 'f', NULL);
        item("Rename…", ENABLED, 0, NULL);
        menu = ui_shell_test_popup(g_host, 8u, g_wire);
        CHECK([[menu itemAtIndex:0].keyEquivalent isEqual:@"f"] && ![menu itemAtIndex:0].attributedTitle);
        puts("ok");
    }
    return 0;
}

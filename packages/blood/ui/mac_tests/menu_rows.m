// The row of symbols in a menu, each with its own color, as for the tags of the Finder.
#include "harness.h"

enum { ASK_BAR = UI_ASK_BAR };

int main(void) {
    @autoreleasepool {
        start();
        // A menu named "M" with a row named "T" of one checked item, a red circle.
        static const uint8_t bar[] = { 2, 3, 1, 0, 'M', 0, 0, 7, 1, 0, 'T',
            1, 1 | 2 | 8 | 64, 1, 0, 0, 0, 1, 0, 'R', 11, 0, 'c', 'i', 'r', 'c', 'l', 'e', '.', 'f', 'i', 'l', 'l', 250, 20, 30, 4, 4 };
        CHECK(blood_ui_ask(g_host, ASK_BAR, 1u, bar, sizeof bar) == 1u);
        take(0u);
        NSMenuItem *row = NSApp.mainMenu.itemArray.firstObject.submenu.itemArray.firstObject;
        CHECK(row.submenu.presentationStyle == NSMenuPresentationStylePalette && row.submenu.numberOfItems == 1);
        NSMenuItem *red = row.submenu.itemArray.firstObject;
        CHECK([red.title isEqualToString:@"R"] && red.state == NSControlStateValueOn && red.image != nil);

        // Its middle has the color.
        NSBitmapImageRep *map = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:32 pixelsHigh:32 bitsPerSample:8
            samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:map];
        [red.image drawInRect:NSMakeRect(0, 0, 32, 32)];
        [NSGraphicsContext restoreGraphicsState];
        NSColor *middle = [map colorAtX:16 y:16];
        CHECK(middle.redComponent > 0.85 && middle.greenComponent < 0.3 && middle.blueComponent < 0.3, "%s", middle.description.UTF8String);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

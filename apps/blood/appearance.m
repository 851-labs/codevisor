#import <AppKit/AppKit.h>

extern void *blood_mac_nswindow(uint64_t host);

float codevisor_backing_scale(uint64_t host) {
    if (!host || !NSThread.isMainThread) return 1;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window ? (float)window.backingScaleFactor : 1;
}

uint64_t codevisor_dark_appearance(void) {
    @autoreleasepool {
        NSAppearance *appearance = NSApplication.sharedApplication.effectiveAppearance;
        NSAppearanceName best = [appearance bestMatchFromAppearancesWithNames:@[
            NSAppearanceNameAqua, NSAppearanceNameDarkAqua
        ]];
        return [best isEqualToString:NSAppearanceNameDarkAqua];
    }
}

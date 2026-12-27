#import <AppKit/AppKit.h>

uint64_t codevisor_dark_appearance(void) {
    @autoreleasepool {
        NSAppearance *appearance = NSApplication.sharedApplication.effectiveAppearance;
        NSAppearanceName best = [appearance bestMatchFromAppearancesWithNames:@[
            NSAppearanceNameAqua, NSAppearanceNameDarkAqua
        ]];
        return [best isEqualToString:NSAppearanceNameDarkAqua];
    }
}

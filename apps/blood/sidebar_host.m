#import "native_sidebar_menu.h"

extern void *blood_mac_nswindow(uint64_t host);

uint64_t codevisor_blood_sidebar(uint64_t host, float x, float y, const uint8_t *data, uint64_t length) {
    @autoreleasepool {
        if (!host || !data || !length || length > sidebarByteLimit) return 0;
        if (!isfinite(x) || !isfinite(y) || !NSThread.isMainThread || !NSApp) return 0;
        @try {
            NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
            __attribute__((objc_precise_lifetime)) NSView *view = window.contentView;
            if (![view isKindOfClass:NSView.class]) return 0;
            NSData *payload = [NSData dataWithBytes:data length:length];
            return presentSidebarMenu(view, NSMakePoint(x, y), payload);
        } @catch (NSException *exception) {
            return 0;
        }
    }
}

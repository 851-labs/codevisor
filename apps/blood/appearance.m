#import <AppKit/AppKit.h>
#include <math.h>

void codevisor_interrupt_reader(void) {
#ifdef CODEVISOR_INSTALLED
    extern void BloodInterruptReader(void);
    BloodInterruptReader();
#endif
}

extern void *blood_mac_nswindow(uint64_t host);

uint64_t codevisor_pointer_in_band(uint64_t host, float height) {
    if (!host || !NSThread.isMainThread || !isfinite(height) || height <= 0) return 0;
    @autoreleasepool {
        NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
        if (!(window.styleMask & NSWindowStyleMaskFullScreen)) return 0;
        NSRect frame = window.frame;
        NSPoint pointer = NSEvent.mouseLocation;
        return NSPointInRect(pointer, frame) && pointer.y >= NSMaxY(frame) - height;
    }
}

uint64_t codevisor_window_can_present(uint64_t host) {
    if (!host || !NSThread.isMainThread || NSApp.isHidden) return 0;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window.isVisible && !window.isMiniaturized;
}

uint64_t codevisor_window_visible(uint64_t host) {
    if (!host || !NSThread.isMainThread) return 0;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window.isVisible && !window.isMiniaturized && (window.occlusionState & NSWindowOcclusionStateVisible);
}

uint64_t codevisor_chat_focused(uint64_t host) {
    if (!codevisor_window_visible(host) || !NSApp.isActive) return 0;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window.isKeyWindow && !window.attachedSheet;
}

float codevisor_backing_scale(uint64_t host) {
    if (!host || !NSThread.isMainThread) return 1;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window ? (float)window.backingScaleFactor : 1;
}

uint64_t codevisor_reduce_transparency(void) {
    @autoreleasepool {
        return NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency;
    }
}

uint64_t codevisor_reduce_motion(void) {
    @autoreleasepool {
        return NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    }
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

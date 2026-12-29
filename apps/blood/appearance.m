#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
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

uint64_t codevisor_window_visible(uint64_t host) {
    if (!host || !NSThread.isMainThread) return 0;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window.isVisible && !window.isMiniaturized && (window.occlusionState & NSWindowOcclusionStateVisible);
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

static BOOL DrawImage(NSImage *icon, NSRect rect, uint8_t *pixels, size_t side, CGFloat scale) {
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!rgb) return 0;
    CGContextRef target = CGBitmapContextCreate(pixels, side, side, 8, side * 4, rgb,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(rgb);
    if (!target) return 0;
    CGContextScaleCTM(target, scale, scale);
    NSGraphicsContext *context = [NSGraphicsContext graphicsContextWithCGContext:target flipped:NO];
    if (!context) {
        CGContextRelease(target);
        return 0;
    }
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = context;
    [icon drawInRect:rect fromRect:NSZeroRect
           operation:NSCompositingOperationCopy fraction:1];
    [NSGraphicsContext restoreGraphicsState];
    CGContextRelease(target);
    return YES;
}

uint64_t codevisor_folder_icon(uint8_t *pixels, uint64_t length) {
    const size_t side = length == 15 * 15 * 4 ? 15 : 30;
    if (!pixels || length != side * side * 4 || !NSThread.isMainThread) return 0;
    if (@available(macOS 11.0, *)) {
        @autoreleasepool {
            NSImage *icon = [NSWorkspace.sharedWorkspace iconForContentType:UTTypeFolder];
            if (!icon.isValid) return 0;
            if (!DrawImage(icon, NSMakeRect(0, 0, 15, 15), pixels, side, side / 15.0)) return 0;
            for (size_t i = 0; i < length; i += 4) {
                unsigned alpha = pixels[i + 3];
                if (!alpha || alpha == 255) continue;
                for (size_t j = i; j < i + 3; j++)
                    pixels[j] = MIN(255u, (pixels[j] * 255u + alpha / 2u) / alpha);
            }
            return 1;
        }
    }
    return 0;
}

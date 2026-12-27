#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <math.h>

extern void *blood_mac_nswindow(uint64_t host);

float codevisor_backing_scale(uint64_t host) {
    if (!host || !NSThread.isMainThread) return 1;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window ? (float)window.backingScaleFactor : 1;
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

uint64_t codevisor_symbol_icon(const uint8_t *name, uint64_t count, float points, uint64_t weight,
                               uint64_t size, uint64_t scale, uint8_t *rgba, uint64_t length) {
    if (!NSThread.isMainThread || !name || !count || count > 128 || !rgba ||
        !size || size > 64 || (scale != 1 && scale != 2) ||
        !isfinite(points) || points <= 0 || points > size || weight > 3) return 0;
    size_t side = size * scale;
    if (length != side * side * 4) return 0;
    if (@available(macOS 11.0, *)) {
        @autoreleasepool {
            NSString *key = [[NSString alloc] initWithBytes:name length:count encoding:NSUTF8StringEncoding];
            if (!key) return 0;
            NSImage *base = [NSImage imageWithSystemSymbolName:key accessibilityDescription:nil];
            if (!base) return 0;
            NSFontWeight weights[] = { NSFontWeightRegular, NSFontWeightMedium, NSFontWeightSemibold, NSFontWeightBold };
            NSImageSymbolConfiguration *config =
                [NSImageSymbolConfiguration configurationWithPointSize:points weight:weights[weight]];
            NSImage *icon = [base imageWithSymbolConfiguration:config];
            NSSize natural = icon.size;
            if (!(natural.width > 0 && natural.height > 0)) return 0;
            CGFloat x = ceil((side - natural.width * scale) / 2) / scale;
            CGFloat y = floor((side - natural.height * scale) / 2) / scale;
            NSRect rect = NSMakeRect(x, y, natural.width, natural.height);
            return DrawImage(icon, rect, rgba, side, scale);
        }
    }
    return 0;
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

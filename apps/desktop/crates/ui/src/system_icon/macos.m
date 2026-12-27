#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <math.h>

static NSRect CenteredRect(NSSize size, CGFloat factor, CGFloat side) {
    CGFloat width = size.width * factor;
    CGFloat height = size.height * factor;
    return NSMakeRect((side - width) * 0.5, (side - height) * 0.5, width, height);
}

static bool DrawIcon(NSImage *icon, uint8_t *pixels, uint32_t edge, CGFloat scale, NSRect target) {
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!rgb) return false;
    CGContextRef bitmap = CGBitmapContextCreate(pixels, edge, edge, 8, edge * 4, rgb,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(rgb);
    if (!bitmap) return false;
    CGContextScaleCTM(bitmap, scale, scale);
    NSGraphicsContext *context = [NSGraphicsContext graphicsContextWithCGContext:bitmap flipped:NO];
    if (context) {
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = context;
        [icon drawInRect:target fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1];
        [NSGraphicsContext restoreGraphicsState];
    }
    CGContextRelease(bitmap);
    return context != nil;
}

bool CVDrawFolderIcon(uint8_t *pixels, uint32_t edge, double scale) {
    if (![NSThread isMainThread] || !pixels || !edge || !isfinite(scale) || scale <= 0) return false;
    if (@available(macOS 11.0, *)) {
        @autoreleasepool {
            NSImage *icon = [NSWorkspace.sharedWorkspace iconForContentType:UTTypeFolder];
            NSSize size = icon.size;
            if (size.width <= 0 || size.height <= 0) return false;
            CGFloat side = edge / scale;
            CGFloat factor = side / MAX(size.width, size.height);
            return DrawIcon(icon, pixels, edge, scale, CenteredRect(size, factor, side));
        }
    }
    return false;
}

bool CVDrawSystemIcon(const char *name, uint8_t *pixels, uint32_t edge,
                      double points, double scale, uint16_t weight, bool natural) {
    if (![NSThread isMainThread] || !edge || !points || !scale) return false;
    if (@available(macOS 11.0, *)) {
        @autoreleasepool {
            NSString *key = [NSString stringWithUTF8String:name];
            NSImage *base = [NSImage imageWithSystemSymbolName:key accessibilityDescription:nil];
            if (!base) return false;
            NSFontWeight style = weight >= 700 ? NSFontWeightBold :
                                 weight >= 600 ? NSFontWeightSemibold :
                                 weight >= 500 ? NSFontWeightMedium : NSFontWeightRegular;
            NSImageSymbolConfiguration *config =
                [NSImageSymbolConfiguration configurationWithPointSize:points weight:style];
            NSImage *icon = [base imageWithSymbolConfiguration:config];
            NSSize size = icon.size;
            if (size.width <= 0 || size.height <= 0) return false;
            CGFloat factor = natural ? scale : MIN(scale, edge / MAX(size.width, size.height));
            NSRect target = CenteredRect(size, factor, edge);
            if (natural) {
                target.origin.x = ceil(target.origin.x);
                target.origin.y = floor(target.origin.y);
            }
            return DrawIcon(icon, pixels, edge, 1, target);
        }
    }
    return false;
}

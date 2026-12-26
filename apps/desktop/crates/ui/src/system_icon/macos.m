#import <AppKit/AppKit.h>

bool CVDrawSystemIcon(const char *name, uint8_t *pixels, uint32_t edge,
                      double points, double scale, uint16_t weight) {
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
            CGFloat factor = MIN(scale, edge / MAX(size.width, size.height));
            CGFloat width = size.width * factor;
            CGFloat height = size.height * factor;
            NSRect target = NSMakeRect((edge - width) * 0.5, (edge - height) * 0.5, width, height);
            CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
            CGContextRef bitmap = CGBitmapContextCreate(pixels, edge, edge, 8, edge * 4, rgb,
                kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
            CGColorSpaceRelease(rgb);
            if (!bitmap) return false;
            [NSGraphicsContext saveGraphicsState];
            NSGraphicsContext.currentContext =
                [NSGraphicsContext graphicsContextWithCGContext:bitmap flipped:NO];
            [icon drawInRect:target fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1];
            [NSGraphicsContext restoreGraphicsState];
            CGContextRelease(bitmap);
            return true;
        }
    }
    return false;
}

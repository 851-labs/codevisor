#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static NSString *const SVGNamespace = @"http://www.w3.org/2000/svg";
static const NSUInteger MaxSVGBytes = 2 * 1024 * 1024;
static const NSUInteger MaxSide = 384;
static const NSUInteger BadgeSide = 18;
static const NSUInteger BadgeScale = 3;

static NSXMLDocument *MascotSVG(NSData *source) {
    static const char prefix[] = "<svg ";
    if (source.length < sizeof(prefix) - 1) return nil;
    const void *bytes = source.bytes;
    if (!bytes || memcmp(bytes, prefix, sizeof(prefix) - 1) != 0) return nil;

    NSError *error = nil;
    NSXMLDocument *document = [[NSXMLDocument alloc] initWithData:source
        options:NSXMLNodeLoadExternalEntitiesNever error:&error];
    if (!document || error) return nil;
    NSXMLElement *root = document.rootElement;
    if (![root.name isEqualToString:@"svg"] || ![root.URI isEqualToString:SVGNamespace]) return nil;

    NSString *width = [root attributeForName:@"width"].stringValue;
    NSString *height = [root attributeForName:@"height"].stringValue;
    NSInteger side = width.integerValue;
    if (side <= 0 || (NSUInteger)side > MaxSide) return nil;
    if (![width isEqualToString:height] || ![width isEqualToString:@(side).stringValue]) return nil;
    return document;
}

static BOOL MatchesElement(NSXMLElement *element, NSString *name, NSDictionary<NSString *, NSString *> *attributes) {
    if (![element.name isEqualToString:name] || ![element.URI isEqualToString:SVGNamespace]) return NO;
    if (element.attributes.count != attributes.count) return NO;
    for (NSString *key in attributes) {
        if (![[element attributeForName:key].stringValue isEqualToString:attributes[key]]) return NO;
    }
    return YES;
}

static BOOL ReadSwatchStop(NSXMLElement *stop, double expectedOffset, CGFloat *rgba) {
    if (stop.childCount || stop.attributes.count != 2) return NO;
    if (![stop.name isEqualToString:@"stop"] || ![stop.URI isEqualToString:SVGNamespace]) return NO;
    NSString *offset = [stop attributeForName:@"offset"].stringValue;
    if (!offset.length) return NO;
    NSScanner *scanner = [NSScanner scannerWithString:offset];
    double position;
    if (![scanner scanDouble:&position] || !scanner.isAtEnd || position != expectedOffset) return NO;

    NSString *hex = [stop attributeForName:@"stop-color"].stringValue;
    if (hex.length != 7) return NO;
    const char *text = hex.UTF8String;
    if (!text || text[0] != '#' || strspn(text + 1, "0123456789abcdefABCDEF") != 6) return NO;
    unsigned long rgb = strtoul(text + 1, NULL, 16);
    rgba[0] = (rgb >> 16) / 255.0;
    rgba[1] = ((rgb >> 8) & 255) / 255.0;
    rgba[2] = (rgb & 255) / 255.0;
    rgba[3] = 1;
    return YES;
}

static NSData *SwatchComponents(NSXMLElement *root) {
    if (root.attributes.count != 2) return nil;
    NSArray<__kindof NSXMLNode *> *parts = [root nodesForXPath:@"*" error:NULL];
    if (parts.count != 2) return nil;
    NSXMLElement *gradient = parts[0], *circle = parts[1];
    if (!MatchesElement(gradient, @"linearGradient", @{@"id": @"fill", @"x2": @"0", @"y2": @"1"})) return nil;

    double width = [root attributeForName:@"width"].stringValue.doubleValue;
    NSString *radius = [NSString stringWithFormat:@"%g", width / 2];
    if (circle.childCount || !MatchesElement(circle, @"circle", @{
        @"cx": radius, @"cy": radius, @"r": radius, @"fill": @"url(#fill)"
    })) return nil;

    NSArray<__kindof NSXMLNode *> *stops = [gradient nodesForXPath:@"*" error:NULL];
    if (stops.count < 2) return nil;
    NSMutableData *colors = [NSMutableData dataWithLength:stops.count * 4 * sizeof(CGFloat)];
    CGFloat *components = colors.mutableBytes;
    if (!components) return nil;
    for (NSUInteger i = 0; i < stops.count; i++) {
        double offset = (double)i / (stops.count - 1);
        if (!ReadSwatchStop(stops[i], offset, components + 4 * i)) return nil;
    }
    return colors;
}

static CGContextRef CreateBitmap(NSUInteger side, void *bytes) {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return NULL;

    CGBitmapInfo format = (CGBitmapInfo)kCGImageAlphaPremultipliedLast | (CGBitmapInfo)kCGImageByteOrder32Big;
    @try {
        return CGBitmapContextCreate(bytes, side, side, 8, side * 4, space, format);
    } @finally {
        CGColorSpaceRelease(space);
    }
}

static void DrawSVG(CGContextRef bitmap, NSImage *image, CGRect rect) {
    NSGraphicsContext *graphics = [NSGraphicsContext graphicsContextWithCGContext:bitmap flipped:NO];
    graphics.imageInterpolation = NSImageInterpolationHigh;
    [NSGraphicsContext saveGraphicsState];
    @try {
        NSGraphicsContext.currentContext = graphics;
        [image drawInRect:rect];
    } @finally {
        [NSGraphicsContext restoreGraphicsState];
    }
}

static CGImageRef CreateCenterSamples(CGContextRef samples, NSUInteger side) {
    CGContextRef reduced = CreateBitmap(side, NULL);
    if (!reduced) return NULL;

    @try {
        const uint32_t *source = CGBitmapContextGetData(samples);
        uint32_t *output = CGBitmapContextGetData(reduced);
        if (!source || !output) return NULL;

        NSUInteger sourceStride = CGBitmapContextGetBytesPerRow(samples) / sizeof(*source);
        NSUInteger outputStride = CGBitmapContextGetBytesPerRow(reduced) / sizeof(*output);
        NSUInteger center = BadgeScale / 2;
        for (NSUInteger y = 0; y < side; y++) {
            const uint32_t *row = source + (y * BadgeScale + center) * sourceStride;
            for (NSUInteger x = 0; x < side; x++) {
                output[y * outputStride + x] = row[x * BadgeScale + center];
            }
        }

        return CGBitmapContextCreateImage(reduced);
    } @finally {
        CGContextRelease(reduced);
    }
}

static BOOL DrawBadge(CGContextRef bitmap, NSImage *image, CGRect rect) {
    NSUInteger side = (NSUInteger)rect.size.width;
    NSUInteger expanded = side * BadgeScale;
    CGContextRef samples = CreateBitmap(expanded, NULL);
    if (!samples) return NO;

    CGImageRef raster = NULL;
    @try {
        CGRect bounds = CGRectMake(0, 0, expanded, expanded);
        CGContextClearRect(samples, bounds);
        DrawSVG(samples, image, bounds);
        CGContextFlush(samples);
        raster = CreateCenterSamples(samples, side);
        if (!raster) return NO;

        CGContextDrawImage(bitmap, rect, raster);
        return YES;
    } @finally {
        if (raster) CGImageRelease(raster);
        CGContextRelease(samples);
    }
}

static CGRect PortraitRect(CGFloat side) {
    CGFloat size = round(side * 1.32);
    CGFloat left = round((size - side) / 2);
    CGFloat top = left - round(side * 0.12);
    return CGRectMake(-left, side + top - size, size, size);
}

static BOOL DrawCircle(CGContextRef bitmap, NSImage *portrait, NSUInteger side, const CGFloat *colors, size_t count) {

    CGContextAddEllipseInRect(bitmap, CGRectMake(0, 0, side, side));
    CGContextClip(bitmap);
    CGContextBeginTransparencyLayer(bitmap, NULL);
    @try {
        for (NSUInteger y = 0; y < side; y++) {
            CGFloat progress = (y + 0.5) * (count - 1) / side;
            NSUInteger index = (NSUInteger)progress;
            CGFloat fraction = progress - index;
            const CGFloat *start = colors + index * 4;
            CGFloat rgb[3];
            for (NSUInteger channel = 0; channel < 3; channel++) {
                rgb[channel] = start[channel] + (start[channel + 4] - start[channel]) * fraction;
            }
            CGContextSetRGBFillColor(bitmap, rgb[0], rgb[1], rgb[2], 1);
            CGContextFillRect(bitmap, CGRectMake(0, side - y - 1, side, 1));
        }
        if (!portrait) return YES;

        CGRect rect = PortraitRect(side);
        if (side == BadgeSide) return DrawBadge(bitmap, portrait, rect);

        DrawSVG(bitmap, portrait, rect);
        return YES;
    } @finally {
        CGContextEndTransparencyLayer(bitmap);
    }
}

static void Unpremultiply(NSMutableData *pixels) {
    uint8_t *rgba = pixels.mutableBytes;
    NSUInteger length = pixels.length;
    for (NSUInteger i = 0; i < length; i += 4) {
        unsigned alpha = rgba[i + 3];
        if (alpha == 0 || alpha == 255) continue;
        for (NSUInteger c = i; c < i + 3; c++) {
            unsigned value = (rgba[c] * 255 + alpha / 2) / alpha;
            rgba[c] = (uint8_t)MIN(value, 255u);
        }
    }
}

static BOOL RenderAvatar(NSData *source, NSUInteger side, BOOL portrait, void *bytes) {
    NSXMLDocument *document = MascotSVG(source);
    if (!document) return NO;

    CGContextRef bitmap = CreateBitmap(side, bytes);
    if (!bitmap) return NO;

    @try {
        if (!portrait) {
            NSData *colors = SwatchComponents(document.rootElement);
            if (colors) return DrawCircle(bitmap, nil, side, colors.bytes, colors.length / (4 * sizeof(CGFloat)));
        }

        NSImage *image = [[NSImage alloc] initWithData:source];
        if (!image.valid) return NO;
        NSSize size = image.size;
        if (size.width != size.height || size.width <= 0 || size.width > MaxSide) return NO;
        image.cacheMode = NSImageCacheNever;

        if (portrait) {
            CGFloat light = 0xf7 / 255.0, dark = 0xe0 / 255.0;
            CGFloat background[] = {light, light, light, 1, dark, dark, dark, 1};
            return DrawCircle(bitmap, image, side, background, 2);
        }
        DrawSVG(bitmap, image, CGRectMake(0, 0, side, side));
        return YES;
    } @finally {
        CGContextFlush(bitmap);
        CGContextRelease(bitmap);
    }
}

NSData *BloodAvatar(NSData *svg, NSUInteger side, BOOL portrait) {
    if (side == 0 || side > MaxSide) return nil;

    @autoreleasepool {
        NSData *source;
        NSMutableData *pixels;
        @try {
            if (![svg isKindOfClass:NSData.class] || svg.length == 0 || svg.length > MaxSVGBytes) return nil;
            source = [svg copy];
            pixels = [NSMutableData dataWithLength:side * side * 4];
            if (!pixels || !RenderAvatar(source, side, portrait, pixels.mutableBytes)) return nil;

            Unpremultiply(pixels);
            return pixels;
        } @catch (NSException *exception) {
            return nil;
        }
    }
}

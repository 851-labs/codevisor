#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

static NSURL *file_url(const uint8_t *bytes, uint64_t count) {
    if (!count || memchr(bytes, 0, count)) return nil;
    NSString *name = [[NSString alloc] initWithBytes:bytes length:count encoding:NSUTF8StringEncoding];
    return name ? [NSURL fileURLWithPath:name] : nil;
}

uint64_t cv_markup_open(const uint8_t *bytes, uint64_t count) {
    @autoreleasepool {
        NSURL *url = file_url(bytes, count);
        CGImageSourceRef file = url ? CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL) : NULL;
        if (!file) return 0;
        NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(file, 0, NULL));
        size_t width = [info[(id)kCGImagePropertyPixelWidth] unsignedLongValue];
        size_t height = [info[(id)kCGImagePropertyPixelHeight] unsignedLongValue];
        if (!width || !height || width > 16384 || height > 16384 || width * height > 32000000) {
            CFRelease(file);
            return 0;
        }
        NSDictionary *options = @{
            (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
            (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
            (id)kCGImageSourceThumbnailMaxPixelSize: @(MAX(width, height))
        };
        CGImageRef image = CGImageSourceCreateThumbnailAtIndex(file, 0, (__bridge CFDictionaryRef)options);
        CFRelease(file);
        if (!image) return 0;
        width = CGImageGetWidth(image);
        height = CGImageGetHeight(image);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(NULL, width, height, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
        CGColorSpaceRelease(space);
        if (ctx) {
            CGContextDrawImage(ctx, CGRectMake(0, 0, width, height), image);
            CGContextTranslateCTM(ctx, 0, height);
            CGContextScaleCTM(ctx, 1, -1);
            CGContextSetLineCap(ctx, kCGLineCapRound);
            CGContextSetLineJoin(ctx, kCGLineJoinRound);
        }
        CGImageRelease(image);
        return (uintptr_t)ctx;
    }
}
void cv_markup_draw(uint64_t handle, uint32_t rgb, float width, const float *xy, uint64_t count) {
    CGContextRef ctx = (CGContextRef)(uintptr_t)handle;
    if (!ctx || count < 4 || count % 2) return;
    const size_t w = CGBitmapContextGetWidth(ctx), h = CGBitmapContextGetHeight(ctx);
    CGContextSetRGBStrokeColor(ctx, ((rgb >> 16) & 255)/255., ((rgb >> 8) & 255)/255., (rgb & 255)/255., 1.);
    CGContextSetLineWidth(ctx, width * MIN(w, h));
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, xy[0] * w, xy[1] * h);
    for (uint64_t i = 2; i < count; i += 2) CGContextAddLineToPoint(ctx, xy[i] * w, xy[i + 1] * h);
    CGContextStrokePath(ctx);
}
uint64_t cv_markup_save(uint64_t handle, const uint8_t *bytes, uint64_t count) {
    @autoreleasepool {
        NSURL *url = file_url(bytes, count);
        if (!url) return 0;
        CGImageRef result = CGBitmapContextCreateImage((CGContextRef)(uintptr_t)handle);
        if (!result) return 0;
        NSMutableData *png = [NSMutableData data];
        CGImageDestinationRef out = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)png, CFSTR("public.png"), 1, NULL);
        if (out) CGImageDestinationAddImage(out, result, NULL);
        CGImageRelease(result);
        bool ok = out && CGImageDestinationFinalize(out);
        if (out) CFRelease(out);
        return ok && [png writeToURL:url options:NSDataWritingAtomic error:nil];
    }
}
void cv_markup_close(uint64_t handle) { CGContextRelease((CGContextRef)(uintptr_t)handle); }

uint64_t cv_markup_width(uint64_t handle) {
    return CGBitmapContextGetWidth((CGContextRef)(uintptr_t)handle);
}

uint64_t cv_markup_height(uint64_t handle) {
    return CGBitmapContextGetHeight((CGContextRef)(uintptr_t)handle);
}

uint64_t cv_markup_frame(uint64_t w, uint64_t h, const uint8_t *bgra, uint64_t len) {
    if (!bgra || !w || !h || w > 8192 || h > 8192 || len != w * h * 4) return 0;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, w * 4, space,
        (CGBitmapInfo)kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(space);
    if (ctx) memcpy(CGBitmapContextGetData(ctx), bgra, len);
    return (uintptr_t)ctx;
}

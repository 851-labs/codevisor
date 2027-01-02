#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

uint64_t cv_pixels_open(const uint8_t *bytes, uint64_t count) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:count freeWhenDone:NO];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
        if (source) CFRelease(source);
        if (!image) return 0;
        const size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef canvas = CGBitmapContextCreate(NULL, w, h, 8, w * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
        CGColorSpaceRelease(space);
        if (canvas) CGContextDrawImage(canvas, CGRectMake(0, 0, w, h), image);
        CGImageRelease(image);
        return (uintptr_t)canvas;
    }
}
uint64_t cv_pixels_width(uint64_t handle) { return CGBitmapContextGetWidth((CGContextRef)(uintptr_t)handle); }
uint64_t cv_pixels_height(uint64_t handle) { return CGBitmapContextGetHeight((CGContextRef)(uintptr_t)handle); }
static void unpremultiply(uint8_t *rgba, uint64_t count) {
    for (uint64_t i = 0; i < count; i += 4) {
        const uint32_t a = rgba[i + 3];
        if (a == 0 || a == 255) continue;
        for (int c = 0; c < 3; ++c) rgba[i + c] = (uint8_t)MIN(255u, rgba[i + c] * 255u / a);
    }
}
uint64_t cv_pixels_copy(uint64_t handle, uint8_t *out, uint64_t count) {
    CGContextRef canvas = (CGContextRef)(uintptr_t)handle;
    if (count != CGBitmapContextGetBytesPerRow(canvas) * CGBitmapContextGetHeight(canvas)) return 0;
    memcpy(out, CGBitmapContextGetData(canvas), count);
    unpremultiply(out, count);
    return 1;
}
void cv_pixels_close(uint64_t handle) { CGContextRelease((CGContextRef)(uintptr_t)handle); }

#import <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>
#include <stdint.h>

bool cv_fit_image(const uint8_t *src, size_t length, uint32_t width, uint32_t height,
                  uint8_t *out, size_t capacity, uint32_t w, uint32_t h, uint32_t rgba) {
    if (!src || !out || !width || !height || !w || !h ||
        (uint64_t)width * height > SIZE_MAX / 4 || length != (size_t)width * height * 4 ||
        (uint64_t)w * h > 12 * 1024 * 1024 || capacity != (size_t)w * h * 4) return false;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return false;
    CGDataProviderRef data = CGDataProviderCreateWithData(NULL, src, length, NULL);
    CGImageRef image = data ? CGImageCreate(width, height, 8, 32, width * 4, space,
        kCGBitmapByteOrder32Little | kCGImageAlphaFirst, data, NULL, true, kCGRenderingIntentDefault) : NULL;
    CGContextRef context = image ? CGBitmapContextCreate(out, w, h, 8, w * 4, space,
        (CGBitmapInfo)kCGImageAlphaPremultipliedLast) : NULL;
    const bool success = context != NULL;
    if (context) {
        CGRect bounds = CGRectMake(0, 0, w, h);
        CGContextSetRGBFillColor(context, (rgba >> 24) / 255., ((rgba >> 16) & 255) / 255.,
                                 ((rgba >> 8) & 255) / 255., 1.);
        CGContextFillRect(context, bounds);
        CGContextDrawImage(context, bounds, image);
        CGContextRelease(context);
    }
    if (image) CGImageRelease(image);
    if (data) CGDataProviderRelease(data);
    CGColorSpaceRelease(space);
    return success;
}

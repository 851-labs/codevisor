#import <CoreGraphics/CoreGraphics.h>
#include <stdint.h>

uint64_t codevisor_image_fitting(void) {
    return 1;
}

uint64_t codevisor_fit_image(const uint8_t *rgba, uint64_t bytes, uint64_t width, uint64_t height,
                            uint64_t w, uint64_t h, uint64_t rgb, uint8_t *out, uint64_t capacity) {
    if (!rgba || !out || !width || !height || !w || !h ||
        width > 2048 || height > 2048 || w > 8192 || h > 8192 ||
        bytes != width * height * 4 || capacity != w * h * 4 || w * h > 4 * 1024 * 1024) return 0;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return 0;
    CGDataProviderRef data = CGDataProviderCreateWithData(NULL, rgba, bytes, NULL);
    CGImageRef image = data ? CGImageCreate(width, height, 8, 32, width * 4, space,
        (CGBitmapInfo)kCGImageAlphaLast, data, NULL, true, kCGRenderingIntentDefault) : NULL;
    CGContextRef context = image ? CGBitmapContextCreate(out, w, h, 8, w * 4, space,
        (CGBitmapInfo)kCGImageAlphaPremultipliedLast) : NULL;
    const uint64_t success = context != NULL;
    if (context) {
        CGRect bounds = CGRectMake(0, 0, w, h);
        CGContextSetRGBFillColor(context, ((rgb >> 16) & 255) / 255., ((rgb >> 8) & 255) / 255.,
                                 (rgb & 255) / 255., 1.);
        CGContextFillRect(context, bounds);
        CGContextDrawImage(context, bounds, image);
        CGContextRelease(context);
    }
    if (image) CGImageRelease(image);
    if (data) CGDataProviderRelease(data);
    CGColorSpaceRelease(space);
    return success;
}

#import <AVFoundation/AVFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

static NSURL *file_url(const uint8_t *bytes, uint64_t count) {
    if (!count || memchr(bytes, 0, count)) return nil;
    NSString *name = [[NSString alloc] initWithBytes:bytes length:count encoding:NSUTF8StringEncoding];
    return name ? [NSURL fileURLWithPath:name] : nil;
}

static CGContextRef drawing_on(CGImageRef image) {
    size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, width, height, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!ctx) return NULL;
    CGContextDrawImage(ctx, CGRectMake(0, 0, width, height), image);
    CGContextTranslateCTM(ctx, 0, height);
    CGContextScaleCTM(ctx, 1, -1);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    return ctx;
}

uint64_t cv_markup_open_video(const uint8_t *bytes, uint64_t count, uint64_t side) {
    @autoreleasepool {
        NSURL *url = file_url(bytes, count);
        if (!url || !side) return 0;
        AVAssetImageGenerator *maker = [AVAssetImageGenerator assetImageGeneratorWithAsset:[AVURLAsset assetWithURL:url]];
        maker.appliesPreferredTrackTransform = YES;
        maker.maximumSize = CGSizeMake(side, side);
        __block CGImageRef image = NULL;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [maker generateCGImageAsynchronouslyForTime:kCMTimeZero completionHandler:^(CGImageRef got, CMTime at, NSError *error) {
            (void)at;
            (void)error;
            image = CGImageRetain(got);
            dispatch_semaphore_signal(done);
        }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC))) {
            [maker cancelAllCGImageGeneration];
            return 0;
        }
        CGContextRef ctx = image ? drawing_on(image) : NULL;
        CGImageRelease(image);
        return (uintptr_t)ctx;
    }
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
        CGContextRef ctx = drawing_on(image);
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

uint32_t cv_markup_pixel(uint64_t handle, uint64_t x, uint64_t y) {
    CGContextRef ctx = (CGContextRef)(uintptr_t)handle;
    if (!ctx || x >= CGBitmapContextGetWidth(ctx) || y >= CGBitmapContextGetHeight(ctx)) return 0;
    const uint8_t *row = (const uint8_t *)CGBitmapContextGetData(ctx) + y * CGBitmapContextGetBytesPerRow(ctx);
    const uint8_t *p = row + x * 4;
    uint32_t a = p[3];
    if (!a) return 0;
    uint32_t r = MIN(255u, p[0] * 255u / a), g = MIN(255u, p[1] * 255u / a), b = MIN(255u, p[2] * 255u / a);
    return a << 24 | r << 16 | g << 8 | b;
}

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

static CGContextRef render_page(CGPDFPageRef page) {
    CGRect crop = CGPDFPageGetBoxRect(page, kCGPDFCropBox);
    if (!isfinite(crop.size.width) || !isfinite(crop.size.height) || CGRectIsEmpty(crop)) return NULL;
    int angle = CGPDFPageGetRotationAngle(page);
    double width = angle % 180 ? crop.size.height : crop.size.width;
    double height = angle % 180 ? crop.size.width : crop.size.height;
    double longest = MAX(width, height);
    size_t w = MAX(1, round(2048 * (width / longest)));
    size_t h = MAX(1, round(2048 * (height / longest)));
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return NULL;
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!ctx) return NULL;
    CGRect bounds = CGRectMake(0, 0, w, h);
    CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
    CGContextFillRect(ctx, bounds);
    CGContextScaleCTM(ctx, w / width, h / height);
    CGRect points = CGRectMake(0, 0, width, height);
    CGContextConcatCTM(ctx, CGPDFPageGetDrawingTransform(page, kCGPDFCropBox, points, 0, true));
    CGContextDrawPDFPage(ctx, page);
    return ctx;
}

uint64_t cv_markup_pdf(const uint8_t *path, uint64_t len, uint64_t index, const uint8_t *out, uint64_t size) {
    @autoreleasepool {
        NSURL *url = file_url(path, len);
        CGPDFDocumentRef pdf = url ? CGPDFDocumentCreateWithURL((__bridge CFURLRef)url) : NULL;
        if (!pdf) return 0;
        size_t pages = CGPDFDocumentIsUnlocked(pdf) ? CGPDFDocumentGetNumberOfPages(pdf) : 0;
        CGPDFPageRef page = index && index <= pages ? CGPDFDocumentGetPage(pdf, index) : NULL;
        CGContextRef image = page ? render_page(page) : NULL;
        CGPDFDocumentRelease(pdf);
        if (!image) return 0;
        uint64_t saved = cv_markup_save((uintptr_t)image, out, size);
        CGContextRelease(image);
        return saved ? pages : 0;
    }
}

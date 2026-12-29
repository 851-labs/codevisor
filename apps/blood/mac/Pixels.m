#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <string.h>

NSData *BloodDecode(NSData *input, NSUInteger maxWidth, NSUInteger maxHeight,
                    NSUInteger *width, NSUInteger *height);
NSData *BloodClipboardPNG(NSData *input);
NSData *BloodResize(NSData *rgba, NSUInteger w, NSUInteger h, NSUInteger targetW, NSUInteger targetH);

static const NSUInteger byteLimit = 32 * 1024 * 1024;
static const NSUInteger clipboardByteLimit = 64 * 1024 * 1024;
static const NSUInteger pixelLimit = 48000000;
static const NSUInteger sourceEdge = 32768;
static const NSUInteger pictureEdge = 2048;

typedef struct {
    NSUInteger width;
    NSUInteger height;
} PixelSize;

typedef struct {
    PixelSize size;
    CGImagePropertyOrientation orientation;
} FrameLayout;

static NSUInteger MinimumThumbnailEdge(PixelSize size) {
    NSUInteger shortEdge = MIN(size.width, size.height);
    return 1 + (MAX(size.width, size.height) - 1) / shortEdge;
}

static BOOL ValidSize(PixelSize size) {
    if (!size.width || !size.height || MAX(size.width, size.height) > sourceEdge) return NO;
    return size.width <= pixelLimit / size.height && MinimumThumbnailEdge(size) <= pictureEdge;
}

static PixelSize OrientedSize(PixelSize size, CGImagePropertyOrientation orientation) {
    if (orientation < kCGImagePropertyOrientationLeftMirrored) return size;
    return (PixelSize){ size.height, size.width };
}

static PixelSize Fit(PixelSize size, PixelSize bounds) {
    NSUInteger w = size.width, h = size.height;
    if (w <= bounds.width && h <= bounds.height) return size;

    if (bounds.width * h <= bounds.height * w) {
        NSUInteger height = (bounds.width * h + w / 2) / w;
        return (PixelSize){ bounds.width, MAX(1UL, height) };
    }
    NSUInteger width = (bounds.height * w + h / 2) / h;
    return (PixelSize){ MAX(1UL, width), bounds.height };
}

static BOOL ValidOrientation(NSUInteger direction) {
    return direction >= kCGImagePropertyOrientationUp && direction <= kCGImagePropertyOrientationLeft;
}

static uint16_t ReadUInt16(const uint8_t *bytes, BOOL littleEndian) {
    uint16_t value;
    memcpy(&value, bytes, sizeof(value));
    return littleEndian ? CFSwapInt16LittleToHost(value) : CFSwapInt16BigToHost(value);
}

static uint32_t ReadUInt32(const uint8_t *bytes, BOOL littleEndian) {
    uint32_t value;
    memcpy(&value, bytes, sizeof(value));
    return littleEndian ? CFSwapInt32LittleToHost(value) : CFSwapInt32BigToHost(value);
}

static BOOL ReadExifOrientation(const uint8_t *bytes, NSUInteger length, NSUInteger *direction) {
    if (length >= 6 && !memcmp(bytes, "Exif\0\0", 6)) {
        bytes += 6;
        length -= 6;
    }
    if (length < 8) return NO;
    BOOL littleEndian = !memcmp(bytes, "II", 2);
    if (!littleEndian && memcmp(bytes, "MM", 2)) return NO;
    if (ReadUInt16(bytes + 2, littleEndian) != 42) return NO;

    NSUInteger offset = ReadUInt32(bytes + 4, littleEndian);
    const NSUInteger directoryOverhead = 2 + 4, entrySize = 12;
    if (offset < 8 || (offset & 1) || offset > length - directoryOverhead) return NO;
    NSUInteger count = ReadUInt16(bytes + offset, littleEndian);
    if (count > (length - offset - directoryOverhead) / entrySize) return NO;

    const uint16_t orientationTag = 0x0112, tiffShort = 3;
    const uint8_t *entry = bytes + offset + 2;
    for (NSUInteger i = 0; i < count; i++, entry += entrySize) {
        if (ReadUInt16(entry, littleEndian) != orientationTag) continue;
        if (*direction) return NO;
        if (ReadUInt16(entry + 2, littleEndian) != tiffShort || ReadUInt32(entry + 4, littleEndian) != 1) return NO;
        *direction = ReadUInt16(entry + 8, littleEndian);
        if (!ValidOrientation(*direction)) return NO;
    }
    return YES;
}

static BOOL ReadWebPOrientation(const uint8_t *bytes, NSUInteger length, NSUInteger *direction) {
    if (length & 1) return NO;
    BOOL hasExif = NO;
    NSUInteger offset = 0;
    while (offset < length) {
        if (length - offset < 8) return NO;
        const uint8_t *chunk = bytes + offset;
        NSUInteger size = ReadUInt32(chunk + 4, YES);
        offset += 8;
        if (size > length - offset) return NO;
        if (!memcmp(chunk, "EXIF", 4)) {
            if (hasExif || !ReadExifOrientation(chunk + 8, size, direction)) return NO;
            hasExif = YES;
        }
        offset += size + (size & 1);
    }
    return YES;
}

static UTType *ReadRasterHeader(NSData *input, NSUInteger *direction) {
    *direction = 0;
    if (![input isKindOfClass:NSData.class] || input.length > byteLimit) return nil;
    const uint8_t *bytes = input.bytes;
    NSUInteger n = input.length;
    if (n >= 8 && !memcmp(bytes, "\x89PNG\r\n\x1a\n", 8)) return UTTypePNG;
    if (n >= 5 && !memcmp(bytes, "\xff\xd8\xff", 3)) {
        for (NSUInteger i = n - 1; i > 3; i--) {
            if (bytes[i] == 0xd9 && bytes[i - 1] == 0xff) return UTTypeJPEG;
        }
        return nil;
    }
    if (n >= 6 && (!memcmp(bytes, "GIF87a", 6) || !memcmp(bytes, "GIF89a", 6))) return UTTypeGIF;
    if (n >= 12 && !memcmp(bytes, "RIFF", 4) && !memcmp(bytes + 8, "WEBP", 4)) {
        if (ReadUInt32(bytes + 4, YES) != n - 8) return nil;
        if (ReadWebPOrientation(bytes + 12, n - 12, direction)) return UTTypeWebP;
    }
    return nil;
}

static CGImageSourceRef CreateRasterSource(NSData *input, NSString *type) {
    NSDictionary *options = nil;
#ifdef __MAC_27_0
    if (@available(macOS 27.0, *)) {
        options = @{ (__bridge NSString *)kCGImageSourceAllowableTypes: @[type] };
    }
#endif
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)input,
                                                         (__bridge CFDictionaryRef)options);
    if (!source) return NULL;
    NSString *detected = (__bridge NSString *)CGImageSourceGetType(source);
    if ([type isEqualToString:detected] && CGImageSourceGetStatus(source) == kCGImageStatusComplete &&
        CGImageSourceGetCount(source) > 0) return source;

    CFRelease(source);
    return NULL;
}

static NSUInteger PositiveInteger(NSNumber *value) {
    CFNumberRef number = (__bridge CFNumberRef)value;
    if (!number || CFGetTypeID(number) != CFNumberGetTypeID()) return 0;
    NSInteger integer;
    if (!CFNumberGetValue(number, kCFNumberNSIntegerType, &integer) || integer <= 0) return 0;
    return (NSUInteger)integer;
}

static BOOL ValidCanvas(NSDictionary *properties, CFStringRef key, CFStringRef width, CFStringRef height) {
    NSDictionary *canvas = properties[(__bridge NSString *)key];
    NSNumber *w = canvas[(__bridge NSString *)width];
    NSNumber *h = canvas[(__bridge NSString *)height];
    if (!w && !h) return YES;
    return ValidSize((PixelSize){ PositiveInteger(w), PositiveInteger(h) });
}

static BOOL ValidContainer(NSDictionary *properties) {
    return ValidCanvas(properties, kCGImagePropertyGIFDictionary, kCGImagePropertyGIFCanvasPixelWidth,
                       kCGImagePropertyGIFCanvasPixelHeight) &&
           ValidCanvas(properties, kCGImagePropertyPNGDictionary, kCGImagePropertyAPNGCanvasPixelWidth,
                       kCGImagePropertyAPNGCanvasPixelHeight) &&
           ValidCanvas(properties, kCGImagePropertyWebPDictionary, kCGImagePropertyWebPCanvasPixelWidth,
                       kCGImagePropertyWebPCanvasPixelHeight);
}

static NSNumber *ImageOrientation(NSDictionary *properties) {
    NSNumber *orientation = properties[(__bridge NSString *)kCGImagePropertyOrientation];
    if (orientation) return orientation;
    NSDictionary *tiff = properties[(__bridge NSString *)kCGImagePropertyTIFFDictionary];
    return tiff[(__bridge NSString *)kCGImagePropertyTIFFOrientation];
}

static CGImageRef CreateFirstFrame(CGImageSourceRef source, const PixelSize *bounds,
                                   NSUInteger direction, FrameLayout *frame) {
    NSDictionary *uncached = @{ (__bridge NSString *)kCGImageSourceShouldCache: @NO };
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(
        source, 0, (__bridge CFDictionaryRef)uncached));
    NSUInteger w = PositiveInteger(properties[(__bridge NSString *)kCGImagePropertyPixelWidth]);
    NSUInteger h = PositiveInteger(properties[(__bridge NSString *)kCGImagePropertyPixelHeight]);
    if (!ValidSize((PixelSize){ w, h })) return NULL;

    NSDictionary *container = CFBridgingRelease(CGImageSourceCopyProperties(source, NULL));
    if (!ValidContainer(container) || !ValidContainer(properties)) return NULL;
    if (!direction) {
        NSNumber *orientation = ImageOrientation(properties);
        if (!orientation) orientation = ImageOrientation(container);
        direction = orientation ? PositiveInteger(orientation) : kCGImagePropertyOrientationUp;
    }
    if (!ValidOrientation(direction)) return NULL;

    frame->orientation = (CGImagePropertyOrientation)direction;
    PixelSize original = OrientedSize((PixelSize){ w, h }, frame->orientation);
    frame->size = original;
    if (bounds) frame->size = Fit(original, *bounds);
    if (frame->size.width == original.width && frame->size.height == original.height) {
        return CGImageSourceCreateImageAtIndex(source, 0, (__bridge CFDictionaryRef)uncached);
    }

    NSUInteger edge = MAX(MinimumThumbnailEdge(original), MAX(frame->size.width, frame->size.height));
    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @NO,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(edge),
        (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES
    };
    return CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
}

static BOOL IsStraightRGBA(CGImageRef image, PixelSize size) {
    if (CGImageGetWidth(image) != size.width || CGImageGetHeight(image) != size.height) return NO;
    if (CGImageGetBitsPerComponent(image) != 8 || CGImageGetBitsPerPixel(image) != 32) return NO;
    if (CGImageGetAlphaInfo(image) != kCGImageAlphaLast || CGImageGetDecode(image)) return NO;
    CGImageByteOrderInfo order = CGImageGetByteOrderInfo(image);
    if (order != kCGImageByteOrderDefault && order != kCGImageByteOrder32Big) return NO;
    CFStringRef name = CGColorSpaceGetName(CGImageGetColorSpace(image));
    return name && (CFEqual(name, kCGColorSpaceSRGB) || CFEqual(name, kCGColorSpaceExtendedSRGB));
}

static NSData *StraightRows(CGImageRef image, PixelSize size) {
    NSUInteger stride = CGImageGetBytesPerRow(image);
    NSUInteger row = size.width * 4;
    CGDataProviderRef provider = CGImageGetDataProvider(image);
    if (!provider || stride < row) return nil;
    NSData *data = CFBridgingRelease(CGDataProviderCopyData(provider));
    if (data.length / stride < size.height) return nil;
    if (stride == row && data.length == row * size.height) return data;

    NSMutableData *packed = [NSMutableData dataWithLength:row * size.height];
    if (!packed) return nil;
    const uint8_t *source = data.bytes;
    uint8_t *target = packed.mutableBytes;
    for (NSUInteger y = 0; y < size.height; y++) {
        memcpy(target + y * row, source + y * stride, row);
    }
    return packed;
}

static NSData *PremultipliedCopy(NSData *rgba) {
    NSMutableData *copy = [rgba mutableCopy];
    uint8_t *pixel = copy.mutableBytes;
    NSUInteger count = copy.length / 4;
    for (NSUInteger i = 0; i < count; i++, pixel += 4) {
        unsigned alpha = pixel[3];
        if (alpha == 255) continue;
        for (NSUInteger c = 0; c < 3; c++) {
            pixel[c] = (uint8_t)((pixel[c] * alpha + 127) / 255);
        }
    }
    return copy;
}

static void Unpremultiply(NSMutableData *rgba) {
    uint8_t *pixel = rgba.mutableBytes;
    NSUInteger count = rgba.length / 4;
    for (NSUInteger i = 0; i < count; i++, pixel += 4) {
        unsigned alpha = pixel[3];
        if (alpha == 255) continue;
        for (NSUInteger c = 0; c < 3; c++) {
            unsigned value = alpha ? (pixel[c] * 255u + alpha / 2) / alpha : 0;
            pixel[c] = (uint8_t)MIN(value, 255u);
        }
    }
}

static void DrawFrame(CGContextRef context, CGImageRef image, FrameLayout frame) {
    CGFloat w = frame.size.width, h = frame.size.height;
    const CGAffineTransform transforms[] = {
        [kCGImagePropertyOrientationUp]            = {  1,  0,  0,  1, 0, 0 },
        [kCGImagePropertyOrientationUpMirrored]    = { -1,  0,  0,  1, w, 0 },
        [kCGImagePropertyOrientationDown]          = { -1,  0,  0, -1, w, h },
        [kCGImagePropertyOrientationDownMirrored]  = {  1,  0,  0, -1, 0, h },
        [kCGImagePropertyOrientationLeftMirrored]  = {  0, -1, -1,  0, w, h },
        [kCGImagePropertyOrientationRight]         = {  0, -1,  1,  0, 0, h },
        [kCGImagePropertyOrientationRightMirrored] = {  0,  1,  1,  0, 0, 0 },
        [kCGImagePropertyOrientationLeft]          = {  0,  1, -1,  0, w, 0 }
    };
    CGContextConcatCTM(context, transforms[frame.orientation]);
    PixelSize size = OrientedSize(frame.size, frame.orientation);
    CGContextDrawImage(context, CGRectMake(0, 0, size.width, size.height), image);
}

static NSData *RenderedPixels(CGImageRef image, FrameLayout frame) {
    PixelSize size = frame.size;
    if (frame.orientation == kCGImagePropertyOrientationUp && IsStraightRGBA(image, size)) {
        return StraightRows(image, size);
    }

    NSMutableData *rgba = [NSMutableData dataWithLength:size.width * size.height * 4];
    if (!rgba) return nil;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return nil;
    CGBitmapInfo format = CGBitmapInfoMake(kCGImageAlphaPremultipliedLast, kCGImageComponentInteger,
                                           kCGImageByteOrder32Big, kCGImagePixelFormatPacked);
    CGContextRef context = CGBitmapContextCreate(rgba.mutableBytes, size.width, size.height, 8,
                                                size.width * 4, space, format);
    CGColorSpaceRelease(space);
    if (!context) return nil;

    CGContextSetBlendMode(context, kCGBlendModeCopy);
    CGContextSetInterpolationQuality(context, kCGInterpolationHigh);
    DrawFrame(context, image, frame);
    CGContextRelease(context);
    Unpremultiply(rgba);
    return rgba;
}

static NSData *ReadRaster(NSData *input, const PixelSize *bounds, PixelSize *size) {
    NSUInteger direction;
    NSString *type = ReadRasterHeader(input, &direction).identifier;
    if (!type) return nil;
    CGImageSourceRef source = CreateRasterSource(input, type);
    if (!source) return nil;
    CGImageRef image = NULL;
    @try {
        FrameLayout frame;
        image = CreateFirstFrame(source, bounds, direction, &frame);
        if (!image) return nil;
        PixelSize decoded = { CGImageGetWidth(image), CGImageGetHeight(image) };
        if (!ValidSize(decoded)) return nil;
        if (bounds && MAX(decoded.width, decoded.height) > pictureEdge) return nil;
        NSData *pixels = RenderedPixels(image, frame);
        if (CGImageSourceGetStatusAtIndex(source, 0) != kCGImageStatusComplete) return nil;
        *size = frame.size;
        return pixels;
    } @finally {
        CGImageRelease(image);
        CFRelease(source);
    }
}

static CGImageRef CreateRGBAImage(NSData *rgba, PixelSize size, CGImageAlphaInfo alpha) {
    if (!rgba) return NULL;
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)rgba);
    if (!provider) return NULL;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGBitmapInfo format = CGBitmapInfoMake(alpha, kCGImageComponentInteger,
                                           kCGImageByteOrder32Big, kCGImagePixelFormatPacked);
    CGImageRef image = NULL;
    if (space) {
        image = CGImageCreate(size.width, size.height, 8, 32, size.width * 4, space,
                              format, provider, NULL, true, kCGRenderingIntentDefault);
    }
    CGColorSpaceRelease(space);
    CGDataProviderRelease(provider);
    return image;
}

NSData *BloodDecode(NSData *input, NSUInteger maxWidth, NSUInteger maxHeight,
                    NSUInteger *width, NSUInteger *height) {
    if (width) *width = 0;
    if (height) *height = 0;
    if (!width || !height || width == height || !maxWidth || !maxHeight) return nil;

    @try {
        PixelSize bounds = { MIN(maxWidth, pictureEdge), MIN(maxHeight, pictureEdge) };
        PixelSize size;
        NSData *pixels = ReadRaster(input, &bounds, &size);
        if (!pixels) return nil;
        *width = size.width;
        *height = size.height;
        return pixels;
    } @catch (NSException *exception) {
        return nil;
    }
}

typedef struct {
    NSMutableData *data;
    BOOL failed;
} PNGWriter;

static size_t WritePNG(void *info, const void *bytes, size_t count) {
    PNGWriter *writer = info;
    if (writer->failed) return 0;
    if (count > clipboardByteLimit - writer->data.length) {
        writer->failed = YES;
        return 0;
    }
    @try {
        [writer->data appendBytes:bytes length:count];
        return count;
    } @catch (NSException *exception) {
        writer->failed = YES;
        return 0;
    }
}

NSData *BloodClipboardPNG(NSData *input) {
    static const CGDataConsumerCallbacks callbacks = { WritePNG, NULL };
    PNGWriter writer = { nil, NO };
    CGDataConsumerRef consumer = NULL;
    CGImageRef image = NULL;
    CGImageDestinationRef destination = NULL;
    @try {
        PixelSize size;
        NSData *pixels = ReadRaster(input, NULL, &size);
        if (!pixels) return nil;
        image = CreateRGBAImage(pixels, size, kCGImageAlphaLast);
        if (!image) return nil;

        writer.data = [NSMutableData data];
        if (!writer.data) return nil;
        consumer = CGDataConsumerCreate(&writer, &callbacks);
        if (!consumer) return nil;
        destination = CGImageDestinationCreateWithDataConsumer(
            consumer, (__bridge CFStringRef)UTTypePNG.identifier, 1, NULL);
        if (!destination) return nil;
        CGImageDestinationAddImage(destination, image, NULL);
        if (!CGImageDestinationFinalize(destination) || writer.failed || !writer.data.length) return nil;
        return writer.data;
    } @catch (NSException *exception) {
        return nil;
    } @finally {
        if (destination) CFRelease(destination);
        CGDataConsumerRelease(consumer);
        CGImageRelease(image);
    }
}

NSData *BloodResize(NSData *rgba, NSUInteger w, NSUInteger h, NSUInteger targetW, NSUInteger targetH) {
    PixelSize source = { w, h };
    if (!ValidSize(source) || !targetW || !targetH || targetW > pictureEdge || targetH > pictureEdge) return nil;
    CGImageRef image = NULL;
    @try {
        if (![rgba isKindOfClass:NSData.class] || rgba.length > byteLimit || rgba.length != w * h * 4) return nil;
        if (w == targetW && h == targetH) return [rgba copy];
        image = CreateRGBAImage(PremultipliedCopy(rgba), source, kCGImageAlphaPremultipliedLast);
        if (!image) return nil;
        return RenderedPixels(image, (FrameLayout){ { targetW, targetH }, kCGImagePropertyOrientationUp });
    } @catch (NSException *exception) {
        return nil;
    } @finally {
        CGImageRelease(image);
    }
}

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

NSData *BloodMarkup(NSData *original, NSData *instructions);

static const NSUInteger byteLimit = 32 * 1024 * 1024;
static const NSUInteger pngLimit = 64 * 1024 * 1024;
static const NSUInteger instructionLimit = 512 * 1024;
static const NSUInteger sourcePixels = 48000000;
static const NSUInteger sourceEdge = 32768;
static const NSUInteger maximumAspect = 2048;
static const NSUInteger maximumPixels = 16000000;
enum { maximumStrokes = 128, maximumPoints = 8192, maximumDepth = 5 };
enum { rootFields = 1, strokeFields = 4, pointFields = 2 };

typedef enum { InvalidTool, Pen, Arrow, Rectangle, Ellipse } Tool;

typedef struct {
    Tool tool;
    const CGFloat *ink;
    CGFloat width;
    CGPoint *points;
    NSUInteger count;
} Stroke;

typedef struct {
    Stroke strokes[maximumStrokes];
    CGPoint points[maximumPoints];
    NSUInteger count;
} Markup;

static Tool ReadTool(id name) {
    if ([@"pen" isEqual:name]) return Pen;
    if ([@"arrow" isEqual:name]) return Arrow;
    if ([@"rectangle" isEqual:name]) return Rectangle;
    if ([@"ellipse" isEqual:name]) return Ellipse;
    return InvalidTool;
}

static const CGFloat *ReadInk(id name) {
    static const CGFloat red[] = { 1, 0.18, 0.21, 1 };
    static const CGFloat yellow[] = { 1, 0.8, 0, 1 };
    static const CGFloat green[] = { 0.15, 0.81, 0.35, 1 };
    static const CGFloat blue[] = { 0, 0.48, 1, 1 };
    static const CGFloat white[] = { 1, 1, 1, 1 };
    static const CGFloat black[] = { 0, 0, 0, 1 };
    if ([@"red" isEqual:name]) return red;
    if ([@"yellow" isEqual:name]) return yellow;
    if ([@"green" isEqual:name]) return green;
    if ([@"blue" isEqual:name]) return blue;
    if ([@"white" isEqual:name]) return white;
    if ([@"black" isEqual:name]) return black;
    return NULL;
}

static BOOL ReadFraction(NSNumber *number, CGFloat *value) {
    if (![number isKindOfClass:NSNumber.class]) return NO;
    if (CFGetTypeID((__bridge CFTypeRef)number) == CFBooleanGetTypeID()) return NO;
    *value = number.doubleValue;
    return isfinite(*value) && *value >= 0 && *value <= 1;
}

static BOOL ReadPoint(NSDictionary *item, CGPoint *point) {
    if (![item isKindOfClass:NSDictionary.class] || item.count != pointFields) return NO;
    return ReadFraction(item[@"x"], &point->x) && ReadFraction(item[@"y"], &point->y);
}

static BOOL Visible(const Stroke *stroke) {
    if (stroke->tool == Pen) return YES;
    if (stroke->count != 2) return NO;
    CGPoint start = stroke->points[0], end = stroke->points[1];
    return stroke->tool == Arrow || (start.x != end.x && start.y != end.y);
}

static BOOL ReadStroke(NSDictionary *item, Markup *markup, NSUInteger *total) {
    if (![item isKindOfClass:NSDictionary.class] || item.count != strokeFields) return NO;
    Stroke *stroke = &markup->strokes[markup->count];
    stroke->tool = ReadTool(item[@"tool"]);
    stroke->ink = ReadInk(item[@"ink"]);
    if (stroke->tool == InvalidTool || !stroke->ink) return NO;
    if (!ReadFraction(item[@"width"], &stroke->width) || !stroke->width) return NO;

    NSArray *points = item[@"points"];
    if (![points isKindOfClass:NSArray.class] || !points.count || points.count > maximumPoints - *total) return NO;
    if (stroke->tool != Pen && points.count != 2) return NO;
    stroke->points = markup->points + *total;
    *total += points.count;
    for (NSDictionary *entry in points) {
        CGPoint point;
        if (!ReadPoint(entry, &point)) return NO;
        if (stroke->count && CGPointEqualToPoint(point, stroke->points[stroke->count - 1])) continue;
        stroke->points[stroke->count++] = point;
    }
    if (!Visible(stroke)) return NO;
    markup->count++;
    return YES;
}

static BOOL ScanJSON(NSData *data, NSUInteger *fields) {
    const uint8_t *bytes = data.bytes;
    NSUInteger length = data.length;
    if (memchr(bytes, 0, length)) return NO;
    if (![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]) return NO;

    const NSUInteger maximumFields = rootFields + strokeFields * maximumStrokes + pointFields * maximumPoints;
    NSUInteger depth = 0;
    uint8_t previous = 0;
    for (NSUInteger i = 0; i < length; i++) {
        uint8_t byte = bytes[i];
        if (byte == ' ' || byte == '\n' || byte == '\r' || byte == '\t') continue;
        if (!depth && previous == '}') return NO;
        if (byte == '"') {
            while (++i < length && bytes[i] != '"') {
                if (bytes[i] == '\\') i++;
            }
        } else if (byte == '{' || byte == '[') {
            if (++depth > maximumDepth) return NO;
        } else if (byte == '}' || byte == ']') {
            if (!depth || previous == ',') return NO;
            depth--;
        } else if (byte == ':') {
            if (++(*fields) > maximumFields) return NO;
        }
        previous = byte;
    }
    return depth == 0;
}

static BOOL ReadMarkup(NSData *data, Markup *markup) {
    NSUInteger fields = 0, total = 0;
    if (!ScanJSON(data, &fields)) return NO;
    NSDictionary *object = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![object isKindOfClass:NSDictionary.class] || object.count != rootFields) return NO;
    NSArray *strokes = object[@"strokes"];
    if (![strokes isKindOfClass:NSArray.class] || !strokes.count || strokes.count > maximumStrokes) return NO;
    for (NSDictionary *item in strokes) {
        if (!ReadStroke(item, markup, &total)) return NO;
    }
    return fields == rootFields + strokeFields * strokes.count + pointFields * total;
}

static BOOL ValidOrientation(NSUInteger direction) {
    return direction >= kCGImagePropertyOrientationUp && direction <= kCGImagePropertyOrientationLeft;
}

static uint16_t ReadUInt16(const uint8_t *bytes, BOOL little) {
    uint16_t value;
    memcpy(&value, bytes, sizeof(value));
    return little ? CFSwapInt16LittleToHost(value) : CFSwapInt16BigToHost(value);
}

static uint32_t ReadUInt32(const uint8_t *bytes, BOOL little) {
    uint32_t value;
    memcpy(&value, bytes, sizeof(value));
    return little ? CFSwapInt32LittleToHost(value) : CFSwapInt32BigToHost(value);
}

static BOOL ReadExifOrientation(const uint8_t *bytes, NSUInteger length, NSUInteger *direction) {
    if (length >= 6 && !memcmp(bytes, "Exif\0\0", 6)) {
        bytes += 6;
        length -= 6;
    }
    if (length < 8) return NO;
    BOOL little = !memcmp(bytes, "II", 2);
    if (!little && memcmp(bytes, "MM", 2)) return NO;
    if (ReadUInt16(bytes + 2, little) != 42) return NO;

    NSUInteger offset = ReadUInt32(bytes + 4, little);
    const NSUInteger directoryOverhead = 6, entrySize = 12;
    if (offset < 8 || (offset & 1) || offset > length - directoryOverhead) return NO;
    NSUInteger count = ReadUInt16(bytes + offset, little);
    if (count > (length - offset - directoryOverhead) / entrySize) return NO;

    const uint16_t orientationTag = 0x0112, tiffShort = 3;
    const uint8_t *entry = bytes + offset + 2;
    for (NSUInteger i = 0; i < count; i++, entry += entrySize) {
        if (ReadUInt16(entry, little) != orientationTag) continue;
        if (*direction || ReadUInt16(entry + 2, little) != tiffShort || ReadUInt32(entry + 4, little) != 1) return NO;
        *direction = ReadUInt16(entry + 8, little);
        if (!ValidOrientation(*direction)) return NO;
    }
    return YES;
}

static BOOL ReadWebP(const uint8_t *bytes, NSUInteger length, NSUInteger *direction) {
    if ((length & 1) || ReadUInt32(bytes + 4, YES) != length - 8) return NO;
    BOOL hasExif = NO;
    NSUInteger offset = 12;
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

static BOOL ValidSize(NSUInteger w, NSUInteger h) {
    if (!w || !h || MAX(w, h) > sourceEdge) return NO;
    return w * h <= sourcePixels && MAX(w, h) <= MIN(w, h) * maximumAspect;
}

static BOOL ValidPNG(const uint8_t *bytes, NSUInteger length) {
    if (length < 45 || ReadUInt32(bytes + 8, NO) != 13 || memcmp(bytes + 12, "IHDR", 4)) return NO;
    if (!ValidSize(ReadUInt32(bytes + 16, NO), ReadUInt32(bytes + 20, NO))) return NO;
    BOOL hasPixels = NO;
    NSUInteger offset = 33;
    while (length - offset >= 12) {
        const uint8_t *chunk = bytes + offset;
        NSUInteger size = ReadUInt32(chunk, NO);
        if (size > length - offset - 12) return NO;
        if (size && !memcmp(chunk + 4, "IDAT", 4)) hasPixels = YES;
        if (!memcmp(chunk, "\0\0\0\0IEND\xae\x42\x60\x82", 12)) return hasPixels && offset + 12 == length;
        offset += size + 12;
    }
    return NO;
}

static UTType *ReadHeader(NSData *input, NSUInteger *direction) {
    const uint8_t *bytes = input.bytes;
    NSUInteger n = input.length;
    if (n >= 8 && !memcmp(bytes, "\x89PNG\r\n\x1a\n", 8) && ValidPNG(bytes, n)) return UTTypePNG;
    if (n >= 5 && !memcmp(bytes, "\xff\xd8\xff", 3)) {
        for (NSUInteger i = n - 1; i > 3; i--) {
            if (bytes[i] == 0xd9 && bytes[i - 1] == 0xff) return UTTypeJPEG;
        }
    }
    if (n >= 14 && bytes[n - 1] == 0x3b && (!memcmp(bytes, "GIF87a", 6) || !memcmp(bytes, "GIF89a", 6)) &&
        ValidSize(ReadUInt16(bytes + 6, YES), ReadUInt16(bytes + 8, YES))) return UTTypeGIF;
    if (n >= 12 && !memcmp(bytes, "RIFF", 4) && !memcmp(bytes + 8, "WEBP", 4) &&
        ReadWebP(bytes, n, direction)) return UTTypeWebP;
    return nil;
}

static CGImageSourceRef CreateSource(NSData *input, NSString *type) {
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
    return ValidSize(PositiveInteger(w), PositiveInteger(h));
}

static BOOL ValidProperties(NSDictionary *properties) {
    NSNumber *orientation = properties[(__bridge NSString *)kCGImagePropertyOrientation];
    NSDictionary *tiff = properties[(__bridge NSString *)kCGImagePropertyTIFFDictionary];
    if (!orientation) orientation = tiff[(__bridge NSString *)kCGImagePropertyTIFFOrientation];
    if (orientation && !ValidOrientation(PositiveInteger(orientation))) return NO;
    return ValidCanvas(properties, kCGImagePropertyGIFDictionary, kCGImagePropertyGIFCanvasPixelWidth,
                       kCGImagePropertyGIFCanvasPixelHeight) &&
           ValidCanvas(properties, kCGImagePropertyPNGDictionary, kCGImagePropertyAPNGCanvasPixelWidth,
                       kCGImagePropertyAPNGCanvasPixelHeight) &&
           ValidCanvas(properties, kCGImagePropertyWebPDictionary, kCGImagePropertyWebPCanvasPixelWidth,
                       kCGImagePropertyWebPCanvasPixelHeight);
}

static NSUInteger ThumbnailEdge(NSUInteger w, NSUInteger h) {
    NSUInteger longest = MAX(w, h), shortest = MIN(w, h);
    if (w * h <= maximumPixels) return longest;
    NSUInteger edge = (NSUInteger)sqrt((double)maximumPixels * longest / shortest);
    while (edge * ((edge * shortest + longest - 1) / longest) > maximumPixels) edge--;
    return edge;
}

static CGImageRef CreateThumbnail(CGImageSourceRef source, NSUInteger webpOrientation) {
    NSDictionary *uncached = @{ (__bridge NSString *)kCGImageSourceShouldCache: @NO };
    NSDictionary *frame = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(
        source, 0, (__bridge CFDictionaryRef)uncached));
    NSUInteger w = PositiveInteger(frame[(__bridge NSString *)kCGImagePropertyPixelWidth]);
    NSUInteger h = PositiveInteger(frame[(__bridge NSString *)kCGImagePropertyPixelHeight]);
    if (!ValidSize(w, h) || !ValidProperties(frame)) return NULL;
    NSDictionary *container = CFBridgingRelease(CGImageSourceCopyProperties(source, NULL));
    if (!ValidProperties(container)) return NULL;

    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: webpOrientation ? @NO : @YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(ThumbnailEdge(w, h)),
        (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES
    };
    return CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
}

static void DrawOriginal(CGContextRef context, CGImageRef image, NSUInteger direction, CGFloat w, CGFloat h) {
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
    CGContextSaveGState(context);
    CGContextSetBlendMode(context, kCGBlendModeCopy);
    if (direction) CGContextConcatCTM(context, transforms[direction]);
    CGContextDrawImage(context, CGRectMake(0, 0, CGImageGetWidth(image), CGImageGetHeight(image)), image);
    CGContextRestoreGState(context);
}

static CGContextRef CreateCanvas(CGImageRef image, NSUInteger direction) {
    BOOL rotated = direction >= kCGImagePropertyOrientationLeftMirrored;
    NSUInteger w = rotated ? CGImageGetHeight(image) : CGImageGetWidth(image);
    NSUInteger h = rotated ? CGImageGetWidth(image) : CGImageGetHeight(image);
    if (!ValidSize(w, h) || w * h > maximumPixels) return NULL;

    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return NULL;
    CGBitmapInfo format = CGBitmapInfoMake(kCGImageAlphaPremultipliedLast, kCGImageComponentInteger,
                                           kCGImageByteOrder32Big, kCGImagePixelFormatPacked);
    CGContextRef context = CGBitmapContextCreate(NULL, w, h, 8, 0, space, format);
    CGColorSpaceRelease(space);
    if (!context) return NULL;

    DrawOriginal(context, image, direction, w, h);
    CGContextTranslateCTM(context, 0, h);
    CGContextScaleCTM(context, 1, -1);
    CGContextSetStrokeColorSpace(context, CGBitmapContextGetColorSpace(context));
    CGContextSetFillColorSpace(context, CGBitmapContextGetColorSpace(context));
    CGContextSetLineCap(context, kCGLineCapRound);
    CGContextSetLineJoin(context, kCGLineJoinRound);
    return context;
}

static void DrawPen(CGContextRef context, const Stroke *stroke, CGFloat width) {
    if (stroke->count == 1) {
        CGPoint center = stroke->points[0];
        CGRect dot = CGRectMake(center.x - width / 2, center.y - width / 2, width, width);
        CGContextSetFillColor(context, stroke->ink);
        CGContextFillEllipseInRect(context, dot);
        return;
    }
    CGContextAddLines(context, stroke->points, stroke->count);
    CGContextStrokePath(context);
}

static void DrawArrow(CGContextRef context, CGPoint start, CGPoint end, CGFloat width) {
    CGFloat dx = end.x - start.x, dy = end.y - start.y;
    CGFloat angle = atan2(dy, dx);
    CGFloat length = MIN(width * 5, hypot(dx, dy) * 0.5);
    CGFloat spread = M_PI / 6;
    CGContextMoveToPoint(context, start.x, start.y);
    CGContextAddLineToPoint(context, end.x, end.y);
    for (int side = -1; side <= 1; side += 2) {
        CGFloat direction = angle + side * spread;
        CGContextMoveToPoint(context, end.x, end.y);
        CGContextAddLineToPoint(context, end.x - length * cos(direction), end.y - length * sin(direction));
    }
    CGContextStrokePath(context);
}

static void DrawStroke(CGContextRef context, Stroke *stroke) {
    CGFloat w = CGBitmapContextGetWidth(context), h = CGBitmapContextGetHeight(context);
    CGFloat width = stroke->width * MIN(w, h);
    for (NSUInteger i = 0; i < stroke->count; i++) {
        stroke->points[i].x *= w;
        stroke->points[i].y *= h;
    }
    CGContextSetStrokeColor(context, stroke->ink);
    CGContextSetLineWidth(context, width);
    if (stroke->tool == Pen) {
        DrawPen(context, stroke, width);
        return;
    }

    CGPoint start = stroke->points[0], end = stroke->points[1];
    CGRect bounds = CGRectStandardize(CGRectMake(start.x, start.y, end.x - start.x, end.y - start.y));
    if (stroke->tool == Arrow) DrawArrow(context, start, end, width);
    if (stroke->tool == Rectangle) CGContextStrokeRect(context, bounds);
    if (stroke->tool == Ellipse) CGContextStrokeEllipseInRect(context, bounds);
}

typedef struct {
    NSMutableData *data;
    BOOL failed;
} PNGWriter;

static size_t WritePNG(void *info, const void *bytes, size_t count) {
    PNGWriter *writer = info;
    if (writer->failed) return 0;
    if (count > pngLimit - writer->data.length) {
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

static NSData *EncodePNG(CGContextRef context) {
    static const CGDataConsumerCallbacks callbacks = { WritePNG, NULL };
    PNGWriter writer = { [NSMutableData data], NO };
    CGDataConsumerRef consumer = NULL;
    CGImageDestinationRef destination = NULL;
    CGImageRef image = CGBitmapContextCreateImage(context);
    if (!image) return nil;
    @try {
        consumer = CGDataConsumerCreate(&writer, &callbacks);
        if (!consumer) return nil;
        destination = CGImageDestinationCreateWithDataConsumer(
            consumer, (__bridge CFStringRef)UTTypePNG.identifier, 1, NULL);
        if (!destination) return nil;
        CGImageDestinationAddImage(destination, image, NULL);
        if (!CGImageDestinationFinalize(destination) || writer.failed || !writer.data.length) return nil;
        return writer.data;
    } @finally {
        if (destination) CFRelease(destination);
        CGDataConsumerRelease(consumer);
        CGImageRelease(image);
    }
}

static CGContextRef CreateBackground(NSData *original) {
    NSUInteger direction = 0;
    NSString *type = ReadHeader(original, &direction).identifier;
    if (!type) return NULL;
    CGImageSourceRef source = CreateSource(original, type);
    if (!source) return NULL;
    CGImageRef image = NULL;
    @try {
        image = CreateThumbnail(source, direction);
        if (!image) return NULL;
        CGContextRef context = CreateCanvas(image, direction);
        if (CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete) return context;
        CGContextRelease(context);
        return NULL;
    } @finally {
        CGImageRelease(image);
        CFRelease(source);
    }
}

static BOOL BoundedData(NSData *data, NSUInteger limit) {
    return [data isKindOfClass:NSData.class] && data.length && data.length <= limit && data.bytes;
}

NSData *BloodMarkup(NSData *original, NSData *instructions) {
    Markup *markup = NULL;
    CGContextRef context = NULL;
    @try {
        if (!BoundedData(original, byteLimit) || !BoundedData(instructions, instructionLimit)) return nil;
        markup = calloc(1, sizeof(Markup));
        if (!markup) return nil;
        @autoreleasepool {
            if (!ReadMarkup(instructions, markup)) return nil;
        }

        context = CreateBackground(original);
        if (!context) return nil;
        for (NSUInteger i = 0; i < markup->count; i++) DrawStroke(context, &markup->strokes[i]);
        return EncodePNG(context);
    } @catch (NSException *exception) {
        return nil;
    } @finally {
        CGContextRelease(context);
        free(markup);
    }
}

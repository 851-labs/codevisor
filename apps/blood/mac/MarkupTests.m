#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#undef NDEBUG
#include <assert.h>
#include <stdlib.h>
#include <string.h>

NSData *BloodMarkup(NSData *original, NSData *instructions);

typedef struct {
    uint8_t r, g, b, a;
} Pixel;

static const Pixel clear = { 0, 0, 0, 0 };
static const Pixel red = { 255, 46, 54, 255 };
static const Pixel yellow = { 255, 204, 0, 255 };
static const Pixel green = { 38, 207, 89, 255 };
static const Pixel blue = { 0, 122, 255, 255 };
static const Pixel white = { 255, 255, 255, 255 };
static const Pixel black = { 0, 0, 0, 255 };

static NSData *Encode(UTType *type, NSData *pixels, NSUInteger w, NSUInteger h,
                      CFStringRef spaceName, NSUInteger orientation) {
    assert(pixels.length == w * h * 4);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(spaceName);
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)pixels);
    assert(space && provider);
    CGBitmapInfo format = CGBitmapInfoMake(kCGImageAlphaLast, kCGImageComponentInteger,
                                           kCGImageByteOrder32Big, kCGImagePixelFormatPacked);
    CGImageRef image = CGImageCreate(w, h, 8, 32, w * 4, space, format, provider, NULL,
                                     false, kCGRenderingIntentDefault);
    CGDataProviderRelease(provider);
    CGColorSpaceRelease(space);
    assert(image);

    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data, (__bridge CFStringRef)type.identifier, 1, NULL);
    assert(destination);
    NSDictionary *options = nil;
    if (orientation) {
        options = @{ (__bridge NSString *)kCGImagePropertyOrientation: @(orientation),
                     (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @1.0 };
    }
    CGImageDestinationAddImage(destination, image, (__bridge CFDictionaryRef)options);
    bool success = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    CGImageRelease(image);
    assert(success && data.length);
    return data;
}

static NSData *Blank(NSUInteger w, NSUInteger h) {
    @autoreleasepool {
        NSData *pixels = [NSMutableData dataWithLength:w * h * 4];
        return Encode(UTTypePNG, pixels, w, h, kCGColorSpaceSRGB, 0);
    }
}

static NSData *Pixels(NSData *png, NSUInteger w, NSUInteger h) {
    assert(png.length && png.length <= 64 * 1024 * 1024);
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)png, NULL);
    assert(source && CGImageSourceGetCount(source) == 1);
    assert([UTTypePNG.identifier isEqualToString:(__bridge NSString *)CGImageSourceGetType(source)]);
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    NSNumber *orientation = properties[(__bridge NSString *)kCGImagePropertyOrientation];
    assert(!orientation || [orientation isEqualToNumber:@1]);
    CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
    assert(image && CGImageGetWidth(image) == w && CGImageGetHeight(image) == h);
    assert(CGImageGetBitsPerComponent(image) == 8);
    CFStringRef name = CGColorSpaceGetName(CGImageGetColorSpace(image));
    assert(name && (CFEqual(name, kCGColorSpaceSRGB) || CFEqual(name, kCGColorSpaceExtendedSRGB)));

    NSMutableData *rgba = [NSMutableData dataWithLength:w * h * 4];
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGBitmapInfo format = CGBitmapInfoMake(kCGImageAlphaPremultipliedLast, kCGImageComponentInteger,
                                           kCGImageByteOrder32Big, kCGImagePixelFormatPacked);
    CGContextRef context = CGBitmapContextCreate(rgba.mutableBytes, w, h, 8, w * 4, space, format);
    CGColorSpaceRelease(space);
    assert(context);
    CGContextDrawImage(context, CGRectMake(0, 0, w, h), image);
    assert(CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete);
    CGContextRelease(context);
    CGImageRelease(image);
    CFRelease(source);
    return rgba;
}

static void CheckPixel(NSData *rgba, NSUInteger w, NSUInteger x, NSUInteger y, Pixel expected) {
    assert(x < w && y < rgba.length / (w * 4));
    const Pixel *pixels = rgba.bytes;
    Pixel actual = pixels[y * w + x];
    assert(abs(actual.r - expected.r) <= 2);
    assert(abs(actual.g - expected.g) <= 2);
    assert(abs(actual.b - expected.b) <= 2);
    assert(actual.a == expected.a);
}

static NSDictionary *MarkupPoint(CGFloat x, CGFloat y) {
    return @{ @"x": @(x), @"y": @(y) };
}

static NSDictionary *Stroke(NSString *tool, NSString *ink, NSNumber *width, NSArray *points) {
    return @{ @"tool": tool, @"ink": ink, @"width": width, @"points": points };
}

static NSData *JSON(id object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:NULL];
    assert(data.length);
    return data;
}

static NSData *Instructions(NSArray *strokes) {
    return JSON(@{ @"strokes": strokes });
}

static NSDictionary *Dot(void) {
    return Stroke(@"pen", @"red", @0.25, @[MarkupPoint(0.125, 0.125)]);
}

static void TestPen(void) {
    NSDictionary *corner = MarkupPoint(0.5, 0.25);
    NSArray *path = @[MarkupPoint(0.125, 0.25), corner, corner, MarkupPoint(0.5, 0.75)];
    NSDictionary *center = MarkupPoint(0.75, 0.25);
    NSData *instructions = Instructions(@[
        Stroke(@"pen", @"red", @0.1, path),
        Stroke(@"pen", @"blue", @0.25, @[center, center, center]),
        Stroke(@"pen", @"black", @0.125, @[MarkupPoint(0.25, 0.25)])
    ]);
    NSData *pixels = Pixels(BloodMarkup(Blank(160, 80), instructions), 160, 80);
    CheckPixel(pixels, 160, 17, 20, red);
    CheckPixel(pixels, 160, 40, 20, black);
    CheckPixel(pixels, 160, 55, 17, red);
    CheckPixel(pixels, 160, 55, 15, clear);
    CheckPixel(pixels, 160, 82, 18, red);
    CheckPixel(pixels, 160, 83, 16, clear);
    CheckPixel(pixels, 160, 80, 62, red);
    CheckPixel(pixels, 160, 50, 40, clear);
    CheckPixel(pixels, 160, 50, 60, clear);
    CheckPixel(pixels, 160, 120, 20, blue);
    CheckPixel(pixels, 160, 128, 20, blue);
    CheckPixel(pixels, 160, 128, 28, clear);
}

static void TestOutlines(void) {
    NSData *instructions = Instructions(@[
        Stroke(@"rectangle", @"green", @0.08, @[MarkupPoint(0.4, 0.8), MarkupPoint(0.1, 0.2)]),
        Stroke(@"ellipse", @"yellow", @0.08, @[MarkupPoint(0.55, 0.2), MarkupPoint(0.95, 0.8)])
    ]);
    NSData *pixels = Pixels(BloodMarkup(Blank(200, 100), instructions), 200, 100);
    CheckPixel(pixels, 200, 20, 45, green);
    CheckPixel(pixels, 200, 50, 20, green);
    CheckPixel(pixels, 200, 80, 45, green);
    CheckPixel(pixels, 200, 50, 80, green);
    CheckPixel(pixels, 200, 50, 50, clear);
    CheckPixel(pixels, 200, 110, 50, yellow);
    CheckPixel(pixels, 200, 150, 20, yellow);
    CheckPixel(pixels, 200, 190, 50, yellow);
    CheckPixel(pixels, 200, 178, 71, yellow);
    CheckPixel(pixels, 200, 110, 20, clear);
    CheckPixel(pixels, 200, 150, 50, clear);
}

static void TestArrows(void) {
    NSData *instructions = Instructions(@[
        Stroke(@"arrow", @"blue", @0.04, @[MarkupPoint(0.1, 0.25), MarkupPoint(0.8, 0.25)]),
        Stroke(@"arrow", @"red", @0.04, @[MarkupPoint(0.9, 0.9), MarkupPoint(0.9, 0.66)]),
        Stroke(@"arrow", @"green", @0.04, @[MarkupPoint(0.1, 0.8), MarkupPoint(0.5, 0.5)])
    ]);
    NSData *pixels = Pixels(BloodMarkup(Blank(200, 100), instructions), 200, 100);
    CheckPixel(pixels, 200, 60, 25, blue);
    CheckPixel(pixels, 200, 159, 25, blue);
    CheckPixel(pixels, 200, 143, 15, blue);
    CheckPixel(pixels, 200, 143, 34, blue);
    CheckPixel(pixels, 200, 144, 20, clear);
    CheckPixel(pixels, 200, 138, 12, clear);
    CheckPixel(pixels, 200, 180, 84, red);
    CheckPixel(pixels, 200, 174, 76, red);
    CheckPixel(pixels, 200, 185, 76, red);
    CheckPixel(pixels, 200, 171, 81, clear);
    CheckPixel(pixels, 200, 60, 65, green);
    CheckPixel(pixels, 200, 87, 65, green);
    CheckPixel(pixels, 200, 80, 46, green);
    CheckPixel(pixels, 200, 81, 52, clear);
}

static void TestColorAndAlpha(void) {
    NSMutableData *data = [NSMutableData dataWithLength:64 * 32 * 4];
    Pixel *pixels = data.mutableBytes;
    for (NSUInteger y = 0; y < 32; y++) {
        for (NSUInteger x = 0; x < 16; x++) {
            pixels[y * 64 + x] = (Pixel){ 128, 128, 128, 255 };
            pixels[y * 64 + x + 16] = (Pixel){ 0, 0, 255, 128 };
        }
    }
    NSMutableData *original = [Encode(UTTypePNG, data, 64, 32, kCGColorSpaceLinearSRGB, 0) mutableCopy];
    NSData *copy = [original copy];
    NSData *instructions = Instructions(@[
        Stroke(@"pen", @"white", @1, @[MarkupPoint(0.75, 0.5)]),
        Stroke(@"pen", @"black", @0.25, @[MarkupPoint(0.75, 0.5)])
    ]);
    NSData *rgba = Pixels(BloodMarkup(original, instructions), 64, 32);
    assert([original isEqualToData:copy]);
    CheckPixel(rgba, 64, 8, 16, (Pixel){ 188, 188, 188, 255 });
    CheckPixel(rgba, 64, 24, 16, (Pixel){ 0, 0, 128, 128 });
    CheckPixel(rgba, 64, 34, 2, clear);
    CheckPixel(rgba, 64, 61, 16, white);
    CheckPixel(rgba, 64, 48, 16, black);
}

static void CheckCorners(NSData *rgba, NSUInteger w, NSUInteger h, NSUInteger index, const Pixel colors[4]) {
    const uint8_t corners[][4] = {
        { 0, 1, 2, 3 }, { 1, 0, 3, 2 }, { 3, 2, 1, 0 }, { 2, 3, 0, 1 },
        { 0, 2, 1, 3 }, { 2, 0, 3, 1 }, { 3, 1, 2, 0 }, { 1, 3, 0, 2 }
    };
    for (NSUInteger j = 0; j < 4; j++) {
        NSUInteger x = j % 2 ? 3 * w / 4 : (w - 1) / 4;
        NSUInteger y = j >= 2 ? 3 * h / 4 : (h - 1) / 4;
        CheckPixel(rgba, w, x, y, colors[corners[index][j]]);
    }
}

static void TestJPEGOrientations(void) {
    const Pixel shades[] = { black, { 80, 80, 80, 255 }, { 160, 160, 160, 255 }, white };
    NSMutableData *input = [NSMutableData dataWithLength:64 * 32 * 4];
    Pixel *pixels = input.mutableBytes;
    for (NSUInteger y = 0; y < 32; y++) {
        for (NSUInteger x = 0; x < 64; x++) pixels[y * 64 + x] = shades[2 * (y >= 16) + (x >= 32)];
    }

    NSData *instructions = Instructions(@[Dot()]);
    for (NSUInteger i = 0; i < 8; i++) {
        NSData *jpeg = Encode(UTTypeJPEG, input, 64, 32, kCGColorSpaceSRGB, i + 1);
        NSUInteger w = i < 4 ? 64 : 32, h = i < 4 ? 32 : 64;
        NSData *rgba = Pixels(BloodMarkup(jpeg, instructions), w, h);
        CheckPixel(rgba, w, w / 8, h / 8, red);
        CheckCorners(rgba, w, h, i, shades);
    }
}

static NSData *WebP(uint8_t orientation) {
    const uint8_t bytes[] = {
        'R','I','F','F', 94,0,0,0, 'W','E','B','P',
        'V','P','8','X', 10,0,0,0, 0x18,0,0,0, 7,0,0, 3,0,0,
        'V','P','8','L', 24,0,0,0, 0x2f,7,0xc0,0,0x10,
        0x98,0xff,0xf9,0x9f,0xff,0x02,0x86,0x24,0x25,0x89,0x24,0x25,0x09,0x49,0x6e,0x1b,0x49,0x6e,0x1b,
        'E','X','I','F', 32,0,0,0, 'E','x','i','f',0,0, 'I','I',42,0,8,0,0,0, 1,0,
        0x12,1,3,0,1,0,0,0,orientation,0,0,0, 0,0,0,0
    };
    return [NSData dataWithBytes:bytes length:sizeof(bytes)];
}

static void TestWebP(void) {
    const Pixel colors[] = {
        { 128, 0, 0, 128 }, { 0, 128, 0, 128 }, { 0, 0, 128, 128 }, { 128, 128, 0, 128 }
    };
    NSData *instructions = Instructions(@[Stroke(@"pen", @"white", @0.5, @[MarkupPoint(0.5, 0.5)])]);
    for (NSUInteger i = 0; i < 8; i++) {
        NSUInteger w = i < 4 ? 8 : 4, h = i < 4 ? 4 : 8;
        NSData *rgba = Pixels(BloodMarkup(WebP((uint8_t)(i + 1)), instructions), w, h);
        CheckCorners(rgba, w, h, i, colors);
    }
    assert(!BloodMarkup(WebP(0), instructions));
    assert(!BloodMarkup(WebP(9), instructions));
    NSMutableData *invalid = [WebP(6) mutableCopy];
    [invalid replaceBytesInRange:NSMakeRange(66, 4) withBytes:"\xff\xff\xff\xff"];
    assert(!BloodMarkup(invalid, instructions));
}

static NSData *AnimatedGIF(uint16_t width, uint16_t height) {
    const uint8_t frames[] = {
        'G','I','F','8','9','a', (uint8_t)width,(uint8_t)(width >> 8),
        (uint8_t)height,(uint8_t)(height >> 8), 0x80,0,0, 255,0,0, 0,0,255,
        0x21,0xf9,4,0,10,0,0,0, 0x2c,0,0,0,0,2,0,1,0,0, 2,2,0x04,0x0a,0,
        0x21,0xf9,4,0,10,0,0,0, 0x2c,0,0,0,0,2,0,1,0,0, 2,2,0x4c,0x0a,0, 0x3b
    };
    return [NSData dataWithBytes:frames length:sizeof(frames)];
}

static void TestFirstFrame(void) {
    NSData *instructions = Instructions(@[Stroke(@"pen", @"black", @1, @[MarkupPoint(1, 0)])]);
    NSData *rgba = Pixels(BloodMarkup(AnimatedGIF(2, 1), instructions), 2, 1);
    CheckPixel(rgba, 2, 0, 0, (Pixel){ 255, 0, 0, 255 });
    assert(!BloodMarkup(AnimatedGIF(8000, 6001), instructions));
    assert(!BloodMarkup(AnimatedGIF(32769, 32), instructions));
}

static void TestDownsampling(void) {
    @autoreleasepool {
        NSData *instructions = Instructions(@[Stroke(@"pen", @"red", @0.1, @[MarkupPoint(0.75, 0.25)])]);
        NSData *rgba = Pixels(BloodMarkup(Blank(6400, 4096), instructions), 5000, 3200);
        CheckPixel(rgba, 5000, 3750, 800, red);
        CheckPixel(rgba, 5000, 3900, 800, red);
        CheckPixel(rgba, 5000, 3920, 800, clear);
        CheckPixel(rgba, 5000, 3750, 2400, clear);
    }
}

static void TestBadImages(void) {
    NSData *instructions = Instructions(@[Dot()]);
    assert(!BloodMarkup(nil, instructions));
    assert(!BloodMarkup([NSData data], instructions));
    assert(!BloodMarkup([@"<svg/>" dataUsingEncoding:NSUTF8StringEncoding], instructions));
    assert(!BloodMarkup([NSData dataWithBytes:"GIF89a" length:6], instructions));
    NSData *data = [NSMutableData dataWithLength:32 * 32 * 4];
    assert(!BloodMarkup(Encode(UTTypeTIFF, data, 32, 32, kCGColorSpaceSRGB, 0), instructions));
    assert(!BloodMarkup(Blank(32769, 17), instructions));
    assert(!BloodMarkup(Blank(2049, 1), instructions));

    NSData *png = Blank(32, 32);
    assert(!BloodMarkup([png subdataWithRange:NSMakeRange(0, png.length - 1)], instructions));
    NSMutableData *jpeg = [Encode(UTTypeJPEG, data, 32, 32, kCGColorSpaceSRGB, 1) mutableCopy];
    assert(!BloodMarkup([jpeg subdataWithRange:NSMakeRange(0, jpeg.length - 2)], instructions));
    jpeg.length = 32 * 1024 * 1024 + 1;
    assert(!BloodMarkup(jpeg, instructions));
}

static void TestMissingPixels(void) {
    NSData *png = Blank(64, 32);
    NSData *idat = [NSData dataWithBytes:"IDAT" length:4];
    NSRange chunk = [png rangeOfData:idat options:0 range:NSMakeRange(0, png.length)];
    assert(chunk.location != NSNotFound && chunk.location >= 4);
    NSMutableData *header = [[png subdataWithRange:NSMakeRange(0, chunk.location - 4)] mutableCopy];
    [header appendData:[png subdataWithRange:NSMakeRange(png.length - 12, 12)]];
    assert(!BloodMarkup(header, Instructions(@[Dot()])));
}

static void TestJSON(void) {
    NSData *png = Blank(32, 32);
    NSString *valid = @"{\"strokes\":[{\"tool\":\"p\\u0065n\",\"ink\":\"red\",\"width\":2.5e-1,"
                       "\"points\":[{\"y\":0.125,\"x\":0.125}]}]}";
    NSData *instructions = [valid dataUsingEncoding:NSUTF8StringEncoding];
    CheckPixel(Pixels(BloodMarkup(png, instructions), 32, 32), 32, 4, 4, red);
    assert(!BloodMarkup(png, nil));
    assert(!BloodMarkup(png, [NSData data]));
    assert(!BloodMarkup(png, [valid dataUsingEncoding:NSUTF16LittleEndianStringEncoding]));
    assert(!BloodMarkup(png, [valid dataUsingEncoding:NSUTF32BigEndianStringEncoding]));
    for (NSString *invalid in @[
        @"{", @"[]", @"null", @"{}", @"{\"strokes\":null}", @"{\"strokes\":{}}", @"{\"strokes\":[]}",
        [valid stringByAppendingString:@"{}"],
        [valid stringByReplacingOccurrencesOfString:@"}]" withString:@"}, ]"],
        [valid stringByReplacingOccurrencesOfString:@"2.5e-1" withString:@"1e999"],
        [valid stringByReplacingOccurrencesOfString:@"2.5e-1" withString:@"NaN"],
        [valid stringByReplacingOccurrencesOfString:@"2.5e-1" withString:@"0,\"width\":0.25"],
        [valid stringByReplacingOccurrencesOfString:@"\"strokes\"" withString:@"\"extra\":0,\"strokes\""]
    ]) {
        assert(!BloodMarkup(png, [invalid dataUsingEncoding:NSUTF8StringEncoding]));
    }
    NSMutableData *bad = [instructions mutableCopy];
    [bad appendBytes:"\0" length:1];
    assert(!BloodMarkup(png, bad));
    [bad replaceBytesInRange:NSMakeRange(bad.length - 1, 1) withBytes:"\xff"];
    assert(!BloodMarkup(png, bad));
}

static void RejectStroke(NSData *png, id invalid) {
    assert(!BloodMarkup(png, Instructions(@[Dot(), invalid])));
}

static void TestStrokeFields(void) {
    NSData *png = Blank(32, 32);
    RejectStroke(png, NSNull.null);
    RejectStroke(png, @[]);
    NSMutableDictionary *extra = [Dot() mutableCopy];
    extra[@"opacity"] = @1;
    RejectStroke(png, extra);

    NSDictionary *invalid = @{
        @"tool": @[@"Pen", @"line", @0, NSNull.null],
        @"ink": @[@"purple", @"Red", @[], NSNull.null],
        @"width": @[@0, @-0.1, @1.01, @YES, @NO, @"0.25", NSNull.null],
        @"points": @[@[], @{}, NSNull.null, @[NSNull.null], @[@[]], @[@{ @"x": @1 }],
                     @[@{ @"x": @0, @"y": @0, @"z": @0 }]]
    };
    for (NSString *key in invalid) {
        NSMutableDictionary *stroke = [Dot() mutableCopy];
        [stroke removeObjectForKey:key];
        RejectStroke(png, stroke);
        for (id value in invalid[key]) {
            stroke[key] = value;
            RejectStroke(png, stroke);
        }
    }
    for (id value in @[@-0.01, @1.01, @YES, @NO, @"0", NSNull.null]) {
        RejectStroke(png, Stroke(@"pen", @"blue", @1, @[@{ @"x": value, @"y": @0 }]));
        RejectStroke(png, Stroke(@"pen", @"blue", @1, @[@{ @"x": @0, @"y": value }]));
    }
}

static void TestShapePoints(void) {
    NSData *png = Blank(32, 32);
    NSDictionary *start = MarkupPoint(0, 0), *end = MarkupPoint(1, 1);
    for (NSString *tool in @[@"arrow", @"rectangle", @"ellipse"]) {
        RejectStroke(png, Stroke(tool, @"red", @0.1, @[start]));
        RejectStroke(png, Stroke(tool, @"red", @0.1, @[start, end, end]));
        RejectStroke(png, Stroke(tool, @"red", @0.1, @[start, start]));
    }
    for (NSString *tool in @[@"rectangle", @"ellipse"]) {
        RejectStroke(png, Stroke(tool, @"red", @0.1, @[start, MarkupPoint(1, 0)]));
        RejectStroke(png, Stroke(tool, @"red", @0.1, @[start, MarkupPoint(0, 1)]));
    }

    NSData *instructions = Instructions(@[Stroke(@"pen", @"yellow", @0.25, @[start, end])]);
    NSData *rgba = Pixels(BloodMarkup(png, instructions), 32, 32);
    CheckPixel(rgba, 32, 0, 0, yellow);
    CheckPixel(rgba, 32, 31, 31, yellow);
}

static void TestStrokeLimit(void) {
    NSData *png = Blank(32, 32);
    NSMutableArray *strokes = [NSMutableArray array];
    for (NSUInteger i = 0; i < 127; i++) [strokes addObject:Dot()];
    [strokes addObject:Stroke(@"pen", @"blue", @0.25, @[MarkupPoint(1, 1)])];
    NSData *rgba = Pixels(BloodMarkup(png, Instructions(strokes)), 32, 32);
    CheckPixel(rgba, 32, 4, 4, red);
    CheckPixel(rgba, 32, 31, 31, blue);
    [strokes addObject:Dot()];
    assert(!BloodMarkup(png, Instructions(strokes)));
}

static void TestPointLimit(void) {
    NSData *png = Blank(32, 32);
    NSMutableArray *points = [NSMutableArray array];
    NSDictionary *center = MarkupPoint(0.5, 0.5);
    for (NSUInteger i = 0; i < 8190; i++) [points addObject:center];
    NSArray *strokes = @[
        Stroke(@"pen", @"red", @0.25, points),
        Stroke(@"rectangle", @"blue", @0.125, @[MarkupPoint(0.25, 0.25), MarkupPoint(0.75, 0.75)])
    ];
    NSData *rgba = Pixels(BloodMarkup(png, Instructions(strokes)), 32, 32);
    CheckPixel(rgba, 32, 16, 16, red);
    CheckPixel(rgba, 32, 8, 16, blue);
    [points addObject:center];
    NSData *tooMany = Instructions(strokes);
    assert(tooMany.length < 512 * 1024);
    assert(!BloodMarkup(png, tooMany));
}

static void TestByteLimit(void) {
    NSData *png = Blank(32, 32);
    NSMutableData *data = [Instructions(@[Dot()]) mutableCopy];
    NSUInteger length = data.length;
    data.length = 512 * 1024;
    memset((uint8_t *)data.mutableBytes + length, ' ', data.length - length);
    CheckPixel(Pixels(BloodMarkup(png, data), 32, 32), 32, 4, 4, red);
    [data appendBytes:" " length:1];
    assert(!BloodMarkup(png, data));
}

int main(void) {
    @autoreleasepool {
        TestPen();
        TestOutlines();
        TestArrows();
        TestColorAndAlpha();
        TestJPEGOrientations();
        TestWebP();
        TestFirstFrame();
        TestDownsampling();
        TestBadImages();
        TestMissingPixels();
        TestJSON();
        TestStrokeFields();
        TestShapePoints();
        TestStrokeLimit();
        TestPointLimit();
        TestByteLimit();
    }
    return 0;
}

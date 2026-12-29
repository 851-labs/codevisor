#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#undef NDEBUG
#include <assert.h>
#include <stdlib.h>
#include <string.h>

NSData *BloodDecode(NSData *input, NSUInteger maxWidth, NSUInteger maxHeight,
                    NSUInteger *width, NSUInteger *height);
NSData *BloodClipboardPNG(NSData *input);
NSData *BloodResize(NSData *rgba, NSUInteger w, NSUInteger h, NSUInteger targetW, NSUInteger targetH);

static NSData *EncodeImage(UTType *type, NSData *pixels, NSUInteger w, NSUInteger h,
                           CFStringRef spaceName, NSDictionary *options) {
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
    CGImageDestinationAddImage(destination, image, (__bridge CFDictionaryRef)options);
    bool success = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    CGImageRelease(image);
    assert(success && data.length);
    return data;
}

static NSData *Encode(UTType *type, NSData *pixels, NSUInteger w, NSUInteger h,
                      CFStringRef spaceName, NSUInteger orientation) {
    NSDictionary *options = nil;
    if (orientation) {
        options = @{ (__bridge NSString *)kCGImagePropertyOrientation: @(orientation),
                     (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @1.0 };
    }
    return EncodeImage(type, pixels, w, h, spaceName, options);
}

static NSData *RedWebP(NSUInteger width, NSUInteger height) {
    uint32_t size = (uint32_t)((width - 1) | ((height - 1) << 14));
    const uint8_t bytes[] = {
        'R','I','F','F', 22,0,0,0, 'W','E','B','P', 'V','P','8','L', 10,0,0,0,
        0x2f, (uint8_t)size, (uint8_t)(size >> 8), (uint8_t)(size >> 16), (uint8_t)(size >> 24),
        0x88,0xfe,0x47,0xff,0x03
    };
    return [NSData dataWithBytes:bytes length:sizeof(bytes)];
}

static NSData *Decode(NSData *input, NSUInteger maxW, NSUInteger maxH, NSUInteger w, NSUInteger h) {
    NSUInteger width = 0, height = 0;
    NSData *rgba = BloodDecode(input, maxW, maxH, &width, &height);
    assert(width == w && height == h);
    assert(rgba.length == w * h * 4);
    return rgba;
}

static void CheckPNG(NSData *png, NSUInteger w, NSUInteger h) {
    assert(png.length);
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)png, NULL);
    assert(source && CGImageSourceGetCount(source) == 1);
    assert([UTTypePNG.identifier isEqualToString:(__bridge NSString *)CGImageSourceGetType(source)]);
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    assert([properties[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedIntegerValue] == w);
    assert([properties[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedIntegerValue] == h);
    NSNumber *orientation = properties[(__bridge NSString *)kCGImagePropertyOrientation];
    assert(!orientation || [orientation isEqualToNumber:@1]);
    CFRelease(source);
}

static void TestStraightPixels(void) {
    const uint8_t bytes[] = {
        220,10,90,64, 23,80,130,255,
        4,195,77,255, 0,0,255,128
    };
    NSData *pixels = [NSData dataWithBytes:bytes length:sizeof(bytes)];
    NSData *png = Encode(UTTypePNG, pixels, 2, 2, kCGColorSpaceSRGB, 0);
    assert([Decode(png, 640, 560, 2, 2) isEqualToData:pixels]);
    NSData *clipboard = BloodClipboardPNG(png);
    CheckPNG(clipboard, 2, 2);
    assert([Decode(clipboard, 2, 2, 2, 2) isEqualToData:pixels]);

    const uint8_t gray[] = { 128, 128, 128, 255 };
    NSData *linear = [NSData dataWithBytes:gray length:sizeof(gray)];
    NSData *encoded = Encode(UTTypePNG, linear, 1, 1, kCGColorSpaceLinearSRGB, 0);
    NSData *converted = Decode(encoded, 1, 1, 1, 1);
    const uint8_t *rgb = converted.bytes;
    for (NSUInteger c = 0; c < 3; c++) assert(abs(rgb[c] - 188) <= 2);
    assert(rgb[3] == 255);
}

static NSData *AnimatedGIF(uint16_t width, uint16_t height) {
    const uint8_t frames[] = {
        'G','I','F','8','9','a', (uint8_t)width,(uint8_t)(width >> 8),
        (uint8_t)height,(uint8_t)(height >> 8), 0x80,0,0, 255,0,0, 0,0,255,
        0x21,0xf9,4,0,10,0,0,0, 0x2c,0,0,0,0,1,0,1,0,0, 2,2,0x44,1,0,
        0x21,0xf9,4,0,10,0,0,0, 0x2c,0,0,0,0,1,0,1,0,0, 2,2,0x4c,1,0, 0x3b
    };
    return [NSData dataWithBytes:frames length:sizeof(frames)];
}

static void TestFirstFrame(void) {
    NSData *gif = AnimatedGIF(1, 1);
    const uint8_t red[] = { 255, 0, 0, 255 };
    NSData *expected = [NSData dataWithBytes:red length:sizeof(red)];
    for (NSData *input in @[gif, RedWebP(1, 1)]) {
        assert([Decode(input, 2048, 2048, 1, 1) isEqualToData:expected]);
    }
    NSData *clipboard = BloodClipboardPNG(gif);
    CheckPNG(clipboard, 1, 1);
    assert([Decode(clipboard, 1, 1, 1, 1) isEqualToData:expected]);
}

static const uint8_t colors[][4] = {
    { 255, 0, 0, 255 }, { 0, 255, 0, 255 }, { 0, 0, 255, 255 }, { 255, 255, 0, 255 }
};

static NSData *Quadrants(NSUInteger w, NSUInteger h) {
    NSMutableData *data = [NSMutableData dataWithLength:w * h * 4];
    uint8_t *pixels = data.mutableBytes;
    for (NSUInteger y = 0; y < h; y++) {
        for (NSUInteger x = 0; x < w; x++) {
            NSUInteger index = 2 * (y >= h / 2) + (x >= w / 2);
            memcpy(pixels + (y * w + x) * 4, colors[index], 4);
        }
    }
    return data;
}

static void CheckCorners(NSData *rgba, NSUInteger w, NSUInteger h, const uint8_t corners[4], uint8_t alpha) {
    const uint8_t *pixels = rgba.bytes;
    for (NSUInteger j = 0; j < 4; j++) {
        NSUInteger x = (j % 2) * (w / 2) + w / 4;
        NSUInteger y = (j / 2) * (h / 2) + h / 4;
        const uint8_t *pixel = pixels + (y * w + x) * 4;
        const uint8_t *expected = colors[corners[j]];
        for (NSUInteger c = 0; c < 3; c++) assert(abs(pixel[c] - expected[c]) <= 20);
        assert(pixel[3] == alpha);
    }
}

static void CheckOrientation(NSData *input, NSUInteger w, NSUInteger h, const uint8_t corners[4], uint8_t alpha) {
    CheckCorners(Decode(input, w, h, w, h), w, h, corners, alpha);
    NSData *clipboard = BloodClipboardPNG(input);
    CheckPNG(clipboard, w, h);
    CheckCorners(Decode(clipboard, w, h, w, h), w, h, corners, alpha);
}

static NSData *WebPWithChunks(NSData *chunks) {
    const uint8_t bytes[] = {
        'R','I','F','F', 0,0,0,0, 'W','E','B','P',
        'V','P','8','X', 10,0,0,0, chunks ? 0x18 : 0x10,0,0,0, 7,0,0, 3,0,0,
        'V','P','8','L', 24,0,0,0, 0x2f,7,0xc0,0,0x10,
        0x98,0xff,0xf9,0x9f,0xff,0x02,0x86,0x24,0x25,0x89,0x24,0x25,0x09,0x49,0x6e,0x1b,0x49,0x6e,0x1b
    };
    NSMutableData *data = [NSMutableData dataWithBytes:bytes length:sizeof(bytes)];
    if (chunks) [data appendData:chunks];
    uint32_t size = CFSwapInt32HostToLittle((uint32_t)(data.length - 8));
    [data replaceBytesInRange:NSMakeRange(4, sizeof(size)) withBytes:&size];
    return data;
}

static NSMutableData *ExifChunk(NSData *exif) {
    NSMutableData *chunk = [NSMutableData dataWithBytes:"EXIF" length:4];
    uint32_t size = CFSwapInt32HostToLittle((uint32_t)exif.length);
    [chunk appendBytes:&size length:sizeof(size)];
    [chunk appendData:exif];
    if (exif.length & 1) [chunk appendBytes:"\0" length:1];
    return chunk;
}

static NSData *WebPWithExif(NSData *exif) {
    return WebPWithChunks(ExifChunk(exif));
}

static NSData *WebPQuadrants(uint8_t orientation) {
    const uint8_t exif[] = {
        'E','x','i','f',0,0, 'I','I',42,0,8,0,0,0, 1,0,
        0x12,1,3,0,1,0,0,0,orientation,0,0,0, 0,0,0,0
    };
    return WebPWithExif([NSData dataWithBytes:exif length:sizeof(exif)]);
}

static NSData *BigEndianExif(uint8_t orientation) {
    const uint8_t tiff[] = {
        'M','M',0,42,0,0,0,10, 0,0, 0,2,
        1,0,0,3,0,0,0,1,0,8,0,0,
        1,0x12,0,3,0,0,0,1,0,orientation,0,0, 0,0,0,0
    };
    return [NSData dataWithBytes:tiff length:sizeof(tiff)];
}

static void TestOrientations(void) {
    const uint8_t corners[][4] = {
        { 0, 1, 2, 3 }, { 1, 0, 3, 2 }, { 3, 2, 1, 0 }, { 2, 3, 0, 1 },
        { 0, 2, 1, 3 }, { 2, 0, 3, 1 }, { 3, 1, 2, 0 }, { 1, 3, 0, 2 }
    };
    NSData *pixels = Quadrants(64, 32);
    for (NSUInteger i = 0; i < 8; i++) {
        NSData *jpeg = Encode(UTTypeJPEG, pixels, 64, 32, kCGColorSpaceSRGB, i + 1);
        NSUInteger w = i < 4 ? 64 : 32;
        NSUInteger h = i < 4 ? 32 : 64;
        CheckOrientation(jpeg, w, h, corners[i], 255);
        CheckCorners(Decode(jpeg, 32, 32, w / 2, h / 2), w / 2, h / 2, corners[i], 255);

        uint8_t direction = (uint8_t)(i + 1);
        NSUInteger webpW = i < 4 ? 8 : 4, webpH = i < 4 ? 4 : 8;
        CheckOrientation(WebPQuadrants(direction), webpW, webpH, corners[i], 128);
        CheckOrientation(WebPWithExif(BigEndianExif(direction)), webpW, webpH, corners[i], 128);
    }

    CheckOrientation(WebPWithChunks(nil), 8, 4, corners[0], 128);
    const uint8_t widthOnly[] = {
        'I','I',42,0,8,0,0,0, 1,0, 0,1,3,0,1,0,0,0,8,0,0,0, 0,0,0,0
    };
    NSData *exif = [NSData dataWithBytes:widthOnly length:sizeof(widthOnly)];
    CheckOrientation(WebPWithExif(exif), 8, 4, corners[0], 128);
}

static void TestFitAndClipboard(void) {
    NSData *wide = Quadrants(2560, 40);
    NSData *png = Encode(UTTypePNG, wide, 2560, 40, kCGColorSpaceSRGB, 0);
    Decode(png, NSUIntegerMax, NSUIntegerMax, 2048, 32);
    Decode(png, 640, 560, 640, 10);
    Decode(png, 320, 280, 320, 5);
    Decode(png, 16, 16, 16, 1);

    NSData *jpeg = Encode(UTTypeJPEG, wide, 2560, 40, kCGColorSpaceSRGB, 6);
    Decode(jpeg, 2048, 2048, 32, 2048);
    Decode(jpeg, 320, 280, 4, 280);
    CheckPNG(BloodClipboardPNG(jpeg), 40, 2560);
    Decode(WebPQuadrants(6), 4, 6, 3, 6);
}

static void TestWebPClipboard(void) {
    const uint8_t portrait[] = {
        'R','I','F','F', 80,0,0,0, 'W','E','B','P',
        'V','P','8','X', 10,0,0,0, 0x18,0,0,0, 0x5b,0x0a,0, 2,0,0,
        'V','P','8','L', 10,0,0,0, 0x2f,0x5b,0x8a,0,0x10, 0x88,0xfe,0x47,0x01,0x03,
        'E','X','I','F', 32,0,0,0, 'E','x','i','f',0,0,
        'I','I',42,0,8,0,0,0, 1,0, 0x12,1,3,0,1,0,0,0,6,0,0,0, 0,0,0,0
    };
    NSData *webp = [NSData dataWithBytes:portrait length:sizeof(portrait)];
    NSData *png = BloodClipboardPNG(webp);
    CheckPNG(png, 3, 2652);
    NSData *pixels = Decode(png, 640, 560, 1, 560);
    const uint8_t *first = pixels.bytes;
    assert(first[0] == 255 && first[1] == 0 && first[2] == 0);
    assert(abs(first[3] - 128) <= 1);
}

static void TestReduction(void) {
    NSMutableData *lines = [NSMutableData dataWithLength:1025 * 17 * 4];
    uint8_t *pixels = lines.mutableBytes;
    const uint8_t stroke[] = { 255, 112, 48, 255 };
    for (NSUInteger y = 0; y < 17; y++) {
        for (NSUInteger x = 0; x < 1025; x += 4) {
            memcpy(pixels + (y * 1025 + x) * 4, stroke, 4);
        }
    }
    NSData *reduced = BloodResize(lines, 1025, 17, 129, 3);
    assert(reduced.length == 129 * 3 * 4);
    const uint8_t *pixel = (const uint8_t *)reduced.bytes + 125 * 4;
    assert(pixel[3] > 45 && pixel[3] < 80);
    assert(pixel[0] > 230 && pixel[2] < 60);

    NSData *corners = Quadrants(64, 64);
    NSData *stretched = BloodResize(corners, 64, 64, 20, 16);
    assert(stretched.length == 20 * 16 * 4);
    const uint8_t *rgba = stretched.bytes;
    assert(!memcmp(rgba + (4 * 20 + 5) * 4, colors[0], 4));
    assert(!memcmp(rgba + (11 * 20 + 14) * 4, colors[3], 4));

    const uint8_t pair[] = { 255, 0, 0, 255, 0, 0, 255, 0 };
    NSMutableData *edge = [NSMutableData dataWithBytes:pair length:sizeof(pair)];
    NSData *mixed = BloodResize(edge, 2, 1, 1, 1);
    assert(!memcmp(edge.bytes, pair, sizeof(pair)));
    assert(mixed.length == 4);
    const uint8_t *sample = mixed.bytes;
    assert(sample[0] == 255 && sample[1] == 0 && sample[2] == 0);
    assert(abs(sample[3] - 128) <= 1);
}

static void Reject(NSData *input) {
    NSUInteger w = 42, h = 42;
    assert(!BloodDecode(input, 320, 280, &w, &h));
    assert(w == 0 && h == 0);
    assert(!BloodClipboardPNG(input));
}

static void TestMalformedWebPExif(void) {
    NSData *valid = BigEndianExif(6);
    for (NSUInteger length = 0; length < valid.length; length++) {
        NSData *truncated = [valid subdataWithRange:NSMakeRange(0, length)];
        Reject(WebPWithExif(truncated));
    }

    const NSUInteger ifdOffset = 4, entryCount = 10, widthTag = 12, orientationTag = 24;
    const NSUInteger type = orientationTag + 2, count = orientationTag + 4, value = orientationTag + 8;
    const struct { NSUInteger index; uint8_t byte; } corruptions[] = {
        { 1, 'I' }, { 3, 43 }, { ifdOffset, 255 }, { ifdOffset + 3, 4 }, { entryCount, 255 },
        { widthTag + 1, 0x12 }, { type + 1, 8 }, { count, 1 }, { count + 3, 0 }, { count + 3, 2 },
        { value, 1 }, { value + 1, 0 }, { value + 1, 9 }
    };
    for (NSUInteger i = 0; i < sizeof(corruptions) / sizeof(corruptions[0]); i++) {
        NSMutableData *exif = [valid mutableCopy];
        uint8_t *bytes = exif.mutableBytes;
        assert(corruptions[i].index < exif.length);
        bytes[corruptions[i].index] = corruptions[i].byte;
        Reject(WebPWithExif(exif));
    }
}

static void TestWebPChunks(void) {
    NSMutableData *odd = [NSMutableData dataWithBytes:"Exif\0\0" length:6];
    [odd appendData:BigEndianExif(6)];
    [odd appendBytes:"\0" length:1];
    NSMutableData *chunk = ExifChunk(odd);
    Decode(WebPWithChunks(chunk), 8, 8, 4, 8);
    chunk.length -= 1;
    Reject(WebPWithChunks(chunk));

    NSMutableData *duplicate = ExifChunk(BigEndianExif(6));
    [duplicate appendData:ExifChunk(BigEndianExif(1))];
    Reject(WebPWithChunks(duplicate));
    Reject(WebPWithChunks([NSData dataWithBytes:"EXIF\0\0" length:6]));
    Reject(WebPWithChunks([NSData dataWithBytes:"EXIF\xff\xff\xff\xff" length:8]));
}

static void TestImageBounds(void) {
    Decode(Encode(UTTypePNG, Quadrants(8000, 6000), 8000, 6000, kCGColorSpaceSRGB, 1), 32, 24, 32, 24);
    Reject(Encode(UTTypePNG, Quadrants(8000, 6001), 8000, 6001, kCGColorSpaceSRGB, 1));
    Decode(RedWebP(2048, 1), 16, 16, 16, 1);
    Reject(RedWebP(2049, 1));
    Reject(RedWebP(1, 2049));
    Reject(AnimatedGIF(8000, 6001));
    Reject(AnimatedGIF(32769, 17));

    NSData *strip = [NSMutableData dataWithLength:32769 * 17 * 4];
    Reject(Encode(UTTypePNG, strip, 17, 32769, kCGColorSpaceSRGB, 0));
    assert(!BloodResize(strip, 32769, 17, 32, 1));
    assert(!BloodResize(Quadrants(1, 2049), 1, 2049, 1, 32));
}

static NSData *NoiseJPEG(void) {
    @autoreleasepool {
        const NSUInteger w = 6000, h = 4800;
        NSMutableData *pixels = [NSMutableData dataWithLength:w * h * 4];
        uint8_t *pixel = pixels.mutableBytes;
        uint32_t state = 1;
        for (NSUInteger i = 0; i < w * h; i++, pixel += 4) {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            pixel[0] = (uint8_t)state;
            pixel[1] = (uint8_t)(state >> 8);
            pixel[2] = (uint8_t)(state >> 16);
            pixel[3] = 255;
        }
        NSDictionary *options = @{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.5 };
        return EncodeImage(UTTypeJPEG, pixels, w, h, kCGColorSpaceSRGB, options);
    }
}

static void TestClipboardLimit(void) {
    @autoreleasepool {
        CheckPNG(BloodClipboardPNG(Encode(UTTypePNG, Quadrants(8000, 6000), 8000, 6000, kCGColorSpaceSRGB, 1)), 8000, 6000);
    }
    @autoreleasepool {
        NSData *jpeg = NoiseJPEG();
        assert(jpeg.length <= 32 * 1024 * 1024);
        Decode(jpeg, 40, 32, 40, 32);
        assert(!BloodClipboardPNG(jpeg));
    }
}

static void TestTruncatedPixels(void) {
    NSData *pixels = Quadrants(64, 32);
    NSData *png = Encode(UTTypePNG, pixels, 64, 32, kCGColorSpaceSRGB, 0);
    NSData *idat = [NSData dataWithBytes:"IDAT" length:4];
    NSRange chunk = [png rangeOfData:idat options:0 range:NSMakeRange(0, png.length)];
    assert(chunk.location != NSNotFound && NSMaxRange(chunk) + 3 < png.length);
    Reject([png subdataWithRange:NSMakeRange(0, NSMaxRange(chunk) + 3)]);

    NSData *jpeg = Encode(UTTypeJPEG, pixels, 64, 32, kCGColorSpaceSRGB, 1);
    NSData *sos = [NSData dataWithBytes:"\xff\xda" length:2];
    NSRange scan = [jpeg rangeOfData:sos options:NSDataSearchBackwards range:NSMakeRange(0, jpeg.length)];
    assert(scan.location != NSNotFound && NSMaxRange(scan) + 2 < jpeg.length);
    const uint8_t *header = (const uint8_t *)jpeg.bytes + NSMaxRange(scan);
    NSUInteger start = NSMaxRange(scan) + ((NSUInteger)header[0] << 8) + header[1];
    assert(start + 1 < jpeg.length);
    Reject([jpeg subdataWithRange:NSMakeRange(0, start + 1)]);

    NSData *webp = RedWebP(16, 16);
    Reject([webp subdataWithRange:NSMakeRange(0, webp.length - 3)]);
    Reject([AnimatedGIF(1, 1) subdataWithRange:NSMakeRange(0, 40)]);
}

static void TestRejections(void) {
    Reject(nil);
    Reject([NSData data]);
    Reject([@"<svg width='1' height='1'/>" dataUsingEncoding:NSUTF8StringEncoding]);
    Reject([@"/picture.png" dataUsingEncoding:NSUTF8StringEncoding]);
    Reject(Encode(UTTypeTIFF, Quadrants(2, 2), 2, 2, kCGColorSpaceSRGB, 0));
    Reject([NSData dataWithBytes:"GIF89a" length:6]);
    Reject([NSData dataWithBytes:"\xff\xd8\xff" length:3]);
    Reject([NSData dataWithBytes:"RIFF0000WEBP" length:12]);
    Reject(WebPQuadrants(0));
    Reject(WebPQuadrants(9));

    NSData *png = Encode(UTTypePNG, Quadrants(2, 2), 2, 2, kCGColorSpaceSRGB, 0);
    Reject([png subdataWithRange:NSMakeRange(0, 33)]);
    NSMutableData *large = [png mutableCopy];
    large.length = 32 * 1024 * 1024 + 1;
    Reject(large);

    NSUInteger w, h;
    assert(!BloodDecode(png, 0, 1, &w, &h));
    assert(!BloodDecode(png, 1, 0, &w, &h));
    assert(!BloodDecode(png, 1, 1, NULL, &h));
    assert(!BloodDecode(png, 1, 1, &w, NULL));
}

static void TestRawBounds(void) {
    NSData *pixel = Quadrants(1, 1);
    assert(!BloodResize(nil, 1, 1, 1, 1));
    assert(!BloodResize([NSData data], 0, 1, 1, 1));
    assert(!BloodResize([NSData data], 1, 0, 1, 1));
    assert(!BloodResize(pixel, NSUIntegerMax, NSUIntegerMax, 1, 1));
    assert(!BloodResize(pixel, 1, 1, 0, 1));
    assert(!BloodResize(pixel, 1, 1, 1, 0));
    assert(!BloodResize(pixel, 1, 1, 2049, 1));
    assert(!BloodResize(pixel, 1, 1, 1, 2049));
    assert(!BloodResize([NSMutableData dataWithLength:3], 1, 1, 1, 1));
    assert(!BloodResize([NSMutableData dataWithLength:5], 1, 1, 1, 1));
}

int main(void) {
    @autoreleasepool {
        TestStraightPixels();
        TestFirstFrame();
        TestOrientations();
        TestFitAndClipboard();
        TestWebPClipboard();
        TestMalformedWebPExif();
        TestWebPChunks();
        TestReduction();
        TestImageBounds();
        TestClipboardLimit();
        TestTruncatedPixels();
        TestRejections();
        TestRawBounds();
    }
    return 0;
}

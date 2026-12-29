#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

NSData *BloodAvatar(NSData *svg, NSUInteger side, BOOL portrait);

@interface UnreadableAvatarData : NSData
@end

@implementation UnreadableAvatarData
- (NSUInteger)length {
    @throw [NSException exceptionWithName:NSInternalInconsistencyException reason:@"Unreadable avatar" userInfo:nil];
}

- (const void *)bytes {
    return NULL;
}
@end

static NSData *SquareSVG(unsigned side, NSString *content) {
    NSString *svg = [NSString stringWithFormat:
        @"<svg xmlns='http://www.w3.org/2000/svg' width='%u' height='%u'>%@</svg>",
        side, side, content];
    return [svg dataUsingEncoding:NSUTF8StringEncoding];
}

static void Require(BOOL condition, const char *message) {
    if (condition) return;
    fprintf(stderr, "%s\n", message);
    exit(EXIT_FAILURE);
}

static void ExpectPixel(NSData *pixels, unsigned side, unsigned x, unsigned y, uint32_t expected) {
    Require(pixels.length == side * side * 4, "Expected a tightly packed square RGBA image");
    Require(x < side && y < side, "Pixel outside image");
    const uint8_t *p = (const uint8_t *)pixels.bytes + 4 * (y * side + x);
    for (unsigned channel = 0; channel < 4; channel++) {
        uint8_t value = (uint8_t)(expected >> (24 - 8 * channel));
        int tolerance = channel == 3 && (value == 0 || value == 255) ? 0 : 2;
        if (abs(p[channel] - value) <= tolerance) continue;
        fprintf(stderr, "Side %u at (%u, %u) expected %08x, got %02x%02x%02x%02x\n",
                side, x, y, expected, p[0], p[1], p[2], p[3]);
        exit(EXIT_FAILURE);
    }
}

static void TestWholeImage(void) {
    NSData *svg = SquareSVG(8,
        @"<rect width='4' height='4' fill='#f02040'/>"
         "<rect x='4' width='4' height='4' fill='#ff8000' fill-opacity='0.5'/>"
         "<rect x='4' y='4' width='4' height='4' fill='#1040ee'/>");
    NSData *pixels = BloodAvatar(svg, 16, NO);
    ExpectPixel(pixels, 16, 1, 1, 0xf02040ff);
    ExpectPixel(pixels, 16, 14, 1, 0xff800080);
    ExpectPixel(pixels, 16, 1, 14, 0x00000000);
    ExpectPixel(pixels, 16, 14, 14, 0x1040eeff);
}

static void TestSwatch(void) {
    NSData *svg = SquareSVG(16,
        @"<linearGradient id='fill' x2='0' y2='1'>"
         "<stop offset='0' stop-color='#ff0000'/><stop offset='1' stop-color='#0000ff'/>"
         "</linearGradient><circle cx='8' cy='8' r='8' fill='url(#fill)'/>");
    NSData *pixels = BloodAvatar(svg, 16, NO);
    ExpectPixel(pixels, 16, 0, 0, 0x00000000);
    ExpectPixel(pixels, 16, 8, 2, 0xd70028ff);
    ExpectPixel(pixels, 16, 8, 13, 0x2800d7ff);
}

static void TestBodyColorSwatch(void) {
    NSString *circle = @"\n    <linearGradient id=\"fill\" x2=\"0\" y2=\"1\">"
                        "<stop offset=\"0\" stop-color=\"#ff0000\"/>"
                        "<stop offset=\"0.5\" stop-color=\"#00FF00\"/>"
                        "<stop offset=\"1\" stop-color=\"#0000ff\"/></linearGradient>\n    "
                        "<circle cx=\"24\" cy=\"24\" r=\"24\" fill=\"url(#fill)\"/>\n  ";
    NSData *pixels = BloodAvatar(SquareSVG(48, circle), 48, NO);
    ExpectPixel(pixels, 48, 0, 0, 0x00000000);
    ExpectPixel(pixels, 48, 24, 4, 0xcf3000ff);
    ExpectPixel(pixels, 48, 24, 23, 0x05fa00ff);
    ExpectPixel(pixels, 48, 24, 24, 0x00fa05ff);
    ExpectPixel(pixels, 48, 24, 43, 0x0030cfff);

    NSString *artwork = [circle stringByAppendingString:@"<rect width='8' height='8' fill='#119977'/>"];
    ExpectPixel(BloodAvatar(SquareSVG(48, artwork), 48, NO), 48, 2, 2, 0x119977ff);
}

static void TestSolidSwatch(void) {
    NSData *svg = SquareSVG(24, @"<circle cx='12' cy='12' r='12' fill='#00FFFF'/>");
    NSData *pixels = BloodAvatar(svg, 24, NO);
    ExpectPixel(pixels, 24, 0, 0, 0x00000000);
    ExpectPixel(pixels, 24, 12, 12, 0x00ffffff);
}

static void TestPortrait(void) {
    NSData *svg = SquareSVG(384, @"<rect width='144' height='240' fill='#119977'/>");
    NSData *pixels = BloodAvatar(svg, 36, YES);
    ExpectPixel(pixels, 36, 0, 0, 0x00000000);
    ExpectPixel(pixels, 36, 35, 0, 0x00000000);
    ExpectPixel(pixels, 36, 0, 35, 0x00000000);
    ExpectPixel(pixels, 36, 35, 35, 0x00000000);
    ExpectPixel(pixels, 36, 10, 26, 0x119977ff);
    ExpectPixel(pixels, 36, 14, 18, 0xebebebff);
    ExpectPixel(pixels, 36, 18, 1, 0xf6f6f6ff);
    ExpectPixel(pixels, 36, 18, 34, 0xe1e1e1ff);

    const uint8_t *row = (const uint8_t *)pixels.bytes + 13 * 36 * 4;
    int left = row[3];
    int right = row[35 * 4 + 3];
    Require(left > 0 && left < 255, "Expected an antialiased circle edge");
    Require(abs(left - right) <= 4, "Artwork must not thicken the circle edge");
}

static void TestPortraitViewBox(void) {
    NSString *svg = @"<svg width=\"384\" height=\"384\" xmlns=\"http://www.w3.org/2000/svg\" "
                     "viewBox=\"65 70 370 370\" class=\"bot-mascot-svg\" data-r=\"root\">"
                     "<rect x=\"250\" y=\"255\" width=\"100\" height=\"100\" fill=\"#119977\"/></svg>";
    NSData *pixels = BloodAvatar([svg dataUsingEncoding:NSUTF8StringEncoding], 88, YES);
    ExpectPixel(pixels, 88, 45, 56, 0x119977ff);
    ExpectPixel(pixels, 88, 42, 56, 0xe8e8e8ff);
    ExpectPixel(pixels, 88, 45, 53, 0xe9e9e9ff);
}

static void TestBadgeCenterSample(void) {
    NSData *svg = SquareSVG(72, @"<rect x='37' y='31' width='1' height='1' fill='#20c080'/>");
    NSData *pixels = BloodAvatar(svg, 18, YES);
    ExpectPixel(pixels, 18, 9, 9, 0x20c080ff);
    ExpectPixel(pixels, 18, 10, 9, 0xebebebff);
}

static void TestOddPortraitCrop(void) {
    NSData *svg = SquareSVG(28,
        @"<rect x='14' y='11' width='1' height='1' fill='#000000' fill-opacity='0.5'/>");
    NSData *pixels = BloodAvatar(svg, 21, YES);
    ExpectPixel(pixels, 21, 10, 10, 0x767676ff);
    ExpectPixel(pixels, 21, 11, 10, 0xecececff);
}

static NSData *SquarePNG(void) {
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
        pixelsWide:8 pixelsHigh:8 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:32 bitsPerPixel:32];
    Require(bitmap.bitmapData != NULL, "Could not create PNG bitmap");
    memset(bitmap.bitmapData, 0xff, 8 * 32);
    return [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}

static NSData *SquarePDF(void) {
    NSMutableData *data = [NSMutableData data];
    CGDataConsumerRef consumer = CGDataConsumerCreateWithCFData((__bridge CFMutableDataRef)data);
    Require(consumer != NULL, "Could not create PDF consumer");
    CGRect page = CGRectMake(0, 0, 8, 8);
    CGContextRef context = CGPDFContextCreate(consumer, &page, NULL);
    CGDataConsumerRelease(consumer);
    Require(context != NULL, "Could not create PDF context");
    CGPDFContextBeginPage(context, NULL);
    CGContextFillRect(context, page);
    CGPDFContextEndPage(context);
    CGPDFContextClose(context);
    CGContextRelease(context);
    return data;
}

static void ExpectRejectedSquare(NSData *source, BOOL portrait, const char *message) {
    Require(source.length > 0 && source.length <= 2 * 1024 * 1024, "Invalid fixture length");
    NSImage *image = [[NSImage alloc] initWithData:source];
    Require(image.valid, "Expected a decodable image fixture");
    NSSize size = image.size;
    Require(size.width > 0 && size.width <= 384 && size.width == size.height, "Expected a small square image");
    Require(!BloodAvatar(source, 18, portrait), message);
}

static void TestInvalidSources(void) {
    ExpectRejectedSquare(SquarePNG(), NO, "Square PNG accepted");
    ExpectRejectedSquare(SquarePDF(), YES, "Square PDF accepted");
    Require(!BloodAvatar((id)NSNull.null, 18, NO), "Non-data source accepted");
    Require(!BloodAvatar([UnreadableAvatarData new], 18, YES), "Unreadable source accepted");

    NSString *wrongNamespace = @"<svg xmlns='urn:other' width='8' height='8'><rect width='8' height='8'/></svg>";
    NSString *truncated = @"<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'><rect width='8' height='8'/>";
    NSString *rectangle = @"<svg xmlns='http://www.w3.org/2000/svg' width='8' height='9'><rect width='8' height='9'/></svg>";
    Require(!BloodAvatar([wrongNamespace dataUsingEncoding:NSUTF8StringEncoding], 18, NO), "Non-SVG XML accepted");
    Require(!BloodAvatar([truncated dataUsingEncoding:NSUTF8StringEncoding], 18, NO), "Truncated SVG accepted");
    Require(!BloodAvatar([rectangle dataUsingEncoding:NSUTF8StringEncoding], 18, YES), "Non-square SVG accepted");
}

static void TestLimits(void) {
    NSData *svg = SquareSVG(1, @"<rect width='1' height='1' fill='#6050a0'/>");
    Require(!BloodAvatar(svg, 0, NO), "Zero side accepted");
    Require(!BloodAvatar(svg, 385, YES), "Oversized side accepted");
    Require(!BloodAvatar(SquareSVG(385, @"<rect width='385' height='385'/>"), 18, NO), "Oversized SVG accepted");
    Require(!BloodAvatar([NSData data], 1, NO), "Empty source accepted");
    Require(!BloodAvatar([@"invalid" dataUsingEncoding:NSUTF8StringEncoding], 1, NO), "Invalid image accepted");
    ExpectPixel(BloodAvatar(svg, 384, YES), 384, 192, 192, 0x6050a0ff);

    NSMutableData *padded = [svg mutableCopy];
    padded.length = 2 * 1024 * 1024;
    memset((uint8_t *)padded.mutableBytes + svg.length, ' ', padded.length - svg.length);
    ExpectPixel(BloodAvatar(padded, 1, NO), 1, 0, 0, 0x6050a0ff);
    [padded appendBytes:" " length:1];
    Require(!BloodAvatar(padded, 1, NO), "Oversized SVG accepted");
}

int main(void) {
    @autoreleasepool {
        TestWholeImage();
        TestSwatch();
        TestBodyColorSwatch();
        TestSolidSwatch();
        TestPortrait();
        TestPortraitViewBox();
        TestOddPortraitCrop();
        TestBadgeCenterSample();
        TestInvalidSources();
        TestLimits();
    }
    return EXIT_SUCCESS;
}

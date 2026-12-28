#import <AppKit/AppKit.h>
#include <stdint.h>

static const NSUInteger nativeMarkByteLimit = 1024;
static const CGFloat nativeMarkSide = 24;

static BOOL nativeMarkDigit(uint8_t byte) {
    return byte >= '0' && byte <= '9';
}

static BOOL nativeMarkNumber(const uint8_t **cursor, const uint8_t *end, CGFloat *value) {
    const uint8_t *p = *cursor;
    if (p == end || *p++ != ' ' || p == end || !nativeMarkDigit(*p)) return NO;
    unsigned whole = *p++ - '0';
    if (p < end && nativeMarkDigit(*p)) whole = whole * 10 + (*p++ - '0');
    unsigned tenths = whole * 10;
    if (p < end && *p == '.') {
        if (++p == end || !nativeMarkDigit(*p)) return NO;
        tenths += *p++ - '0';
    }
    *value = tenths / 10.0;
    *cursor = p;
    return *value <= nativeMarkSide;
}

static int nativeMarkOperands(uint8_t op) {
    switch (op) {
        case 'A': case 'P': case 'Z': return 0;
        case 'W': return 1;
        case 'M': case 'L': return 2;
        case 'O': case 'D': return 3;
        case 'B': case 'Q': return 4;
        case 'R': return 5;
        case 'T': return 6;
        default: return -1;
    }
}

static void nativeMarkShape(CGContextRef context, uint8_t op, const CGFloat *v) {
    if (op == 'O' || op == 'D') {
        CGFloat radius = v[2];
        CGRect bounds = CGRectMake(v[0] - radius, v[1] - radius, 2 * radius, 2 * radius);
        if (op == 'O') CGContextStrokeEllipseInRect(context, bounds);
        else CGContextFillEllipseInRect(context, bounds);
        return;
    }
    if (op == 'T') {
        CGContextMoveToPoint(context, v[0], v[1]);
        CGContextAddLineToPoint(context, v[2], v[3]);
        CGContextAddLineToPoint(context, v[4], v[5]);
        CGContextClosePath(context);
        CGContextFillPath(context);
        return;
    }

    CGRect bounds = CGRectMake(v[0], v[1], v[2], v[3]);
    if (op == 'B') {
        CGContextFillRect(context, bounds);
        return;
    }
    CGFloat radius = MIN(v[4], MIN(v[2], v[3]) / 2);
    if (!radius) {
        CGContextStrokeRect(context, bounds);
        return;
    }
    CGPathRef rect = CGPathCreateWithRoundedRect(bounds, radius, radius, NULL);
    if (!rect) return;
    CGContextAddPath(context, rect);
    CGPathRelease(rect);
    CGContextStrokePath(context);
}

static void nativeMarkDraw(CGContextRef context, uint8_t op, const CGFloat *v, CGPoint start) {
    switch (op) {
        case 'M': CGContextMoveToPoint(context, v[0], v[1]); return;
        case 'L': CGContextAddLineToPoint(context, v[0], v[1]); return;
        case 'Q': CGContextAddQuadCurveToPoint(context, v[0], v[1], v[2], v[3]); return;
        case 'Z': CGContextAddLineToPoint(context, start.x, start.y); return;
    }

    BOOL resume = !CGContextIsPathEmpty(context);
    CGPoint pen = CGPointZero;
    if (resume) {
        pen = CGContextGetPathCurrentPoint(context);
        CGContextStrokePath(context);
    }
    switch (op) {
        case 'W': CGContextSetLineWidth(context, v[0]); break;
        case 'A': CGContextSetAlpha(context, 0.75); break;
        case 'P': CGContextSetAlpha(context, 1); break;
        default: nativeMarkShape(context, op, v); break;
    }
    if (resume) CGContextMoveToPoint(context, pen.x, pen.y);
}

static BOOL nativeMarkRender(const uint8_t *path, NSUInteger length, NSArray<NSGraphicsContext *> *targets) {
    const uint8_t *end = path + length;
    CGPoint start = CGPointZero;
    BOOL positioned = NO;
    while (path < end) {
        uint8_t op = *path++;
        int count = nativeMarkOperands(op);
        if (count < 0) return NO;
        CGFloat values[6];
        for (int i = 0; i < count; i++) {
            if (!nativeMarkNumber(&path, end, &values[i])) return NO;
        }
        if (path < end && (*path++ != ' ' || path == end)) return NO;
        if (op == 'W' && (values[0] < 1 || values[0] > 5)) return NO;
        if (op == 'M') {
            start = CGPointMake(values[0], values[1]);
            positioned = YES;
        }
        if (!positioned && (op == 'L' || op == 'Q' || op == 'Z')) return NO;
        for (NSGraphicsContext *target in targets) nativeMarkDraw(target.CGContext, op, values, start);
    }
    for (NSGraphicsContext *target in targets) {
        CGContextStrokePath(target.CGContext);
        CGContextFlush(target.CGContext);
    }
    return YES;
}

static NSGraphicsContext *nativeMarkCanvas(NSImage *image, NSInteger scale) {
    NSInteger pixels = image.size.width * scale;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
        pixelsWide:pixels pixelsHigh:pixels bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
        isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:32];
    if (!rep) return nil;
    NSGraphicsContext *canvas = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    CGContextRef context = canvas.CGContext;
    if (!context) return nil;
    CGContextClearRect(context, CGRectMake(0, 0, pixels, pixels));
    CGContextTranslateCTM(context, 0, pixels);
    CGContextScaleCTM(context, pixels / nativeMarkSide, -pixels / nativeMarkSide);
    CGContextSetAllowsAntialiasing(context, true);
    CGContextSetShouldAntialias(context, true);
    CGContextSetFlatness(context, 0.1);
    CGContextSetLineCap(context, kCGLineCapRound);
    CGContextSetLineJoin(context, kCGLineJoinRound);
    CGContextSetLineWidth(context, 1.9);
    rep.size = image.size;
    [image addRepresentation:rep];
    return canvas;
}

static BOOL nativeMarkHasInk(NSBitmapImageRep *rep) {
    const uint8_t *row = rep.bitmapData;
    NSInteger width = rep.pixelsWide * 4;
    for (NSInteger y = 0; y < rep.pixelsHigh; y++) {
        for (NSInteger i = 0; i < width; i++) {
            if (row[i]) return YES;
        }
        row += rep.bytesPerRow;
    }
    return NO;
}

static NSImage *nativeMarkImage(const uint8_t *path, NSUInteger length, NSInteger points) {
    if (!path || !length || length > nativeMarkByteLimit || !NSThread.isMainThread) return nil;
    NSImage *image = [[NSImage alloc] initWithSize:NSMakeSize(points, points)];
    NSGraphicsContext *single = nativeMarkCanvas(image, 1);
    NSGraphicsContext *doubleScale = nativeMarkCanvas(image, 2);
    if (!single || !doubleScale || !nativeMarkRender(path, length, @[single, doubleScale])) return nil;
    for (NSBitmapImageRep *rep in image.representations) {
        if (!nativeMarkHasInk(rep)) return nil;
    }
    image.template = YES;
    return image;
}

// The sample images "ridge-N": small vector studies that look the same every time. They are drawn
// at any size, so nothing has to be bundled. `SampleImages.swift` draws the same ones.
#import <AppKit/AppKit.h>
#include "../../ui/mac/ui_pictures.h"

static const int lake_widths[] = { 560, 890, 420, 610, 270, 540, 680, 430 };
static const CGFloat study_height = 420;
/// Sky, horizon, sun, three ridges and the shore.
static const unsigned lake_palettes[5][7] = {
    { 0x5485A7, 0xFAD5A5, 0xFFF1C6, 0x8A9CA9, 0x476E85, 0x1E455D, 0x112E3C },
    { 0x6E989E, 0xFFDFB4, 0xFFF1CB, 0x85AAA4, 0x497F79, 0x275C5D, 0x183434 },
    { 0xDB8780, 0xFFCB92, 0xFFE0A5, 0xBC8682, 0x956C76, 0x593F60, 0x342742 },
    { 0x3D4272, 0xFCA089, 0xFFCF90, 0xB37184, 0x695579, 0x393760, 0x211E3D },
    { 0x364066, 0x98A6C9, 0xFFF6D0, 0x727CA0, 0x505984, 0x293967, 0x191C36 },
};

static NSColor *rgb(unsigned value) {
    return [NSColor colorWithSRGBRed:(value >> 16) / 255.0 green:((value >> 8) & 255) / 255.0 blue:(value & 255) / 255.0 alpha:1];
}

/// A point in fractions of `f`.
static NSPoint in_frame(NSRect f, CGFloat x, CGFloat y) { return NSMakePoint(f.origin.x + f.size.width * x, f.origin.y + f.size.height * y); }

static void polygon(const NSPoint *points, int count, NSColor *fill) {
    NSBezierPath *path = [NSBezierPath bezierPath];
    [path moveToPoint:points[0]];
    for (int i = 1; i < count; i++) [path lineToPoint:points[i]];
    [path closePath];
    [fill setFill];
    [path fill];
}

static void draw_ridge(NSRect f, CGFloat layer, CGFloat seed, NSColor *color) {
    NSPoint points[31] = { in_frame(f, 0, 0.70) };
    for (int i = 0; i < 29; i++) {
        CGFloat x = i / 28.0, offset = layer * 2.3 + seed;
        CGFloat wave = 0.08 * sin(x * 7 + offset) + 0.045 * sin(x * 17 + offset) + 0.017 * cos(x * 40 + offset);
        points[i + 1] = in_frame(f, x, 0.39 + layer * 0.10 + wave);
    }
    points[30] = in_frame(f, 1, 0.70);
    polygon(points, 31, color);
}

static void draw_shore(NSRect f, CGFloat seed, NSColor *color) {
    polygon((NSPoint[]){ in_frame(f, 0, 0.76), in_frame(f, 0.42, 0.91), in_frame(f, 0.72, 1), in_frame(f, 0, 1) }, 4, color);
    for (int i = 0; i < 17; i++) {
        CGFloat x = i * 0.022, base = 0.79 + x * 0.35;
        CGFloat size = (0.17 + 0.1 * sin(i * 2.1 + seed)) * (1 - 2 * x), half = size * f.size.height / f.size.width * 0.18;
        polygon((NSPoint[]){ in_frame(f, x - half, base), in_frame(f, x, base - size), in_frame(f, x + half, base) }, 3, color);
    }
}

static void draw_lake(NSRect f, int index) {
    NSColor *colors[7];
    for (int i = 0; i < 7; i++) colors[i] = rgb(lake_palettes[index % 5][i]);
    CGFloat h = f.size.height, seed = index * 1.84;
    [NSGraphicsContext saveGraphicsState];
    [[NSBezierPath bezierPathWithRect:f] addClip];
    [[[NSGradient alloc] initWithStartingColor:colors[0] endingColor:colors[1]] drawInRect:f angle:90];
    NSPoint sun = in_frame(f, 0.55 + 0.22 * cos(seed), 0.23 + 0.08 * sin(seed * 2));
    CGFloat r = h * 0.094;
    [colors[2] setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(sun.x - r, sun.y - r, 2 * r, 2 * r)] fill];
    for (int layer = 0; layer < 3; layer++) draw_ridge(f, layer, seed, colors[3 + layer]);
    NSRect water = NSMakeRect(f.origin.x, in_frame(f, 0, 0.67).y, f.size.width, h * 0.33);
    [[[NSGradient alloc] initWithStartingColor:colors[1] endingColor:colors[4]] drawInRect:water angle:90];
    [[colors[2] colorWithAlphaComponent:0.65] setFill];
    for (int k = 0; k < 19; k++) {
        CGFloat length = h * (0.04 + 0.11 * fabs(cos(seed + k * 3.64)));
        // Mixes the color in, which NSRectFill would not.
        NSRectFillUsingOperation(NSMakeRect(sun.x - length / 2 + cos(k * 1.9) * h * 0.06, water.origin.y + h * k / 63, length, h * 0.005), NSCompositingOperationSourceOver);
    }
    draw_shore(f, seed, colors[6]);
    [NSGraphicsContext restoreGraphicsState];
}

static bool paint_study(CGContextRef c, const char *name, uint32_t w, uint32_t h) {
    int index = atoi(name + 6);
    if (index < 0) return false;
    CGFloat width = lake_widths[index % 8];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithCGContext:c flipped:YES];
    CGContextScaleCTM(c, w / width, h / study_height);
    NSRect frame = NSMakeRect(0, 0, width, study_height);
    draw_lake(frame, index);
    [NSGraphicsContext restoreGraphicsState];
    return true;
}

UI_PICTURE_PAINTER(ridge_painter, "ridge-", paint_study);

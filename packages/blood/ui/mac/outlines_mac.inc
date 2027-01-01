// Draws the symbols of ui_outlines.h from their outlines at the size and weight that is asked for, as AppKit draws a
// symbol set.
#include "ui_outlines.h"
#include "../outline_scale.h"
#include "offers_mac.inc"
#include "outline_snug_mac.inc"

static const UiOutline *outline_named(const uint8_t *name, size_t len) {
    size_t tables = 0;
    const UiOutlineTable *all = ui_offers("ui_outlines", sizeof *all, &tables);
    for (size_t t = 0; t < tables; t++) {
        for (size_t i = 0; i < all[t].count; i++) {
            const UiOutline *k = &all[t].outlines[i];
            if (strlen(k->name) == len && memcmp(k->name, name, len) == 0) return k;
        }
    }
    return NULL;
}

/// The one to draw at `points`. From 20 on that is "NAME.large", if there is one.
static const UiOutline *outline_for(const uint8_t *name, size_t len, double points) {
    char large[128];
    if (points < 20.0 || len + sizeof ".large" > sizeof large) return outline_named(name, len);
    memcpy(large, name, len);
    memcpy(large + len, ".large", sizeof ".large");
    const UiOutline *k = outline_named((const uint8_t *)large, len + sizeof ".large" - 1);
    return k ? k : outline_named(name, len);
}

/// Whether its own colors go beyond sRGB. Such an icon needs a bitmap in Display P3 to keep them.
static bool outline_is_p3(const UiOutline *k) { return k->meshes && k->meshes->side > 0; }

/// Whether it is drawn on a grid, at one weight.
static bool outline_on_grid(const UiOutline *k) { return k->layers && (!ui_outline_has_steps(k) || k->along > 0.0f); }

/// How many pixels one unit is, with `px` pixels to a point size.
static double outline_unit(const UiOutline *k, double px) {
    return outline_on_grid(k) ? px * 16.0 / 13.0 / k->view_box[3] : px * OUTLINE_SCALE / 100.0;
}

/// Where the reading of an outline is, one layer after the other. `number` counts the x and y of its points.
typedef struct { const char *command; size_t number; } OutlineCursor;

/// Takes away the rounding of the artwork. An edge that is off a whole pixel by less than a thousandth can make Core
/// Graphics fill one more row.
static double outline_snap(double px) { return round(px * 256.0) / 256.0; }

/// The next layer with the middle of the outline at (0, 0) and y going up, `s` pixels to a unit. `snug` moves its edges.
static CGPathRef outline_path(const UiOutline *k, OutlineCursor *from, double weight, double s, const OutlineSnug *snug) {
    CGMutablePathRef path = CGPathCreateMutable();
    const double middle_x = k->view_box[0] + (k->view_box[2] + k->width_step * weight) / 2.0;
    const double middle_y = k->view_box[1] + k->view_box[3] / 2.0;
    const bool has_steps = ui_outline_has_steps(k);
    size_t at = from->number;
    const char *c = from->command;
    for (; *c && *c != '|'; c++) {
        CGPoint p[3];
        int n = *c == 'C' ? 3 : *c == 'Z' ? 0 : 1;
        for (int i = 0; i < n; i++, at += 2) {
            double x = ui_outline_at(k, at), y = ui_outline_at(k, at + 1);
            if (has_steps) { x += ui_outline_step(k, at) * weight; y += ui_outline_step(k, at + 1) * weight; }
            p[i] = CGPointMake((x - middle_x) * s, (middle_y - y) * s);
            if (snug) p[i] = outline_snugly(snug, p[i]);
            if (has_steps) p[i] = CGPointMake(outline_snap(p[i].x), outline_snap(p[i].y));
        }
        if (*c == 'M') CGPathMoveToPoint(path, NULL, p[0].x, p[0].y);
        else if (*c == 'L') CGPathAddLineToPoint(path, NULL, p[0].x, p[0].y);
        else if (*c == 'C') CGPathAddCurveToPoint(path, NULL, p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y);
        else CGPathCloseSubpath(path);
    }
    *from = (OutlineCursor){ *c ? c + 1 : c, at };
    return path;
}

static void outline_ink(uint32_t ink, double alpha, CGFloat out[4]) {
    for (int i = 0; i < 3; i++) out[i] = (ink >> (16 - 8 * i) & 255u) / 255.0;
    out[3] = alpha;
}

/// Fills the path of the context with the colors of `f`.
static void outline_fade(CGContextRef ctx, const UiOutline *k, const UiOutlineFade *f, double s, bool even_odd, double alpha) {
    CGFloat inks[8][4], at[8];
    for (int i = 0; i < f->count; i++) {
        outline_ink(f->stops[i].ink, alpha * (1.0 - (f->stops[i].ink >> 24) / 255.0), inks[i]);
        at[i] = f->stops[i].at;
    }
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGGradientRef colors = CGGradientCreateWithColorComponents(space, &inks[0][0], at, f->count);
    double x = k->view_box[0] + k->view_box[2] / 2.0, y = k->view_box[1] + k->view_box[3] / 2.0;
    CGContextSaveGState(ctx);
    if (even_odd) CGContextEOClip(ctx); else CGContextClip(ctx);
    const CGPoint from = { (f->from[0] - x) * s, (y - f->from[1]) * s }, to = { (f->to[0] - x) * s, (y - f->to[1]) * s };
    const CGGradientDrawingOptions all = kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation;
    if (ui_outline_is_round(f)) {
        const CGPoint aside = { (f->aside[0] - x) * s, (y - f->aside[1]) * s };
        CGContextConcatCTM(ctx, CGAffineTransformMake(to.x - from.x, to.y - from.y, aside.x - from.x, aside.y - from.y, from.x, from.y));
        CGContextDrawRadialGradient(ctx, colors, CGPointZero, 0.0, CGPointZero, 1.0, all);
    } else CGContextDrawLinearGradient(ctx, colors, from, to, all);
    CGContextRestoreGState(ctx);
    CGGradientRelease(colors);
    CGColorSpaceRelease(space);
}

/// Fills the path of the context with the colors of `mesh`, smoothly from one to the next.
static void outline_mesh(CGContextRef ctx, const UiOutline *k, const UiOutlineMesh *mesh, double s, bool even_odd) {
    const size_t side = mesh->side;
    CFDataRef bytes = CFDataCreate(NULL, (const uint8_t *)mesh->inks, (CFIndex)(side * side * sizeof *mesh->inks));
    CGDataProviderRef from = CGDataProviderCreateWithCFData(bytes);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceDisplayP3);
    CGImageRef image = CGImageCreate(side, side, 8, 32, side * 4, space,
        (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst), from, NULL, true, kCGRenderingIntentDefault);
    double grow = side / (side - 2.0), w = k->view_box[2] * s * grow, h = k->view_box[3] * s * grow;
    CGContextSaveGState(ctx);
    if (even_odd) CGContextEOClip(ctx); else CGContextClip(ctx);
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(-w / 2.0, -h / 2.0, w, h), image);
    CGContextRestoreGState(ctx);
    CGImageRelease(image);
    CGColorSpaceRelease(space);
    CGDataProviderRelease(from);
    CFRelease(bytes);
}

/// Fills the path of the context as layer `at` of `k`, `s` pixels to a unit. Without `colored` it is only a cover.
static void outline_fill(CGContextRef ctx, const UiOutline *k, uint8_t at, bool colored, double s) {
    const uint8_t layer = k->layers ? k->layers[at] : 100u;
    const bool even_odd = k->even_odd || layer & UI_OUTLINE_EVEN_ODD;
    const UiOutlineFade *fade = colored ? k->fades : NULL;
    while (fade && fade->count && fade->layer != at) fade++;
    const UiOutlineMesh *mesh = colored ? k->meshes : NULL;
    while (mesh && mesh->side && mesh->layer != at) mesh++;
    if (fade && fade->count) {
        outline_fade(ctx, k, fade, s, even_odd, (layer & 0x7f) / 100.0);
    } else if (mesh && mesh->side) {
        outline_mesh(ctx, k, mesh, s, even_odd);
    } else {
        CGFloat c[4] = { 0.0, 0.0, 0.0, (layer & 0x7f) / 100.0 };
        if (colored && k->inks) outline_ink(k->inks[at], c[3], c);
        CGColorRef fill = CGColorCreateSRGB(c[0], c[1], c[2], c[3]);
        CGContextSetFillColorWithColor(ctx, fill);
        CGColorRelease(fill);
        if (even_odd) CGContextEOFillPath(ctx); else CGContextFillPath(ctx);
    }
}

static void draw_layers(CGContextRef ctx, const UiOutline *k, bool colored, double px, double real_w, double real_h) {
    double s = outline_unit(k, px);
    s *= fmin(1.0, fmin(real_w / (k->view_box[2] * s), real_h / (k->view_box[3] * s)));
    // The box starts on a whole pixel, so what is sharp in the grid stays sharp.
    double left = round((real_w - k->view_box[2] * s) / 2.0), low = round((real_h - k->view_box[3] * s) / 2.0);
    CGContextTranslateCTM(ctx, left + k->view_box[2] * s / 2.0, low + k->view_box[3] * s / 2.0);
    OutlineCursor from = { k->commands, 0 };
    for (uint8_t at = 0; *from.command; at++) {
        CGPathRef path = outline_path(k, &from, k->along, s, NULL);
        CGContextAddPath(ctx, path);
        outline_fill(ctx, k, at, colored, s);
        CGPathRelease(path);
    }
}

/// Fills a `w` by `h` bitmap that stands for `real_w` by `real_h` pixels, with `px` pixels to a point size.
/// `heavy` is its weight, as `outline_weight` gives it. `colored` asks for the icon's own colors, if it has any.
static void draw_outline(CGContextRef ctx, const UiOutline *k, double heavy, bool colored, double px, double w, double h, double real_w, double real_h) {
    if (outline_on_grid(k)) {
        CGContextScaleCTM(ctx, w / real_w, h / real_h);
        draw_layers(ctx, k, colored, px, real_w, real_h);
        return;
    }
    OutlineCursor from = { k->commands, 0 };
    const double s = outline_unit(k, px);
    CGRect ink = CGRectNull;
    while (*from.command) {
        CGPathRef path = outline_path(k, &from, heavy, s, NULL);
        ink = CGRectUnion(ink, CGPathGetBoundingBox(path));
        CGPathRelease(path);
    }
    // A box that is too small shrinks the symbol instead of cutting it off.
    double fit = fmin(1.0, fmin(real_w / fmax(ink.size.width, 0.01), real_h / fmax(ink.size.height, 0.01)));
    CGContextScaleCTM(ctx, w / real_w, h / real_h);
    // Its frame is in the exact middle, not its ink: the layers of some icons are drawn as symbols of their own.
    double x = real_w / 2.0, y = real_h / 2.0;
    // An edge that is all but on a pixel goes there: Core Graphics would touch one more row for the smallest error.
    const double left = x + ink.origin.x * fit, low = y + ink.origin.y * fit;
    if (fabs(left - round(left)) < 0.05) x += round(left) - left;
    if (fabs(low - round(low)) < 0.05) y += round(low) - low;
    CGContextTranslateCTM(ctx, x, y);
    CGContextScaleCTM(ctx, fit, fit);
    from = (OutlineCursor){ k->commands, 0 };
    // Its fades grow with it, as its width does.
    const double grown = s * (1.0 + k->width_step * heavy / k->view_box[2]);
    OutlineSnug snug = outline_snug(k, fit == 1.0 && w == real_w && h == real_h, heavy, s, px, x, y);
    for (uint8_t at = 0; *from.command; at++) {
        CGPathRef path = outline_path(k, &from, heavy, s, &snug);
        CGContextAddPath(ctx, path);
        outline_fill(ctx, k, at, colored, grown);
        CGPathRelease(path);
    }
    outline_snug_free(&snug);
}

#if !TARGET_OS_IOS
/// The symbol called `name` for AppKit's menus: a template image, one all in `ink`, or with `painted` one in its own
/// colors. Nil for any other name.
NSImage *ui_outline_image(NSString *name, CGFloat points, NSColor *ink, bool painted) {
    const char *utf8 = name.UTF8String;
    const UiOutline *k = utf8 ? outline_for((const uint8_t *)utf8, strlen(utf8), points) : NULL;
    if (!k) return nil;
    double s = outline_unit(k, points);
    double wide = ceil((k->view_box[2] + k->width_step * outline_weight(0u)) * s), high = ceil(k->view_box[3] * s);
    NSImage *image = [NSImage imageWithSize:NSMakeSize(wide, high) flipped:NO drawingHandler:^BOOL(NSRect r) {
        CGContextRef ctx = NSGraphicsContext.currentContext.CGContext;
        CGContextSaveGState(ctx);
        CGContextBeginTransparencyLayer(ctx, NULL);
        CGContextSaveGState(ctx);
        // The size is in points here, and AppKit has any number of pixels for one.
        UiOutline smooth = *k;
        smooth.snaps_to_pixels = false;
        draw_outline(ctx, &smooth, outline_weight(0u), painted, points, r.size.width, r.size.height, r.size.width, r.size.height);
        CGContextRestoreGState(ctx);
        if (ink) {
            CGContextSetBlendMode(ctx, kCGBlendModeSourceIn);
            CGContextSetFillColorWithColor(ctx, ink.CGColor);
            CGContextFillRect(ctx, r);
        }
        CGContextEndTransparencyLayer(ctx);
        CGContextRestoreGState(ctx);
        return YES;
    }];
    image.template = !ink && !painted;
    return image;
}
#endif

// Which presses a panel that is made of parts takes: those on its parts, and the window below gets the others.
// Included in shell_mac.m.
#import <QuartzCore/CAShapeLayer.h>

// macOS gives a press on a clear pixel to the window below, but takes every pixel of a Metal layer for a drawn one. So
// the layer gets a mask, and only what is inside of its shape counts. The shadow of the mask covers all of the layer:
// macOS doesn't count shadows, and lets through it what is drawn around the parts, like theirs.
// Once ignoresMouseEvents was set, even to NO, a window takes the presses on clear pixels too.
static void shape_panel(const MacShell *s) {
    CALayer *layer = s->metal_view.layer;
    if (!s->in_parts || !layer) return;
    CGFloat ui = s->ui_scale > 0.0f ? (CGFloat)s->ui_scale : 1.0;
    CGMutablePathRef shape = CGPathCreateMutable();
    for (uint32_t i = 0u; i < s->part_n; i++) {
        const float *part = s->parts + i * PART_NUMBERS;
        CGRect at = CGRectMake(part[0] * ui, part[1] * ui, part[2] * ui, part[3] * ui);
        CGFloat radius = MIN(part[4] * ui, MIN(at.size.width, at.size.height) / 2.0);
        CGPathAddRoundedRect(shape, NULL, at, radius, radius);
    }
    CGPathRef all = CGPathCreateWithRect(layer.bounds, NULL);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    CAShapeLayer *mask = [CAShapeLayer layer];
    mask.frame = layer.bounds;
    mask.path = shape;
    mask.shadowPath = all;
    mask.shadowOpacity = 1.0f;
    mask.shadowRadius = 0.0;
    mask.shadowOffset = CGSizeZero;
    layer.mask = s->part_n > 0u ? mask : nil;
    [CATransaction commit];
    CGPathRelease(all);
    CGPathRelease(shape);
}

uint64_t blood_ui_set_panel_parts(uint64_t host, const float *parts, uint64_t n) {
    BORROW_SHELL(s, host);
    if (!s || !s->in_parts || n % PART_NUMBERS != 0uLL || n > sizeof s->parts / sizeof *s->parts || (n > 0uLL && !parts)) return 0uLL;
    for (uint64_t i = 0uLL; i < n; i++) {
        bool is_side = i % PART_NUMBERS >= 2uLL;
        if (!isfinite(parts[i]) || fabsf(parts[i]) > 16384.0f || (is_side && parts[i] < 0.0f)) return 0uLL;
    }
    if (n > 0uLL) memcpy(s->parts, parts, (size_t)n * sizeof *parts);
    s->part_n = (uint32_t)(n / PART_NUMBERS);
    @autoreleasepool { shape_panel(s); }
    return 1uLL;
}

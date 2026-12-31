// SF Symbols in the exact middle of their box. Included by metal_mac.m.
//
// AppKit puts the left and the bottom edge of a symbol on whole pixels, wherever it is asked to draw it. That leaves it
// up to a pixel from the middle, each symbol and size in its own way. So it is drawn several times as large, where such
// a pixel is small, and made smaller around the middle of its ink.

/// The ink of a premultiplied BGRA bitmap in pixels, with parts of a pixel where an edge has only some of its color.
typedef struct { double left, right, top, bottom; } SymbolInk;

static bool symbol_ink(const uint8_t *pixels, uint32_t w, uint32_t h, SymbolInk *ink) {
    int left = -1, right = -1, top = -1, bottom = -1;
    uint8_t left_a = 0u, right_a = 0u, top_a = 0u, bottom_a = 0u;
    for (uint32_t y = 0u; y < h; y++) {
        const uint8_t *row = pixels + (size_t)y * w * 4u;
        for (uint32_t x = 0u; x < w; x++) {
            const uint8_t a = row[x * 4u + 3u];
            if (a < 3u) continue;
            if (left < 0 || (int)x < left) { left = (int)x; left_a = 0u; }
            if ((int)x == left && a > left_a) left_a = a;
            if ((int)x > right) { right = (int)x; right_a = 0u; }
            if ((int)x == right && a > right_a) right_a = a;
            if (top < 0) top = (int)y;
            if ((int)y == top && a > top_a) top_a = a;
            if ((int)y > bottom) { bottom = (int)y; bottom_a = 0u; }
            if (a > bottom_a) bottom_a = a;
        }
    }
    if (left < 0) return false;
    *ink = (SymbolInk){ left + 1 - left_a / 255.0, right + right_a / 255.0, top + 1 - top_a / 255.0, bottom + bottom_a / 255.0 };
    return true;
}

/// Makes a line of `many` pixels `scale` times smaller, with `middle` in the middle of the `n` it becomes. Each takes
/// the average of what it covers.
static void symbol_shrink_line(const float *from, uint32_t many, size_t from_step, float *to, uint32_t n, size_t to_step,
                               double middle, double scale) {
    for (uint32_t i = 0u; i < n; i++) {
        const double low = fmax(middle + ((double)i - n / 2.0) * scale, 0.0), high = fmin(middle + (i + 1.0 - n / 2.0) * scale, many);
        float sum[4] = { 0 };
        for (uint32_t k = (uint32_t)low; k < many && k < high; k++) {
            const float part = (float)((fmin(high, k + 1.0) - fmax(low, k)) / scale);
            for (size_t c = 0u; c < 4u; c++) sum[c] += from[k * from_step + c] * part;
        }
        memcpy(to + i * to_step, sum, sizeof sum);
    }
}

/// Fills `pixels`, `w` by `h`, with what `draw` paints, in the middle. `pixels` has it as AppKit draws it there, which
/// also fits its size to the pixels, and it keeps that size. False if it can't: then `pixels` is as it was.
static bool center_symbol(uint8_t *pixels, uint32_t w, uint32_t h, CGColorSpaceRef space, void (^draw)(CGContextRef)) {
    SymbolInk near_ink, ink;
    if (!symbol_ink(pixels, w, h, &near_ink)) return false;
    const uint32_t more = w <= 64u && h <= 64u ? 8u : w <= 128u && h <= 128u ? 4u : 2u;
    const uint32_t big_w = w * more, big_h = h * more;
    uint8_t *big = calloc((size_t)big_w * big_h, 4u);
    float *wide = malloc((size_t)big_w * 4u * sizeof(float)), *half = malloc((size_t)w * big_h * 4u * sizeof(float));
    float *line = malloc((size_t)h * 4u * sizeof(float));
    CGContextRef ctx = big && wide && half && line ? CGBitmapContextCreate(big, big_w, big_h, 8, (size_t)big_w * 4u, space,
        (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst)) : NULL;
    bool done = false;
    if (ctx) {
        CGContextScaleCTM(ctx, more, more);
        draw(ctx);
        CGContextRelease(ctx);
        done = symbol_ink(big, big_w, big_h, &ink);
    }
    if (done) {
        const double near_side = fmax(near_ink.right - near_ink.left, near_ink.bottom - near_ink.top);
        const double scale = fmax(ink.right - ink.left, ink.bottom - ink.top) / fmax(near_side, 1.0);
        for (uint32_t y = 0u; y < big_h; y++) {
            for (size_t i = 0u; i < (size_t)big_w * 4u; i++) wide[i] = big[(size_t)y * big_w * 4u + i];
            symbol_shrink_line(wide, big_w, 4u, half + (size_t)y * w * 4u, w, 4u, (ink.left + ink.right) / 2.0, scale);
        }
        for (uint32_t x = 0u; x < w; x++) {
            symbol_shrink_line(half + (size_t)x * 4u, big_h, (size_t)w * 4u, line, h, 4u, (ink.top + ink.bottom) / 2.0, scale);
            for (uint32_t y = 0u; y < h; y++) {
                for (size_t c = 0u; c < 4u; c++) pixels[((size_t)y * w + x) * 4u + c] = (uint8_t)fmin(255.0, line[y * 4u + c] + 0.5);
            }
        }
    }
    free(big); free(wide); free(half); free(line);
    return done;
}

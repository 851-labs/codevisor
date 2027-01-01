// Metrics shared by DirectWrite and FreeType.
#pragma once
#include "linux/faces.h"
#include <math.h>

static inline void own_line(float pt, float *up, float *down) {
    *up = roundf(0.9668f * pt);
    *down = roundf(0.2109f * pt);
}

// Core Graphics draws every letter a little fatter than its outline, in four steps by how bright its color is, and the
// layout and the colors are made for that. `from` is the luminance where a step starts, as in mac/metal_mac.m.
enum { INK_STEPS = 4 };
static const struct { float from, more_px; } inks[INK_STEPS] = { { 0.0f, 0.10f }, { 0.1274f, 0.15f }, { 0.3763f, 0.22f }, { 0.6308f, 0.29f } };
static inline uint32_t ink_step(float red, float green, float blue) {
    const float y = 0.2126f * red + 0.7152f * green + 0.0722f * blue;
    uint32_t step = 0u;
    while (step + 1u < INK_STEPS && y >= inks[step + 1u].from - 0.0005f) step++;
    return step;
}

// How far apart the letters of our own fonts are, in thousandths of their size. The layout is made for San Francisco, which
// is wide when small and tight when large, and Inter and JetBrains Mono shall take the same room.
static inline float own_tracking(UiOwnFace face, int weight, float pt) {
    static const struct { float pt, by; } sans[] = {
        { 9, 17 }, { 10, 12 }, { 11, 6 }, { 12, 0 }, { 13, -6 }, { 14, -11 }, { 15, -16 }, { 16, -20 }, { 17, -26 }, { 18, -25 }, { 20, -23 }, { 24, 3 }, { 28, 14 },
    };
    enum { SIZES = sizeof sans / sizeof *sans };
    if (face == UI_OWN_MONO) return 18.0f;
    const float own = weight >= 600 ? 5.0f : -1.0f;
    if (pt <= sans[0].pt) return own + sans[0].by;
    for (int i = 1; i < SIZES; i++) {
        if (pt <= sans[i].pt) return own + sans[i - 1].by + (sans[i].by - sans[i - 1].by) * (pt - sans[i - 1].pt) / (sans[i].pt - sans[i - 1].pt);
    }
    return own + sans[SIZES - 1].by;
}

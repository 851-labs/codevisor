// How large and how heavy a symbol of mac/ui_outlines.h is, as AppKit has it for SF Symbols. Measured on macOS 27. Portable C.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// Symbols come at the medium scale: larger, and a little lighter to make up for it. In the order of the weights in
// `ui.IconSpec`: Regular, Medium, Semibold, Bold, Heavy, Black, Light, Thin, Ultralight.
#define OUTLINE_SCALE 1.276
static inline double outline_weight(uint8_t weight) {
    static const double weights[9] = { -0.1816, 0.0164, 0.1684, 0.3692, 0.6614, 0.9206, -0.478, -0.8682, -1.0679 };
    return weights[weight < 9u ? weight : 0u];
}

/// How much larger than at the medium scale a symbol is, and how much heavier. Strokes grow less than symbols do.
typedef struct { double size, weight; } OutlineScale;
static inline OutlineScale outline_scale(bool large, bool is_small) {
    if (large) return (OutlineScale){ 1.29, -0.135 };
    return is_small ? (OutlineScale){ 0.79, 0.105 } : (OutlineScale){ 1.0, 0.0 };
}

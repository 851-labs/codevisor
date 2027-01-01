// Symbols that a package brings along as outlines, for names macOS doesn't know. They go wherever an SF Symbol's
// name goes: icons, buttons and menus. They follow the size and weight that is asked for, and take one color.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "offers_mac.h"

// 100 units are one point size at the small scale. x starts at the left margin and y 0 is the baseline, with y going
// down. A number at some weight is `at + step * weight`, where 0 is Regular and 1 is Black.
typedef struct UiOutline UiOutline;
typedef struct UiOutlineFade UiOutlineFade;
typedef struct UiOutlineMesh UiOutlineMesh;
struct UiOutline {
    const char *name;
    // x, y, width and height at Regular. The middle of the box goes to the middle of the icon.
    float view_box[4];
    float width_step;
    // Overlaps cut holes. Otherwise the direction of a path decides.
    bool even_odd;
    // M and L take one point, C takes three and Z none. A bar starts the next layer.
    const char *commands;
    // The x and y of every point. Without steps, the symbol is the same at every weight.
    const float *at, *step;
    // For an icon drawn on a grid, in one or more layers: how much each covers in percent, with
    // UI_OUTLINE_EVEN_ODD added where overlaps cut holes. Its units are those of the grid, it has no weights, and all
    // of its box is the image: as tall as 16/13 of the point size, on whole pixels. So a grid of 16 is sharp at the
    // 13 points of controls, and layers of separate symbols with the same box lie exactly over one another.
    // With steps there is no grid: it has weights as any other symbol. Its colors are those of Regular.
    const uint8_t *layers;
    // The color of each layer as 0xRRGGBB, for `ui.IconTint.Native`. With any other tint they are left out.
    const uint32_t *inks;
    // The layers that fade from color to color instead, up to one without stops.
    const UiOutlineFade *fades;
    // The layers that blend colors in every direction, up to one without a side.
    const UiOutlineMesh *meshes;
    // For one on a grid that is between two drawings: each point is at `at + step * along`. It has no weights then.
    float along;
    // At 17 pixels to a point size and less, its strokes go onto whole pixels. For one with steps that is drawn with straight strokes.
    bool snaps_to_pixels;
    // `at` and `step` in tenths of a unit, for a large set of symbols: they take half the room.
    const int16_t *at_tenths, *step_tenths;
};
static inline bool ui_outline_has_steps(const UiOutline *k) { return k->step || k->step_tenths; }
static inline double ui_outline_at(const UiOutline *k, size_t i) { return k->at ? k->at[i] : k->at_tenths[i] / 10.0; }
static inline double ui_outline_step(const UiOutline *k, size_t i) { return k->step ? k->step[i] : k->step_tenths[i] / 10.0; }
// From one point of the grid to the other. Beyond them the first and the last color go on. The top byte of an ink is
// how much of it is missing: 0 for all of it, and 255 for none.
struct UiOutlineFade {
    uint8_t layer, count;
    float from[2], to[2];
    struct { float at; uint32_t ink; } stops[8];
    // For one that goes around `from` in rings: the end of its second axis, as `to` is that of the first.
    float aside[2];
};
static inline bool ui_outline_is_round(const UiOutlineFade *f) { return f->aside[0] != 0.0f || f->aside[1] != 0.0f; }
// `side` times `side` colors in rows from the top left, spread evenly over the box and one step beyond it on all
// sides. They are Display P3, unlike all other colors here.
struct UiOutlineMesh {
    uint8_t layer, side;
    const uint32_t *inks;
};
enum { UI_OUTLINE_EVEN_ODD = 0x80 };

typedef struct UiOutlineTable { const UiOutline *outlines; size_t count; } UiOutlineTable;
// Adds the array `table` of symbols for all windows of the program.
#ifdef _WIN32
// COFF sorts the contributions between the two marks in windows/own_icons.inc.
#pragma section("uiol$m", read)
#define UI_OUTLINES(table) __declspec(allocate("uiol$m")) __attribute__((used)) const UiOutlineTable table##_offer = { table, sizeof table / sizeof table[0] }
#else
#define UI_OUTLINES(table) UI_OFFER("ui_outlines") UiOutlineTable table##_offer = { table, sizeof table / sizeof table[0] }
#endif

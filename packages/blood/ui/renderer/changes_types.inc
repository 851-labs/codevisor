// What changes.inc keeps from one frame to the next. Included by renderer.c.

#define TILE  64u // pixels
// How many places of the window one frame draws apart from each other.
#define AREAS 4u

// x0, y0, x1, y1 in points.
typedef struct { float x0, y0, x1, y1; } Box;
typedef struct { uint32_t x, y, w, h; } Pixels;
// From x0 to before x1. None have x1 at 0.
typedef struct { uint16_t x0, y0, x1, y1; } TileBox;
typedef struct { uint32_t n; Pixels at[AREAS]; } Area;

// A number for each tile: what was drawn there, all of it and in its order. 0 is for nothing that anybody knows.
typedef uint64_t Sums;
typedef struct {
    uint32_t across, down, n;
    uint32_t w, h;    // pixels of the window they are for
    float    scale;
    Sums    *now;     // What this frame has drawn so far.
    Sums    *shown;   // What the target has.
    Sums    *below;   // What this frame has drawn when the page ends and the menus begin.
    Sums    *page;    // What the texture of the page has.
    uint8_t *redraw, *fresh;
} Tiles;

// What a clip does to a sum, and where it lets something through, in pixels.
typedef struct { Sums sum; Box px; } ClipNote;

// Fits a symbol to the pixels it is drawn on, with outline_fit.h, where they are few enough to see.
#include "../outline_fit.h"

// From here up, an edge between two pixels is no longer worth moving a stroke for.
#define OUTLINE_SNUG_UP_TO 17.0

/// Where the edges of a symbol go. `x` and `y` are the middle of the symbol in the bitmap, from the bottom left.
typedef struct { OutlineMoves across, down; double x, y; } OutlineSnug;

/// The widest stroke of a symbol of `px` pixels to a point size: half more than one of its letters has.
static double outline_widest_stroke(double weight, double px) { return 1.5 * px * (0.1038 + 0.1054 * weight); }

/// Puts the edges of `k` on whole pixels. Without `wanted`, or if it is too large for that, they stay.
static OutlineSnug outline_snug(const UiOutline *k, bool wanted, double weight, double s, double px, double x, double y) {
    OutlineSnug snug = { .x = x, .y = y };
    if (!wanted || !k->snaps_to_pixels || !ui_outline_has_steps(k) || px > OUTLINE_SNUG_UP_TO) return snug;
    size_t count = 0;
    for (const char *c = k->commands; *c; c++) count += *c == 'C' ? 3 : *c == 'M' || *c == 'L' ? 1 : 0;
    OutlinePoint *points = calloc(count, sizeof *points);
    const double middle_x = k->view_box[0] + (k->view_box[2] + k->width_step * weight) / 2.0;
    const double middle_y = k->view_box[1] + k->view_box[3] / 2.0;
    for (size_t i = 0; i < count; i++) {
        points[i].x = x + (ui_outline_at(k, i * 2) + ui_outline_step(k, i * 2) * weight - middle_x) * s;
        points[i].y = (ui_outline_at(k, i * 2 + 1) + ui_outline_step(k, i * 2 + 1) * weight - middle_y) * s - y;
    }
    const double widest = outline_widest_stroke(weight, px);
    snug.across = outline_moves(k->commands, points, count, OUTLINE_X, widest);
    snug.down = outline_moves(k->commands, points, count, OUTLINE_Y, widest);
    free(points);
    return snug;
}

/// Where `p` goes, seen from the middle of the symbol.
static CGPoint outline_snugly(const OutlineSnug *snug, CGPoint p) {
    return CGPointMake(outline_moved(snug->across, snug->x + p.x) - snug->x, -outline_moved(snug->down, -snug->y - p.y) - snug->y);
}

static void outline_snug_free(OutlineSnug *snug) {
    free(snug->across.at);
    free(snug->down.at);
}

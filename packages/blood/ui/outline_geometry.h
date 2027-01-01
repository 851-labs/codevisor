#pragma once
// Both rasterizers supply Shape, shape_end and shape_point. Coordinates start at the bottom left.
// Where the reading of an outline is, one layer after the other. `number` counts the x and y of its points.
typedef struct { const char *command; size_t number; } Cursor;

// How the units of an outline lie on the bitmap: `s` pixels to one, and its middle at x and y from the bottom left.
typedef struct { double s, x, y, fit; const OutlineMoves *across, *down; } Place;

static double outline_snap(double px) { return round(px * 256.0) / 256.0; }

// Reads the next layer into `shape`, or only its `box` of least and most x and y around (0, 0).
static void read_layer(const UiOutline *k, Cursor *from, double weight, Place at, Shape *shape, double box[4]) {
    const double middle_x = k->view_box[0] + (k->view_box[2] + k->width_step * weight) / 2.0;
    const double middle_y = k->view_box[1] + k->view_box[3] / 2.0;
    const bool has_steps = ui_outline_has_steps(k);
    size_t number = from->number;
    const char *c = from->command;
    double px[2] = { 0, 0 };
    for (; *c && *c != '|'; c++) {
        double p[3][2] = { 0 };
        int n = *c == 'C' ? 3 : *c == 'Z' ? 0 : 1;
        for (int i = 0; i < n; i++, number += 2) {
            double x = ui_outline_at(k, number), y = ui_outline_at(k, number + 1);
            if (has_steps) { x += ui_outline_step(k, number) * weight; y += ui_outline_step(k, number + 1) * weight; }
            p[i][0] = (x - middle_x) * at.s;
            p[i][1] = (middle_y - y) * at.s;
            if (at.across) {
                p[i][0] = outline_moved(*at.across, at.x + p[i][0]) - at.x;
                p[i][1] = -outline_moved(*at.down, -at.y - p[i][1]) - at.y;
            }
            if (has_steps) { p[i][0] = outline_snap(p[i][0]); p[i][1] = outline_snap(p[i][1]); }
        }
        if (box) {
            for (int i = 0; i < (n == 3 ? 16 : n); i++) {
                double q[2] = { p[0][0], p[0][1] };
                if (n == 3) {
                    double t = (i + 1) / 16.0, m = 1.0 - t;
                    for (int e = 0; e < 2; e++) q[e] = m * m * m * px[e] + 3 * m * m * t * p[0][e] + 3 * m * t * t * p[1][e] + t * t * t * p[2][e];
                }
                box[0] = fmin(box[0], q[0]); box[1] = fmin(box[1], q[1]);
                box[2] = fmax(box[2], q[0]); box[3] = fmax(box[3], q[1]);
            }
        }
        if (n) { px[0] = p[n - 1][0]; px[1] = p[n - 1][1]; }
        if (!shape) continue;
        if (*c == 'M' || *c == 'Z') shape_end(shape);
        for (int i = 0; i < n; i++) {
            shape_point(shape, at.x + p[i][0] * at.fit, at.y + p[i][1] * at.fit, n == 3 && i < 2);
        }
    }
    if (shape) shape_end(shape);
    *from = (Cursor){ *c ? c + 1 : c, number };
}

#define OUTLINE_SNUG_UP_TO 17.0

// Where the edges of the symbol go so that they lie on whole pixels, as outline_snug_mac.inc has it. False if they stay.
static bool snug_moves(const UiOutline *k, double weight, Place at, double px, OutlineMoves *across, OutlineMoves *down) {
    if (!k->snaps_to_pixels || !ui_outline_has_steps(k) || at.fit != 1.0 || px > OUTLINE_SNUG_UP_TO) return false;
    size_t count = 0;
    for (const char *c = k->commands; *c; c++) count += *c == 'C' ? 3 : *c == 'M' || *c == 'L' ? 1 : 0;
    OutlinePoint *points = calloc(count, sizeof *points);
    if (!points) return false;
    const double middle_x = k->view_box[0] + (k->view_box[2] + k->width_step * weight) / 2.0, middle_y = k->view_box[1] + k->view_box[3] / 2.0;
    for (size_t i = 0; i < count; i++) {
        points[i].x = at.x + (ui_outline_at(k, i * 2) + ui_outline_step(k, i * 2) * weight - middle_x) * at.s;
        points[i].y = (ui_outline_at(k, i * 2 + 1) + ui_outline_step(k, i * 2 + 1) * weight - middle_y) * at.s - at.y;
    }
    // Half more than a letter of the same size and weight has.
    const double widest = 1.5 * px * (0.1038 + 0.1054 * weight);
    *across = outline_moves(k->commands, points, count, OUTLINE_X, widest);
    *down = outline_moves(k->commands, points, count, OUTLINE_Y, widest);
    free(points);
    return true;
}

static Place outline_place(const UiOutline *k, double heavy, double px, uint32_t w, uint32_t h,
                           OutlineMoves *across, OutlineMoves *down, double *growth) {
    const bool on_grid = k->layers && (!ui_outline_has_steps(k) || k->along > 0.0f);
    if (on_grid) heavy = k->along;
    double s = on_grid ? px * 16.0 / 13.0 / k->view_box[3] : px * OUTLINE_SCALE / 100.0;
    Place place = { .s = s, .fit = 1.0 };
    double grown;
    if (on_grid) {
        s *= fmin(1.0, fmin(w / (k->view_box[2] * s), h / (k->view_box[3] * s)));
        place.s = grown = s;
        place.x = round((w - k->view_box[2] * s) / 2.0) + k->view_box[2] * s / 2.0;
        place.y = round((h - k->view_box[3] * s) / 2.0) + k->view_box[3] * s / 2.0;
    } else {
        double box[4] = { 1e9, 1e9, -1e9, -1e9 };
        Cursor from = { k->commands, 0 };
        while (*from.command) read_layer(k, &from, heavy, place, NULL, box);
        double fit = fmin(1.0, fmin(w / fmax(box[2] - box[0], 0.01), h / fmax(box[3] - box[1], 0.01)));
        place.fit = fit;
        // Its frame is in the exact middle and not its ink. An edge that is all but on a pixel goes there.
        const double left = w / 2.0 + box[0] * fit, low = h / 2.0 + box[1] * fit;
        place.x = w / 2.0 + (fabs(left - round(left)) < 0.05 ? round(left) - left : 0.0);
        place.y = h / 2.0 + (fabs(low - round(low)) < 0.05 ? round(low) - low : 0.0);
        if (snug_moves(k, heavy, place, px, across, down)) { place.across = across; place.down = down; }
        grown = s * (1.0 + k->width_step * heavy / k->view_box[2]);
    }
    *growth = grown;
    return place;
}

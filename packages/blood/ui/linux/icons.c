// Icons: the outlines of ../mac/ui_outlines.h as ../mac/outlines_mac.inc draws them, the symbols that stand for SF
// Symbols, and emoji. FreeType fills the shapes. An icon in one color shares the atlas of the text, and one with colors
// of its own that of the emoji.
#define _GNU_SOURCE
#include "text.h"
#include "symbols.h"
#include "../ui_clips.h"
#include "../ui_icons.h"
#include "../mac/ui_outlines.h"
#include "../outline_fit.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_OUTLINE_H
#include FT_STROKER_H

#define ICON_BITS   12u
#define ICON_CAP    (1u << ICON_BITS)
#define ICON_MAX_PX 512u
// See outlines_mac.inc.
#define OUTLINE_SCALE 1.276
static const double outline_weights[9] = { -0.1816, 0.0164, 0.1684, 0.3692, 0.6614, 0.9206, -0.478, -0.8682, -1.0679 };
// How wide the strokes of a stand-in are, in point sizes, in the same order.
#define STAND_IN_SIZE 0.87 // Lucide fills its box, and SF Symbols leave room around.
static const double stroke_widths[9] = { 0.1, 0.115, 0.13, 0.15, 0.17, 0.19, 0.08, 0.06, 0.045 };

typedef struct { uint64_t key; uint16_t x, y, w, h; bool used, colored; } IconEntry;

struct UiIcons {
    UiText      *text;
    FT_Library   ft;
    FT_Stroker   stroker;
    uint32_t     cover_turn, color_turn;
    IconEntry    entries[ICON_CAP];
    // The icon that is being drawn, as RGBA. Then the cover of one of its layers, and the points of a shape.
    uint8_t     *canvas;
    size_t       canvas_cap;
    uint8_t     *cover;
    size_t       cover_cap;
    FT_Vector   *points;
    unsigned char *tags;
    short       *ends;
    int          point_cap, end_cap;
};

UiIcons *ui_icons_create(UiText *t) {
    UiIcons *c = t ? calloc(1, sizeof *c) : NULL;
    if (!c) return NULL;
    c->text = t;
    if (FT_Init_FreeType(&c->ft) != 0 || FT_Stroker_New(c->ft, &c->stroker) != 0) {
        ui_icons_destroy(c);
        return NULL;
    }
    return c;
}

void ui_icons_destroy(UiIcons *c) {
    if (!c) return;
    if (c->stroker) FT_Stroker_Done(c->stroker);
    if (c->ft) FT_Done_FreeType(c->ft);
    free(c->canvas);
    free(c->cover);
    free(c->points);
    free(c->tags);
    free(c->ends);
    free(c);
}

static const UiSymbol *symbol_named(const uint8_t *name, size_t len) {
    size_t low = 0, high = ui_symbol_count;
    while (low < high) {
        size_t mid = (low + high) / 2;
        const char *n = ui_symbols[mid].name;
        int order = strncmp(n, (const char *)name, len);
        if (order == 0 && n[len]) order = 1;
        if (order == 0) return &ui_symbols[mid];
        if (order < 0) low = mid + 1; else high = mid;
    }
    return NULL;
}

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

// From 20 points on it is "NAME.large", if there is one.
static const UiOutline *outline_for(const uint8_t *name, size_t len, double points) {
    char large[128];
    if (points < 20.0 || len + sizeof ".large" > sizeof large) return outline_named(name, len);
    memcpy(large, name, len);
    memcpy(large + len, ".large", sizeof ".large");
    const UiOutline *k = outline_named((const uint8_t *)large, len + sizeof ".large" - 1u);
    return k ? k : outline_named(name, len);
}

// One shape while it is read, with y going up from the bottom of the bitmap.
typedef struct { UiIcons *c; int points, contours; bool failed; } Shape;

static void shape_point(Shape *s, double x, double y, unsigned char tag) {
    UiIcons *c = s->c;
    if (s->points >= c->point_cap) {
        int cap = c->point_cap ? c->point_cap * 2 : 256;
        FT_Vector *points = realloc(c->points, (size_t)cap * sizeof *points);
        if (points) c->points = points;
        unsigned char *tags = realloc(c->tags, (size_t)cap);
        if (tags) c->tags = tags;
        if (!points || !tags || cap > 32000) { s->failed = true; return; }
        c->point_cap = cap;
    }
    c->points[s->points] = (FT_Vector){ (FT_Pos)lround(x * 64.0), (FT_Pos)lround(y * 64.0) };
    c->tags[s->points++] = tag;
}

static void shape_end(Shape *s) {
    UiIcons *c = s->c;
    int from = s->contours ? c->ends[s->contours - 1] + 1 : 0;
    if (s->points <= from) return;
    if (s->contours >= c->end_cap) {
        int cap = c->end_cap ? c->end_cap * 2 : 64;
        short *ends = realloc(c->ends, (size_t)cap * sizeof *ends);
        if (!ends || cap > 32000) { s->failed = true; return; }
        c->ends = ends;
        c->end_cap = cap;
    }
    c->ends[s->contours++] = (short)(s->points - 1);
}

// Room for the cover of a layer, all clear.
static bool clear_cover(UiIcons *c, uint32_t w, uint32_t h) {
    size_t need = (size_t)w * h;
    if (need > c->cover_cap) {
        uint8_t *grown = realloc(c->cover, need);
        if (!grown) return false;
        c->cover = grown;
        c->cover_cap = need;
    }
    memset(c->cover, 0, need);
    return true;
}

static void cover_outline(UiIcons *c, FT_Outline *o, uint32_t w, uint32_t h) {
    FT_Bitmap bitmap = {
        .rows = h, .width = w, .pitch = (int)w, .buffer = c->cover, .num_grays = 256, .pixel_mode = FT_PIXEL_MODE_GRAY,
    };
    FT_Outline_Get_Bitmap(c->ft, o, &bitmap);
}

static void cover_shape(UiIcons *c, const Shape *s, bool even_odd, uint32_t w, uint32_t h) {
    if (s->failed || s->contours == 0) return;
    FT_Outline o = {
        .n_contours = (short)s->contours, .n_points = (short)s->points, .points = c->points, .tags = (void *)c->tags, .contours = c->ends,
        .flags = even_odd ? FT_OUTLINE_EVEN_ODD_FILL : 0,
    };
    cover_outline(c, &o, w, h);
}

typedef struct { float r, g, b; } Ink;

static Ink ink_of(uint32_t rgb) { return (Ink){ (float)(rgb >> 16 & 255u) / 255.0f, (float)(rgb >> 8 & 255u) / 255.0f, (float)(rgb & 255u) / 255.0f }; }

static float to_linear(float v) { return v <= 0.04045f ? v / 12.92f : powf((v + 0.055f) / 1.055f, 2.4f); }
static float to_encoded(float v) {
    v = fminf(fmaxf(v, 0.0f), 1.0f);
    return v <= 0.0031308f ? v * 12.92f : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
}

// A color of Display P3 as the nearest one of sRGB.
static Ink from_p3(Ink p) {
    float r = to_linear(p.r), g = to_linear(p.g), b = to_linear(p.b);
    return (Ink){ to_encoded(1.2249f * r - 0.2247f * g), to_encoded(-0.0420f * r + 1.0419f * g), to_encoded(-0.0197f * r - 0.0786f * g + 1.0979f * b) };
}

static Ink mixed(Ink a, Ink b, float t) { return (Ink){ a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t }; }

static Ink fade_at(const UiOutlineFade *f, double x, double y) {
    double dx = f->to[0] - f->from[0], dy = f->to[1] - f->from[1], long2 = dx * dx + dy * dy;
    float t = long2 > 0.0 ? (float)(((x - f->from[0]) * dx + (y - f->from[1]) * dy) / long2) : 0.0f;
    if (t <= f->stops[0].at) return ink_of(f->stops[0].ink);
    for (int i = 1; i < f->count; i++) {
        if (t > f->stops[i].at) continue;
        float span = f->stops[i].at - f->stops[i - 1].at;
        return mixed(ink_of(f->stops[i - 1].ink), ink_of(f->stops[i].ink), span > 0.0f ? (t - f->stops[i - 1].at) / span : 1.0f);
    }
    return ink_of(f->stops[f->count - 1].ink);
}

// `x` and `y` go from 0 to 1 over the box, which begins one step inside the mesh.
static Ink mesh_at(const UiOutlineMesh *m, double x, double y) {
    const int side = m->side;
    double u = fmin(fmax(x * (side - 2) + 0.5, 0.0), side - 1.001), v = fmin(fmax(y * (side - 2) + 0.5, 0.0), side - 1.001);
    int i = (int)u, j = (int)v;
    const uint32_t *at = m->inks + j * side + i;
    Ink top = mixed(ink_of(at[0]), ink_of(at[1]), (float)(u - i)), low = mixed(ink_of(at[side]), ink_of(at[side + 1]), (float)(u - i));
    return from_p3(mixed(top, low, (float)(v - j)));
}

static void lay(uint8_t *px, Ink ink, float a) {
    const float c[4] = { ink.r * a, ink.g * a, ink.b * a, a };
    for (int i = 0; i < 4; i++) px[i] = (uint8_t)lroundf(fminf(255.0f, c[i] * 255.0f + (float)px[i] * (1.0f - a)));
}

// Where the reading of an outline is, one layer after the other.
typedef struct { const char *command; const float *at, *step; } Cursor;

// How the units of an outline lie on the bitmap: `s` pixels to one, and its middle at x and y from the bottom left.
typedef struct { double s, x, y, fit; const OutlineMoves *across, *down; } Place;

static double outline_snap(double px) { return round(px * 256.0) / 256.0; }

// Reads the next layer into `shape`, or only its `box` of least and most x and y around (0, 0).
static void read_layer(const UiOutline *k, Cursor *from, double weight, Place at, Shape *shape, double box[4]) {
    const double middle_x = k->view_box[0] + (k->view_box[2] + k->width_step * weight) / 2.0;
    const double middle_y = k->view_box[1] + k->view_box[3] / 2.0;
    const float *a = from->at, *d = from->step;
    const char *c = from->command;
    double px[2] = { 0, 0 };
    for (; *c && *c != '|'; c++) {
        double p[3][2] = { 0 };
        int n = *c == 'C' ? 3 : *c == 'Z' ? 0 : 1;
        for (int i = 0; i < n; i++, a += 2) {
            double x = a[0], y = a[1];
            if (d) { x += d[0] * weight; y += d[1] * weight; d += 2; }
            p[i][0] = (x - middle_x) * at.s;
            p[i][1] = (middle_y - y) * at.s;
            if (at.across) {
                p[i][0] = outline_moved(*at.across, at.x + p[i][0]) - at.x;
                p[i][1] = -outline_moved(*at.down, -at.y - p[i][1]) - at.y;
            }
            if (k->step) { p[i][0] = outline_snap(p[i][0]); p[i][1] = outline_snap(p[i][1]); }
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
            shape_point(shape, at.x + p[i][0] * at.fit, at.y + p[i][1] * at.fit, n == 3 && i < 2 ? FT_CURVE_TAG_CUBIC : FT_CURVE_TAG_ON);
        }
    }
    if (shape) shape_end(shape);
    *from = (Cursor){ *c ? c + 1 : c, a, d };
}

// Lays the cover over the bitmap in the colors of layer `at`. `grown` is how many pixels a unit of its fades is.
static void lay_layer(UiIcons *c, const UiOutline *k, uint8_t at, bool colored, Place place, double grown, uint8_t *out, uint32_t w, uint32_t h) {
    const uint8_t layer = k->layers ? k->layers[at] : 100u;
    const UiOutlineFade *fade = colored ? k->fades : NULL;
    while (fade && fade->count && fade->layer != at) fade++;
    const UiOutlineMesh *mesh = colored ? k->meshes : NULL;
    while (mesh && mesh->side && mesh->layer != at) mesh++;
    const bool fades = fade && fade->count, meshes = mesh && mesh->side;
    const float alpha = fades || meshes ? 1.0f : (float)(layer & 0x7f) / 100.0f;
    const Ink ink = colored && k->inks ? ink_of(k->inks[at]) : (Ink){ 0 };
    for (uint32_t y = 0; y < h; y++) {
        for (uint32_t x = 0; x < w; x++) {
            uint8_t cover = c->cover[(size_t)y * w + x];
            if (cover == 0u) continue;
            Ink here = ink;
            // From the middle of the box, in its own units.
            double ux = (x + 0.5 - place.x) / (grown * place.fit), uy = ((h - y - 0.5) - place.y) / (grown * place.fit);
            if (fades) here = fade_at(fade, k->view_box[0] + k->view_box[2] / 2.0 + ux, k->view_box[1] + k->view_box[3] / 2.0 - uy);
            else if (meshes) here = mesh_at(mesh, 0.5 + ux / k->view_box[2], 0.5 - uy / k->view_box[3]);
            lay(out + ((size_t)y * w + x) * 4u, here, alpha * (float)cover / 255.0f);
        }
    }
}

// From here up, an edge between two pixels is no longer worth moving a stroke for.
#define OUTLINE_SNUG_UP_TO 16.0

// Where the edges of the symbol go so that they lie on whole pixels, as outline_snug_mac.inc has it. False if they stay.
static bool snug_moves(const UiOutline *k, double weight, Place at, double px, OutlineMoves *across, OutlineMoves *down) {
    if (!k->snaps_to_pixels || !k->step || at.fit != 1.0 || px > OUTLINE_SNUG_UP_TO) return false;
    size_t count = 0;
    for (const char *c = k->commands; *c; c++) count += *c == 'C' ? 3 : *c == 'M' || *c == 'L' ? 1 : 0;
    OutlinePoint *points = calloc(count, sizeof *points);
    if (!points) return false;
    const double middle_x = k->view_box[0] + (k->view_box[2] + k->width_step * weight) / 2.0, middle_y = k->view_box[1] + k->view_box[3] / 2.0;
    for (size_t i = 0; i < count; i++) {
        points[i].x = at.x + (k->at[i * 2] + k->step[i * 2] * weight - middle_x) * at.s;
        points[i].y = (k->at[i * 2 + 1] + k->step[i * 2 + 1] * weight - middle_y) * at.s - at.y;
    }
    // Half more than a letter of the same size and weight has.
    const double widest = 1.5 * px * (0.1038 + 0.1054 * weight);
    *across = outline_moves(k->commands, points, count, OUTLINE_X, widest);
    *down = outline_moves(k->commands, points, count, OUTLINE_Y, widest);
    free(points);
    return true;
}

static void draw_outline(UiIcons *c, const UiOutline *k, uint8_t weight, bool colored, double px, uint8_t *out, uint32_t w, uint32_t h) {
    const bool on_grid = k->layers && (!k->step || k->along > 0.0f);
    double heavy = on_grid ? k->along : outline_weights[weight < 9u ? weight : 0u];
    double s = on_grid ? px * 16.0 / 13.0 / k->view_box[3] : px * OUTLINE_SCALE / 100.0;
    Place place = { .s = s, .fit = 1.0 };
    double grown;
    OutlineMoves across = { 0 }, down = { 0 };
    if (on_grid) {
        s *= fmin(1.0, fmin(w / (k->view_box[2] * s), h / (k->view_box[3] * s)));
        place.s = grown = s;
        place.x = round((w - k->view_box[2] * s) / 2.0) + k->view_box[2] * s / 2.0;
        place.y = round((h - k->view_box[3] * s) / 2.0) + k->view_box[3] * s / 2.0;
    } else {
        double box[4] = { 1e9, 1e9, -1e9, -1e9 };
        Cursor from = { k->commands, k->at, k->step };
        while (*from.command) read_layer(k, &from, heavy, place, NULL, box);
        double fit = fmin(1.0, fmin(w / fmax(box[2] - box[0], 0.01), h / fmax(box[3] - box[1], 0.01)));
        place.fit = fit;
        // Its frame is in the exact middle and not its ink. An edge that is all but on a pixel goes there.
        const double left = w / 2.0 + box[0] * fit, low = h / 2.0 + box[1] * fit;
        place.x = w / 2.0 + (fabs(left - round(left)) < 0.05 ? round(left) - left : 0.0);
        place.y = h / 2.0 + (fabs(low - round(low)) < 0.05 ? round(low) - low : 0.0);
        if (snug_moves(k, heavy, place, px, &across, &down)) { place.across = &across; place.down = &down; }
        grown = s * (1.0 + k->width_step * heavy / k->view_box[2]);
    }
    Cursor from = { k->commands, k->at, k->step };
    for (uint8_t at = 0; *from.command; at++) {
        Shape shape = { .c = c };
        read_layer(k, &from, heavy, place, &shape, NULL);
        if (!clear_cover(c, w, h)) break;
        cover_shape(c, &shape, k->even_odd || (k->layers && (k->layers[at] & UI_OUTLINE_EVEN_ODD)), w, h);
        lay_layer(c, k, at, colored, place, grown, out, w, h);
    }
    free(across.at);
    free(down.at);
}

// Covers the strokes of the shape, `width` pixels wide with round ends.
static void cover_strokes(UiIcons *c, Shape *s, const uint8_t *closed, double width, uint32_t w, uint32_t h) {
    if (s->failed) return;
    FT_Stroker_Set(c->stroker, (FT_Fixed)lround(width * 32.0), FT_STROKER_LINECAP_ROUND, FT_STROKER_LINEJOIN_ROUND, 0);
    int from = 0;
    for (int i = 0; i < s->contours; i++) {
        FT_Vector *p = c->points + from;
        int n = c->ends[i] - from + 1;
        // A contour of almost no length is a dot. FreeType begins no border for it, and then closes one that isn't there.
        bool dot = true;
        for (int j = 1; j < n && dot; j++) dot = labs(p[j].x - p[0].x) <= 2 && labs(p[j].y - p[0].y) <= 2;
        if (dot) {
            FT_Vector beside = { p[0].x + 1, p[0].y };
            FT_Stroker_BeginSubPath(c->stroker, &p[0], 1);
            FT_Stroker_LineTo(c->stroker, &beside);
            FT_Stroker_EndSubPath(c->stroker);
            from = c->ends[i] + 1;
            continue;
        }
        FT_Stroker_BeginSubPath(c->stroker, &p[0], closed[i] ? 0 : 1);
        for (int j = 1; j < n;) {
            if (c->tags[from + j] == FT_CURVE_TAG_CUBIC && j + 2 < n) {
                FT_Stroker_CubicTo(c->stroker, &p[j], &p[j + 1], &p[j + 2]);
                j += 3;
            } else {
                FT_Stroker_LineTo(c->stroker, &p[j++]);
            }
        }
        FT_Stroker_EndSubPath(c->stroker);
        from = c->ends[i] + 1;
    }
    FT_UInt points = 0, contours = 0;
    FT_Outline o;
    if (FT_Stroker_GetCounts(c->stroker, &points, &contours) != 0 || points == 0 || FT_Outline_New(c->ft, points, (FT_Int)contours, &o) != 0) return;
    o.n_points = 0;
    o.n_contours = 0;
    FT_Stroker_Export(c->stroker, &o);
    cover_outline(c, &o, w, h);
    FT_Outline_Done(c->ft, &o);
}

static void draw_symbol(UiIcons *c, const UiSymbol *k, uint8_t weight, double px, uint8_t *out, uint32_t w, uint32_t h) {
    // A box that is too small shrinks the symbol instead of cutting it off.
    double most_x = 0.0, most_y = 0.0;
    const float *a = k->at;
    for (const char *m = k->commands; *m; m++) {
        for (int i = *m == 'C' ? 3 : *m == 'M' || *m == 'L' ? 1 : 0; i > 0; i--, a += 2) {
            most_x = fmax(most_x, fabs(a[0]));
            most_y = fmax(most_y, fabs(a[1]));
        }
    }
    double line = stroke_widths[weight < 9u ? weight : 0u];
    px *= STAND_IN_SIZE;
    px *= fmin(1.0, fmin(w / ((2.0 * most_x + line) * px), h / ((2.0 * most_y + line) * px)));
    double x = w / 2.0, y = h / 2.0;
    line = fmax(line * px, 1.0);
    a = k->at;
    for (const char *m = k->commands; *m;) {
        const char how = *m++;
        Shape shape = { .c = c };
        uint8_t closed[64] = { 0 };
        for (; *m && *m != 'S' && *m != 'F' && *m != 'K'; m++) {
            int n = *m == 'C' ? 3 : *m == 'Z' ? 0 : 1;
            if (*m == 'Z' && shape.contours < 64) closed[shape.contours] = 1;
            if (*m == 'M' || *m == 'Z') shape_end(&shape);
            for (int i = 0; i < n; i++, a += 2) {
                shape_point(&shape, x + a[0] * px, y - a[1] * px, n == 3 && i < 2 ? FT_CURVE_TAG_CUBIC : FT_CURVE_TAG_ON);
            }
        }
        shape_end(&shape);
        if (shape.contours > 64 || !clear_cover(c, w, h)) return;
        for (int part = how == 'F' ? 0 : 1; part < 2; part++) {
            if (part == 0) cover_shape(c, &shape, false, w, h);
            else {
                memset(c->cover, 0, (size_t)w * h);
                cover_strokes(c, &shape, closed, line, w, h);
            }
            for (uint32_t v = 0; v < h; v++) {
                for (uint32_t u = 0; u < w; u++) {
                    uint8_t *to = out + ((size_t)v * w + u) * 4u + 3u;
                    uint32_t cover = c->cover[(size_t)v * w + u];
                    *to = (uint8_t)(how == 'K' ? *to * (255u - cover) / 255u : cover + *to * (255u - cover) / 255u);
                }
            }
        }
    }
}

static uint64_t hash_bytes(uint64_t h, const void *bytes, size_t len) {
    const uint8_t *b = bytes;
    for (size_t i = 0; i < len; i++) h = (h ^ b[i]) * 0x00000100000001b3uLL;
    return h;
}

// Emoji, also where the name of a symbol is expected.
static bool is_picture(uint8_t kind, const uint8_t *name) { return kind == UI_ICON_EMOJI || (name[0] & 0x80u) != 0u; }
static bool is_multicolor(uint8_t weight) { return (weight & UI_ICON_MULTICOLOR) != 0u && (weight & 0x0Fu) != UI_ICON_ULTRALIGHT; }

// SF Symbols at the medium scale are the size that is asked for, and the other two go with it by these.
static double symbol_scale(uint16_t size) { return size & UI_ICON_LARGE ? 1.29 : size & UI_ICON_SMALL ? 0.79 : 1.0; }

static bool draw_icon(UiIcons *c, float scale, uint8_t kind, uint8_t weight, uint16_t size, uint32_t w, uint32_t h, const uint8_t *name, uint32_t len) {
    const double points = (size & 0x1FFFu) / 64.0, px = points > 0.0 ? points * scale : h * 0.82;
    const uint8_t thick = (weight & 0x0Fu) == UI_ICON_ULTRALIGHT ? 8u : (weight & UI_ICON_WEIGHT_MASK);
    const UiOutline *outline = kind == UI_ICON_SYMBOL ? outline_for(name, len, px / scale) : NULL;
    if (outline) {
        draw_outline(c, outline, thick, is_multicolor(weight), px, c->canvas, w, h);
        return true;
    }
    const bool folder = kind == UI_ICON_FILE && ui_icon_is_folder(name, len);
    const UiSymbol *symbol = kind != UI_ICON_FILE ? symbol_named(name, len) : folder ? symbol_named((const uint8_t *)"folder", 6u) : symbol_named((const uint8_t *)"doc", 3u);
    if (symbol) draw_symbol(c, symbol, thick, px * symbol_scale(size), c->canvas, w, h);
    else if (getenv("UI_TRACE_ICONS")) fprintf(stderr, "ui icons: there is no %.*s\n", (int)len, (const char *)name);
    return symbol != NULL;
}

// Whether it is drawn in its own colors and not in that of the run.
static bool has_colors(uint8_t kind, uint8_t weight, const uint8_t *name, uint32_t len) {
    return kind == UI_ICON_SYMBOL && is_multicolor(weight) && outline_named(name, len);
}

// Copies the canvas to where there is room for it.
static bool store_icon(UiIcons *c, uint32_t w, uint32_t h, IconEntry *e) {
    UiAtlas *atlas = ui_text_atlas(c->text, e->colored);
    uint32_t x, y;
    uint8_t *to = ui_atlas_place(atlas, w, h, &x, &y);
    if (!to) return false;
    for (uint32_t v = 0; v < h; v++, to += atlas->side * atlas->lanes) {
        const uint8_t *from = c->canvas + (size_t)v * w * 4u;
        if (e->colored) memcpy(to, from, (size_t)w * 4u);
        else for (uint32_t u = 0; u < w; u++) to[u] = from[u * 4u + 3u];
    }
    e->x = (uint16_t)x; e->y = (uint16_t)y; e->w = (uint16_t)w; e->h = (uint16_t)h;
    return true;
}

// The icon in its atlas, drawn when it isn't there yet. NULL when it has no drawing or no room.
static const IconEntry *find_icon(UiIcons *c, float scale, uint8_t kind, uint8_t weight, uint16_t size, uint32_t w, uint32_t h, const uint8_t *name, uint32_t len) {
    const uint32_t words[5] = { kind, weight, size, w, h };
    uint64_t key = hash_bytes(hash_bytes(0xcbf29ce484222325uLL, words, sizeof words), name, len);
    uint32_t home = (uint32_t)((key * 0x9E3779B97F4A7C15uLL) >> (64u - ICON_BITS));
    IconEntry *e = NULL;
    for (uint32_t probe = 0; probe < 64u && !e; probe++) {
        IconEntry *at = &c->entries[(home + probe) & (ICON_CAP - 1u)];
        if (at->used && at->key == key) return at->w ? at : NULL;
        if (!at->used) e = at;
    }
    if (!e) { ui_text_atlas(c->text, false)->full = true; return NULL; }
    IconEntry new = { .key = key, .used = true };
    if (is_picture(kind, name)) {
        uint32_t at[4];
        if (!ui_text_emoji(c->text, name, len, (float)fmin(w, h) * 0.8f, at)) return NULL;
        new = (IconEntry){ .key = key, .x = (uint16_t)at[0], .y = (uint16_t)at[1], .w = (uint16_t)at[2], .h = (uint16_t)at[3], .used = true, .colored = true };
        *e = new;
        return e;
    }
    const size_t bytes = (size_t)w * h * 4u;
    if (bytes > c->canvas_cap) {
        uint8_t *grown = realloc(c->canvas, bytes);
        if (!grown) return NULL;
        c->canvas = grown;
        c->canvas_cap = bytes;
    }
    memset(c->canvas, 0, bytes);
    new.colored = has_colors(kind, weight, name, len);
    if (draw_icon(c, scale, kind, weight, size, w, h, name, len) && !store_icon(c, w, h, &new)) return NULL;
    *e = new;
    return new.w ? e : NULL;
}

uint32_t ui_icons_shape(
    UiIcons *c, const IconRun *icons, uint32_t icon_count, const uint8_t *text_bytes, uint64_t text_len, bool overlay, uint32_t band,
    GlyphInst *out, uint32_t start, uint32_t cap, ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap, uint32_t frame_clips
) {
    if (!c || !icons || !text_bytes) return 0u;
    const float scale = ui_text_scale(c->text);
    const UiAtlas *cover = ui_text_atlas(c->text, false), *color = ui_text_atlas(c->text, true);
    if (c->cover_turn != cover->turn || c->color_turn != color->turn) {
        memset(c->entries, 0, sizeof c->entries);
        c->cover_turn = cover->turn;
        c->color_turn = color->turn;
    }
    uint32_t n = start;
    for (uint32_t i = 0; i < icon_count && n < cap; i++) {
        const IconRun *ir = &icons[i];
        const uint8_t kind = ir->kind & (uint8_t)UI_ICON_KIND_MASK;
        if (kind == UI_ICON_PREWARM || ((ir->kind & UI_ICON_OVERLAY) != 0u) != overlay) continue;
        if (band != UINT32_MAX && ui_icon_band(ir) != band) continue;
        if (ir->byte_len == 0u || ir->byte_len > 4096u || (uint64_t)ir->byte_off + ir->byte_len > text_len || ir->rgba[3] == 0u) continue;
        if (!isfinite(ir->rect[0]) || !isfinite(ir->rect[1]) || !(ir->rect[2] > 0.5f) || !(ir->rect[3] > 0.5f)) continue;

        uint32_t clip_ix = UI_NO_CLIP;
        if ((ir->kind & UI_ICON_CLIP_INDEX) != 0u) {
            uint32_t ref = 0u;
            memcpy(&ref, &ir->clip, sizeof ref);
            if (!clips || ref >= frame_clips) continue;
            const blood_f32x4 r = clips[ref].rect;
            if (!isfinite(r[0]) || !isfinite(r[1]) || !isfinite(r[2]) || !isfinite(r[3])) continue;
            if (r[0] != 0.0f || r[1] != 0.0f || r[2] != 0.0f || r[3] != 0.0f) {
                if (!(r[2] > 0.0f) || !(r[3] > 0.0f)) continue;
                clip_ix = ref;
            }
        } else if (ir->clip[0] != 0.0f || ir->clip[1] != 0.0f || ir->clip[2] != 0.0f || ir->clip[3] != 0.0f) {
            if (!(ir->clip[2] > 0.0f) || !(ir->clip[3] > 0.0f) || !clips || !clip_count || *clip_count >= clip_cap) continue;
            clip_ix = (*clip_count)++;
            clips[clip_ix] = (ClipRect){ .rect = ir->clip };
        }

        const float wide = ir->rect[2] * scale, high = ir->rect[3] * scale;
        const uint32_t w = (uint32_t)fminf((float)ICON_MAX_PX, fmaxf(1.0f, roundf(wide))), h = (uint32_t)fminf((float)ICON_MAX_PX, fmaxf(1.0f, roundf(high)));
        const uint8_t weight = ir->weight & (uint8_t)(UI_ICON_WEIGHT_MASK | UI_ICON_MULTICOLOR);
        const uint8_t *name = text_bytes + ir->byte_off;
        const IconEntry *e = find_icon(c, scale, kind, weight, ir->size_milli & (uint16_t)~UI_ICON_VIBRANT, w, h, name, ir->byte_len);
        if (!e) continue;
        const bool picture = is_picture(kind, name);
        // A file has the quiet blue of a folder, and so has a stand-in that should have colors of its own.
        const bool own_ink = kind != UI_ICON_FILE && !is_multicolor(weight);

        GlyphInst *g = &out[n++];
        const float inv = 1.0f / (float)(e->colored ? color : cover)->side;
        const float shown_w = picture ? (float)e->w : wide, shown_h = picture ? (float)e->h : high;
        g->pos = (blood_f32x2){ roundf(ir->rect[0] * scale + (wide - shown_w) * 0.5f), roundf(ir->rect[1] * scale + (high - shown_h) * 0.5f) };
        g->size = (blood_f16x2){ (_Float16)shown_w, (_Float16)shown_h };
        g->uv_pos = (blood_f16x2){ (_Float16)(e->x * inv), (_Float16)(e->y * inv) };
        g->uv_size = (blood_f16x2){ (_Float16)(e->w * inv), (_Float16)(e->h * inv) };
        const float a = (float)ir->rgba[3] / 255.0f;
        if (!e->colored) {
            const float r = own_ink ? ir->rgba[0] / 255.0f : 0.36f, v = own_ink ? ir->rgba[1] / 255.0f : 0.55f, b = own_ink ? ir->rgba[2] / 255.0f : 0.8f;
            g->color = (blood_f16x4){ (_Float16)(to_linear(r) * a), (_Float16)(to_linear(v) * a), (_Float16)(to_linear(b) * a), (_Float16)a };
        } else {
            g->color = (blood_f16x4){ 0, 0, 0, (_Float16)-a };
        }
        g->clip_ix = !e->colored && (ir->size_milli & UI_ICON_VIBRANT) ? (clip_ix & 0xFFFFu) | (UI_ICON_INK_VIBRANT << 30) : clip_ix;
    }
    return n - start;
}


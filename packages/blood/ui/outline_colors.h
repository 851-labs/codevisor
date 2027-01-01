#pragma once
// The colors of an outline, for the systems whose own drawing fills a shape but knows no fades: Linux and Windows. The
// bitmap is RGBA from the top left, premultiplied after it was encoded as sRGB. Comes after outline_geometry.h.
typedef struct { float r, g, b, a; } Ink;

static Ink ink_of(uint32_t ink) {
    return (Ink){ (float)(ink >> 16 & 255u) / 255.0f, (float)(ink >> 8 & 255u) / 255.0f, (float)(ink & 255u) / 255.0f, 1.0f - (float)(ink >> 24) / 255.0f };
}

static float to_linear(float v) { return v <= 0.04045f ? v / 12.92f : powf((v + 0.055f) / 1.055f, 2.4f); }
static float to_encoded(float v) {
    v = fminf(fmaxf(v, 0.0f), 1.0f);
    return v <= 0.0031308f ? v * 12.92f : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
}

// A color of Display P3 as the nearest one of sRGB.
static Ink from_p3(Ink p) {
    float r = to_linear(p.r), g = to_linear(p.g), b = to_linear(p.b);
    return (Ink){ to_encoded(1.2249f * r - 0.2247f * g), to_encoded(-0.0420f * r + 1.0419f * g), to_encoded(-0.0197f * r - 0.0786f * g + 1.0979f * b), p.a };
}

static Ink mixed(Ink a, Ink b, float t) {
    return (Ink){ a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t, a.a + (b.a - a.a) * t };
}

// How far a point is along a fade: 0 where it starts and 1 where it ends.
static float fade_way(const UiOutlineFade *f, double x, double y) {
    const double dx = f->to[0] - f->from[0], dy = f->to[1] - f->from[1];
    x -= f->from[0];
    y -= f->from[1];
    if (ui_outline_is_round(f)) {
        const double ax = f->aside[0] - f->from[0], ay = f->aside[1] - f->from[1], area = dx * ay - dy * ax;
        return area != 0.0 ? (float)hypot((x * ay - y * ax) / area, (y * dx - x * dy) / area) : 0.0f;
    }
    const double long2 = dx * dx + dy * dy;
    return long2 > 0.0 ? (float)((x * dx + y * dy) / long2) : 0.0f;
}

static Ink fade_at(const UiOutlineFade *f, double x, double y) {
    const float t = fade_way(f, x, y);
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
    a *= ink.a;
    const float c[4] = { ink.r * a, ink.g * a, ink.b * a, a };
    for (int i = 0; i < 4; i++) px[i] = (uint8_t)lroundf(fminf(255.0f, c[i] * 255.0f + (float)px[i] * (1.0f - a)));
}

// Lays `covers`, a byte for each pixel from the top left, over the bitmap in the colors of layer `at`, or in black when
// its own colors aren't wanted. `grown` is how many pixels a unit of its fades is.
static void lay_layer(const uint8_t *covers, const UiOutline *k, uint8_t at, bool colored, Place place, double grown,
                      uint8_t *out, uint32_t w, uint32_t h) {
    const uint8_t layer = k->layers ? k->layers[at] : 100u;
    const UiOutlineFade *fade = colored ? k->fades : NULL;
    while (fade && fade->count && fade->layer != at) fade++;
    const UiOutlineMesh *mesh = colored ? k->meshes : NULL;
    while (mesh && mesh->side && mesh->layer != at) mesh++;
    const bool fades = fade && fade->count, meshes = mesh && mesh->side;
    const float alpha = meshes ? 1.0f : (float)(layer & 0x7f) / 100.0f;
    const Ink ink = colored && k->inks ? ink_of(k->inks[at]) : (Ink){ .a = 1.0f };
    for (uint32_t y = 0; y < h; y++) {
        for (uint32_t x = 0; x < w; x++) {
            const uint8_t cover = covers[(size_t)y * w + x];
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

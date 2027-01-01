#define _GNU_SOURCE
#include <dlfcn.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    void *library, *image;
    void (*unref)(void *);
    int (*save)(void *, const char *, const char *, char **, char **, void **);
    uint8_t *pixels;
    int w, h, stride, n;
} Drawing;

void cv_markup_close(uint64_t handle) {
    Drawing *d = (Drawing *)(uintptr_t)handle;
    if (!d) return;
    if (d->image) d->unref(d->image);
    if (d->library) dlclose(d->library);
    free(d);
}
uint64_t cv_markup_open(const uint8_t *bytes, uint64_t count) {
    if (!count || memchr(bytes, 0, count)) return 0;
    Drawing *d = calloc(1, sizeof *d);
    if (!d) return 0;
    d->library = dlopen("libgdk_pixbuf-2.0.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!d->library) { free(d); return 0; }
    void *(*info)(const char *, int *, int *);
    void *(*load)(const char *, void **), *(*turn)(void *);
    int (*width)(void *), (*height)(void *), (*stride)(void *), (*lanes)(void *);
    uint8_t *(*pixels)(void *);
#define GET(target, name) if (!(*(void **)(&(target)) = dlsym(d->library, name))) goto failed
    GET(info, "gdk_pixbuf_get_file_info");
    GET(load, "gdk_pixbuf_new_from_file");
    GET(turn, "gdk_pixbuf_apply_embedded_orientation");
    GET(width, "gdk_pixbuf_get_width");
    GET(height, "gdk_pixbuf_get_height");
    GET(stride, "gdk_pixbuf_get_rowstride");
    GET(lanes, "gdk_pixbuf_get_n_channels");
    GET(pixels, "gdk_pixbuf_get_pixels");
    GET(d->unref, "g_object_unref");
    GET(d->save, "gdk_pixbuf_savev");
#undef GET
    char *path = strndup((const char *)bytes, count);
    int w, h;
    void *raw = NULL;
    if (path && info(path, &w, &h) && w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= 32000000)
        raw = load(path, NULL);
    free(path);
    if (!raw) goto failed;
    d->image = turn(raw);
    d->unref(raw);
    if (!d->image) goto failed;
    d->w = width(d->image);
    d->h = height(d->image);
    d->stride = stride(d->image);
    d->n = lanes(d->image);
    d->pixels = pixels(d->image);
    if (!d->pixels || (d->n != 3 && d->n != 4)) goto failed;
    return (uintptr_t)d;
failed:
    cv_markup_close((uintptr_t)d);
    return 0;
}

static void segment(Drawing *d, const uint8_t *ink, float r, float x, float y, float a, float b) {
    float dx = a - x, dy = b - y;
    float length = dx * dx + dy * dy;
    if (length > 4 * r * r + 256) {
        float u = (x + a) / 2, v = (y + b) / 2;
        segment(d, ink, r, x, y, u, v);
        segment(d, ink, r, u, v, a, b);
        return;
    }
    int top = fmaxf(0, fminf(y,b) - r - 1), bottom = fminf(d->h, fmaxf(y,b) + r + 2);
    int left = fmaxf(0, fminf(x,a) - r - 1), right = fminf(d->w, fmaxf(x,a) + r + 2);
    for (int j = top; j < bottom; ++j) for (int i = left; i < right; ++i) {
        float u = i + 0.5f - x, v = j + 0.5f - y;
        float t = length ? fminf(1, fmaxf(0, (u * dx + v * dy) / length)) : 0;
        float alpha = fminf(1, r + 0.5f - hypotf(u - t * dx, v - t * dy));
        if (alpha <= 0) continue;
        uint8_t *p = d->pixels + (size_t)j * d->stride + i * d->n;
        float keep = (1 - alpha) * (d->n == 4 ? p[3] / 255.f : 1);
        for (int c = 0; c < 3; ++c) p[c] = lroundf((ink[c] * alpha + p[c] * keep) / (alpha + keep));
        if (d->n == 4) p[3] = lroundf((alpha + keep) * 255);
    }
}
void cv_markup_draw(uint64_t handle, uint32_t rgb, float width, const float *xy, uint64_t count) {
    Drawing *d = (Drawing *)(uintptr_t)handle;
    const uint8_t ink[] = {rgb >> 16, rgb >> 8, rgb};
    float radius = width * fminf(d->w, d->h) / 2;
    for (uint64_t i = 2; i + 1 < count; i += 2)
        segment(d, ink, radius, xy[i-2]*d->w, xy[i-1]*d->h, xy[i]*d->w, xy[i+1]*d->h);
}
uint64_t cv_markup_save(uint64_t handle, const uint8_t *bytes, uint64_t count) {
    Drawing *d = (Drawing *)(uintptr_t)handle;
    if (!count || memchr(bytes, 0, count)) return 0;
    char *path = strndup((const char *)bytes, count);
    int ok = path && d->save(d->image, path, "png", NULL, NULL, NULL);
    free(path);
    return ok;
}

uint64_t cv_markup_width(uint64_t handle) {
    return ((Drawing *)(uintptr_t)handle)->w;
}

uint64_t cv_markup_height(uint64_t handle) {
    return ((Drawing *)(uintptr_t)handle)->h;
}

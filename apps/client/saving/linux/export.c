#define _GNU_SOURCE
#include "../../../../packages/blood/ui/linux/pictures.h"
#include <fcntl.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static char *path_of(const uint8_t *bytes, uint64_t count) {
    return count && !memchr(bytes, 0, count) ? strndup((const char *)bytes, count) : NULL;
}

void cv_markup_close(uint64_t handle) {
    Raster *d = (Raster *)(uintptr_t)handle;
    if (!d) return;
    free(d->pixels);
    free(d);
}
uint64_t cv_markup_open(const uint8_t *bytes, uint64_t count) {
    Raster *d = calloc(1, sizeof *d);
    char *path = path_of(bytes, count);
    bool opened = d && path && picture_read(path, d);
    free(path);
    if (opened) return (uintptr_t)d;
    free(d);
    return 0;
}

static void segment(Raster *d, const uint8_t *ink, float r, float x, float y, float a, float b) {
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
        uint8_t *p = d->pixels + ((size_t)j * d->w + i) * 4;
        float keep = (1 - alpha) * p[3] / 255.f;
        for (int c = 0; c < 3; ++c) p[c] = lroundf((ink[c] * alpha + p[c] * keep) / (alpha + keep));
        p[3] = lroundf((alpha + keep) * 255);
    }
}
void cv_markup_draw(uint64_t handle, uint32_t rgb, float width, const float *xy, uint64_t count) {
    Raster *d = (Raster *)(uintptr_t)handle;
    const uint8_t ink[] = {rgb >> 16, rgb >> 8, rgb};
    float radius = width * fminf(d->w, d->h) / 2;
    for (uint64_t i = 2; i + 1 < count; i += 2)
        segment(d, ink, radius, xy[i-2]*d->w, xy[i-1]*d->h, xy[i]*d->w, xy[i+1]*d->h);
}
uint64_t cv_markup_save(uint64_t handle, const uint8_t *bytes, uint64_t count) {
    const Raster *d = (const Raster *)(uintptr_t)handle;
    char *path = path_of(bytes, count);
    size_t len = 0, at = 0;
    uint8_t *png = path ? raster_png(d, &len) : NULL;
    int file = png ? open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600) : -1;
    for (ssize_t n = 1; file >= 0 && at < len && n > 0; at += n > 0 ? (size_t)n : 0) n = write(file, png + at, len - at);
    bool saved = file >= 0 && close(file) == 0 && at == len;
    free(png);
    free(path);
    return saved;
}

uint32_t cv_markup_pixel(uint64_t handle, uint64_t x, uint64_t y) {
    const Raster *d = (const Raster *)(uintptr_t)handle;
    if (!d || x >= d->w || y >= d->h) return 0;
    const uint8_t *p = d->pixels + (y * d->w + x) * 4;
    return (uint32_t)p[3] << 24 | (uint32_t)p[0] << 16 | (uint32_t)p[1] << 8 | p[2];
}

uint64_t cv_markup_width(uint64_t handle) {
    return ((Raster *)(uintptr_t)handle)->w;
}

uint64_t cv_markup_height(uint64_t handle) {
    return ((Raster *)(uintptr_t)handle)->h;
}

uint64_t cv_markup_frame(uint64_t w, uint64_t h, const uint8_t *bgra, uint64_t len) {
    if (!bgra || !w || !h || w > 8192 || h > 8192 || len != w * h * 4) return 0;
    Raster *d = calloc(1, sizeof *d);
    if (!d) return 0;
    d->w = (uint32_t)w;
    d->h = (uint32_t)h;
    d->pixels = malloc(len);
    if (!d->pixels) { free(d); return 0; }
    for (size_t i = 0; i < len; i += 4) {
        d->pixels[i] = bgra[i + 2];
        d->pixels[i + 1] = bgra[i + 1];
        d->pixels[i + 2] = bgra[i];
        d->pixels[i + 3] = 255;
    }
    return (uintptr_t)d;
}

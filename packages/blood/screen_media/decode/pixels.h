// Pictures in ordinary memory, for systems whose renderer takes pixels. Four bytes for each: red, green, blue, 255.
#pragma once
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include "mailbox.h"

typedef struct {
    uint32_t width, height;
    uint8_t rgba[];
} Image;

static Image *image_new(uint64_t w, uint64_t h) {
    Image *i = malloc(sizeof(Image) + w * h * 4);
    if (i) *i = (Image){.width = (uint32_t)w, .height = (uint32_t)h};
    return i;
}
void cv_image_release(uint64_t image) { free((void *)(uintptr_t)image); }
uint64_t cv_image_size(uint64_t image) {
    const Image *i = (const Image *)(uintptr_t)image;
    return i ? (uint64_t)i->width << 32 | i->height : 0;
}
bool cv_image_pixels(uint64_t image, uint8_t *out, uint64_t length) {
    const Image *i = (const Image *)(uintptr_t)image;
    if (!i || length != (uint64_t)i->width * i->height * 4) return false;
    memcpy(out, i->rgba, length);
    return true;
}
bool cv_image_sample(uint64_t image, uint64_t columns, uint64_t rows, uint8_t *out, uint64_t length) {
    const Image *i = (const Image *)(uintptr_t)image;
    if (!i || !columns || !rows || length != columns * rows * 4) return false;
    for (uint64_t row = 0; row < rows; ++row) {
        const uint8_t *line = i->rgba + (row * 2 + 1) * i->height / (rows * 2) * i->width * 4;
        for (uint64_t column = 0; column < columns; ++column, out += 4) {
            memcpy(out, line + (column * 2 + 1) * i->width / (columns * 2) * 4, 4);
        }
    }
    return true;
}
// One below the other. The strips stay with the caller.
uint64_t cv_image_join(const uint64_t *strips, uint64_t count) {
    uint64_t width = 0, height = 0;
    for (uint64_t n = 0; n < count; ++n) {
        const Image *i = (const Image *)(uintptr_t)strips[n];
        if (!i || (width && i->width != width)) return 0;
        width = i->width;
        height += i->height;
    }
    Image *whole = width && height ? image_new(width, height) : NULL;
    if (!whole) return 0;
    uint8_t *at = whole->rgba;
    for (uint64_t n = 0; n < count; ++n) {
        const Image *i = (const Image *)(uintptr_t)strips[n];
        memcpy(at, i->rgba, (size_t)i->width * i->height * 4);
        at += (size_t)i->width * i->height * 4;
    }
    return (uintptr_t)whole;
}

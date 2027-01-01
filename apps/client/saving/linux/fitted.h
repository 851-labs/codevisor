#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct {
    const uint8_t *top;
    int64_t pitch;
    uint32_t w, h, turns;
} Frame;

extern uint64_t cv_markup_frame(uint64_t w, uint64_t h, const uint8_t *bgra, uint64_t len);

static const uint8_t *pixel(const Frame *f, uint32_t x, uint32_t y) {
    uint32_t across = x, down = y;
    if (f->turns == 1) { across = y; down = f->h - 1 - x; }
    if (f->turns == 2) { across = f->w - 1 - x; down = f->h - 1 - y; }
    if (f->turns == 3) { across = f->w - 1 - y; down = x; }
    return f->top + f->pitch * (int64_t)down + (size_t)across * 4;
}

static uint64_t fitted(const Frame *f, uint32_t side) {
    bool lies = f->turns % 2;
    uint32_t w = lies ? f->h : f->w, h = lies ? f->w : f->h;
    if (!w || !h || !side) return 0;
    uint32_t longest = w > h ? w : h;
    uint32_t to_w = longest > side ? (uint32_t)(((uint64_t)w * side + longest / 2) / longest) : w;
    uint32_t to_h = longest > side ? (uint32_t)(((uint64_t)h * side + longest / 2) / longest) : h;
    if (!to_w) to_w = 1;
    if (!to_h) to_h = 1;
    size_t size = (size_t)to_w * to_h * 4;
    uint8_t *out = malloc(size);
    if (!out) return 0;
    for (uint32_t y = 0; y < to_h; ++y) for (uint32_t x = 0; x < to_w; ++x) {
        uint32_t left = (uint64_t)x * w / to_w, right = (uint64_t)(x + 1) * w / to_w;
        uint32_t top = (uint64_t)y * h / to_h, bottom = (uint64_t)(y + 1) * h / to_h;
        if (right <= left) right = left + 1;
        if (bottom <= top) bottom = top + 1;
        uint64_t sum[3] = {0}, count = (uint64_t)(right - left) * (bottom - top);
        for (uint32_t j = top; j < bottom; ++j) for (uint32_t i = left; i < right; ++i) {
            const uint8_t *from = pixel(f, i, j);
            for (int c = 0; c < 3; ++c) sum[c] += from[c];
        }
        uint8_t *to = out + ((size_t)y * to_w + x) * 4;
        for (int c = 0; c < 3; ++c) to[c] = (uint8_t)((sum[c] + count / 2) / count);
        to[3] = 255;
    }
    uint64_t handle = cv_markup_frame(to_w, to_h, out, size);
    free(out);
    return handle;
}

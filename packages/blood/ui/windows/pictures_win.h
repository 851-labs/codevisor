#pragma once
// Pictures, each by its source: `file:` and a path, or `held:` and a number for the bytes of one that another app gave us
// without a file. All of it works on any thread.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// 0 when there is no room left.
uint64_t picture_hold(const uint8_t *bytes, size_t size);
bool picture_release(uint64_t id);
// A copy of the bytes that are held, or NULL. Free it, as what the others give.
uint8_t *picture_held(uint64_t id, size_t *size);
uint64_t picture_id(const char *source);
// As it is shown: a photo that was taken upright is higher than wide.
bool picture_size(const char *source, uint32_t *w, uint32_t *h);
bool is_png(const uint8_t *bytes, size_t size);
uint8_t *picture_png(const char *source, size_t *size);
// A bitmap as the clipboard has it (CF_DIB), and back. A bitmap has no transparency: what is under it is white.
uint8_t *picture_png_of_bitmap(const uint8_t *bitmap, size_t bytes, size_t *size);
uint8_t *picture_bitmap(const char *source, size_t *size);

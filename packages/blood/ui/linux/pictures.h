// What a file with a picture has, for pictures.c, and for pictures that go from one app to another.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "raster.h"

// Decodes the picture `file:/a/b.png` or `held:12`, and fills `w` by `h` with the middle of it, as straight RGBA. The
// caller frees it.
uint8_t *picture_cover(const char *source, uint32_t w, uint32_t h);
// All of it, as it is. The caller frees the pixels.
bool picture_read(const char *path, Raster *out);
// How large it is as it is shown. That reads only its head.
bool picture_size(const char *path, uint32_t *w, uint32_t *h);
// It as a PNG, no side longer than `side`. The caller frees it.
uint8_t *picture_png(const char *path, uint32_t side, size_t *len);
bool is_picture_name(const char *name);

// Pictures without a file, which other apps gave us: `held:` and a number, from any thread.
// Keeps the bytes, and returns their number, or 0 when there is no room.
uint64_t picture_hold(const uint8_t *bytes, size_t len);
bool picture_release(uint64_t id);
// An open file with them, which is the caller's to close, or -1.
int picture_held(const char *source);

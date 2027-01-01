// Pictures in files as pixels, without a library of the system. picture_files.c asks GdkPixbuf for the rare kinds.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Straight RGBA, upright and without gaps. Its owner frees the pixels.
typedef struct { uint32_t w, h; uint8_t *pixels; } Raster;

// No side and no file may be larger than these.
enum { RASTER_SIDE = 32768, RASTER_BYTES = 256 << 20 };
#define RASTER_PIXELS (128uLL << 20)

// Reads PNG, JPEG, GIF, WebP, BMP and PPM. Of one that moves it has the first picture. False for all other kinds.
bool raster_decode(const uint8_t *bytes, size_t len, Raster *out);
// How large that would be, from as much of the beginning as there is. False also when that is too little.
bool raster_measure(const uint8_t *bytes, size_t len, uint32_t *w, uint32_t *h);
// Puts a picture upright that lies as EXIF says, from 1 to 8. Frees what it had.
bool raster_turn(Raster *it, uint32_t way);
// Fills `w` by `h` with the middle of it. Each pixel is the mean of what it covers.
uint8_t *raster_cover(const Raster *from, uint32_t w, uint32_t h);
// As a PNG. The caller frees it.
uint8_t *raster_png(const Raster *from, size_t *len);

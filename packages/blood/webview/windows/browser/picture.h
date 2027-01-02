#pragma once
#include <stddef.h>
#include <stdint.h>

// Reads a PNG. On any thread. The caller frees the pixels, which are RGBA.
uint8_t *read_png(const void *png, size_t size, uint32_t *width, uint32_t *height);

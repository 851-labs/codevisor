#include "../../../../packages/blood/ui/linux/raster.h"
#include <stdlib.h>
#include <string.h>

uint64_t cv_pixels_open(const uint8_t *bytes, uint64_t count) {
    Raster *it = calloc(1, sizeof *it);
    if (it && count && raster_decode(bytes, count, it)) return (uintptr_t)it;
    free(it);
    return 0;
}
uint64_t cv_pixels_width(uint64_t handle) { return ((const Raster *)(uintptr_t)handle)->w; }
uint64_t cv_pixels_height(uint64_t handle) { return ((const Raster *)(uintptr_t)handle)->h; }
uint64_t cv_pixels_copy(uint64_t handle, uint8_t *out, uint64_t count) {
    const Raster *it = (const Raster *)(uintptr_t)handle;
    if (count != (uint64_t)it->w * it->h * 4) return 0;
    memcpy(out, it->pixels, count);
    return 1;
}
void cv_pixels_close(uint64_t handle) {
    Raster *it = (Raster *)(uintptr_t)handle;
    free(it->pixels);
    free(it);
}

// The newest picture of each viewer, from the worker that decodes to the window that draws. A viewer has a number of
// its own, and 64 of them can be open at once. Putting one in releases the one that nobody took.
#pragma once
#include <stdatomic.h>
#include <stdint.h>

void cv_image_release(uint64_t image);

static _Atomic uint64_t cv_newest[64];
static _Atomic uint64_t cv_viewers;

// What this computer decodes, once somebody has tried. 0 before that.
static _Atomic uint64_t cv_support;
uint64_t cv_tile_support(uint64_t found) {
    if (found) atomic_store(&cv_support, found);
    return atomic_load(&cv_support);
}

uint64_t cv_image_viewer(void) { return atomic_fetch_add(&cv_viewers, 1) + 1; }
void cv_image_show(uint64_t viewer, uint64_t image) {
    cv_image_release(atomic_exchange(&cv_newest[viewer % 64], image));
}
uint64_t cv_image_take(uint64_t viewer) { return atomic_exchange(&cv_newest[viewer % 64], 0); }

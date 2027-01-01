// The pictures of raster.c: small files of each kind, and what they have to become. test.sh runs it.
#undef NDEBUG
#include "raster.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// 16 by 8 pixels, the left half white and the right one black.
static const uint8_t jpeg[] = {
    255,216,255,224,0,16,74,70,73,70,0,1,1,0,0,0,0,0,0,0,255,219,0,67,0,20,14,15,18,15,13,20,18,16,18,23,21,20,24,30,50,33,30,28,28,30,61,44,46,36,50,73,
    64,76,75,71,64,70,69,80,90,115,98,80,85,109,86,69,70,100,136,101,109,119,123,129,130,129,78,96,141,151,140,125,150,115,126,129,124,255,192,0,11,8,0,8,
    0,16,1,1,17,0,255,196,0,21,0,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,6,7,255,196,0,20,16,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,218,0,8,1,1,0,0,63,0,102,140,
    191,255,217
};
// Two pixels, red and blue.
static const uint8_t webp[] = {
    82,73,70,70,30,0,0,0,87,69,66,80,86,80,56,76,17,0,0,0,47,1,0,0,0,15,16,243,191,255,243,31,14,50,162,255,1,0
};
static const uint8_t gif[] = {
    71,73,70,56,57,97,2,0,1,0,241,0,0,255,0,0,0,0,255,255,255,255,0,0,0,33,249,4,0,0,0,0,0,33,255,11,73,109,97,103,101,77,97,103,105,99,107,14,103,97,109,
    109,97,61,48,46,52,53,52,53,52,53,0,44,0,0,0,0,2,0,1,0,0,2,2,68,10,0,59
};
static const uint8_t bmp[] = {
    66,77,122,0,0,0,0,0,0,0,118,0,0,0,40,0,0,0,2,0,0,0,1,0,0,0,1,0,4,0,0,0,0,0,4,0,0,0,0,0,0,0,0,0,0,0,16,0,0,0,16,0,0,0,0,0,255,0,255,0,0,0,255,255,255,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0
};
static const uint8_t ppm[] = "P6 2 1 255\n\xFF\0\0\0\0\xFF";
// 16 by 16 of 48, 96, 192.
static const uint8_t lossy[] = {
    82,73,70,70,54,0,0,0,87,69,66,80,86,80,56,32,42,0,0,0,144,1,0,157,1,42,16,0,16,0,2,0,52,37,160,2,116,186,0,3,152,0,254,238,118,127,254,113,47,228,143,
    208,46,236,255,238,59,3,117,203,224,0
};

static bool is(const Raster *it, uint32_t x, uint32_t y, int r, int g, int b, int a) {
    const uint8_t *p = it->pixels + ((size_t)y * it->w + x) * 4u;
    return abs(p[0] - r) < 6 && abs(p[1] - g) < 6 && abs(p[2] - b) < 6 && p[3] == a;
}

static void test_kinds(void) {
    const struct { const uint8_t *bytes; size_t len; } files[] = { { webp, sizeof webp }, { gif, sizeof gif }, { bmp, sizeof bmp }, { ppm, sizeof ppm - 1u } };
    Raster it;
    uint32_t w, h;
    for (size_t i = 0; i < sizeof files / sizeof *files; i++) {
        assert(raster_measure(files[i].bytes, files[i].len, &w, &h) && w == 2u && h == 1u);
        assert(raster_decode(files[i].bytes, files[i].len, &it) && it.w == 2u && it.h == 1u && is(&it, 0, 0, 255, 0, 0, 255) && is(&it, 1, 0, 0, 0, 255, 255));
        free(it.pixels);
        // Cut off anywhere, it is a picture or it isn't, and never more than that.
        for (size_t len = 0; len < files[i].len; len++) {
            uint8_t *part = malloc(len + 1u);
            memcpy(part, files[i].bytes, len);
            if (raster_decode(part, len, &it)) free(it.pixels);
            free(part);
        }
    }
    assert(raster_decode(lossy, sizeof lossy, &it) && it.w == 16u && it.h == 16u && is(&it, 8, 8, 48, 96, 192, 255));
    free(it.pixels);
    assert(!raster_decode((const uint8_t *)"<svg/>", 6u, &it) && !raster_measure((const uint8_t *)"", 0u, &w, &h));
}

// Where the white half is, for each way in which a photo can lie.
static void test_ways(void) {
    static const struct { uint32_t w, h, x, y; } white[9] = { { 0 }, { 16, 8, 0, 0 }, { 16, 8, 15, 0 }, { 16, 8, 15, 7 }, { 16, 8, 0, 7 }, { 8, 16, 0, 0 }, { 8, 16, 7, 0 }, { 8, 16, 7, 15 }, { 8, 16, 0, 15 } };
    for (uint8_t way = 1; way <= 8u; way++) {
        const uint8_t exif[] = { 0xFF, 0xE1, 0, 34, 'E', 'x', 'i', 'f', 0, 0, 'M', 'M', 0, '*', 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, way, 0, 0, 0, 0, 0, 0 };
        uint8_t file[sizeof jpeg + sizeof exif];
        memcpy(file, jpeg, 2u);
        memcpy(file + 2, exif, sizeof exif);
        memcpy(file + 2 + sizeof exif, jpeg + 2, sizeof jpeg - 2u);
        Raster it;
        uint32_t w, h;
        assert(raster_measure(file, sizeof file, &w, &h) && w == white[way].w && h == white[way].h);
        assert(raster_decode(file, sizeof file, &it) && it.w == w && it.h == h);
        assert(is(&it, white[way].x, white[way].y, 255, 255, 255, 255) && is(&it, w - 1u - white[way].x, h - 1u - white[way].y, 0, 0, 0, 255));
        free(it.pixels);
    }
    // Each corner knows where it came from, which two halves can't tell.
    for (uint32_t way = 1; way <= 8u; way++) {
        static const uint8_t corner[9][4] = { { 0 }, { 0, 1, 2, 3 }, { 1, 0, 3, 2 }, { 3, 2, 1, 0 }, { 2, 3, 0, 1 }, { 0, 2, 1, 3 }, { 2, 0, 3, 1 }, { 3, 1, 2, 0 }, { 1, 3, 0, 2 } };
        Raster it = { 2, 2, calloc(4u, 4u) };
        for (uint8_t i = 0; i < 4u; i++) it.pixels[i * 4u] = i;
        assert(raster_turn(&it, way));
        for (uint32_t i = 0; i < 4u; i++) assert(it.pixels[i * 4u] == corner[way][i]);
        free(it.pixels);
    }
}

static void test_sizes(void) {
    Raster it = { 4, 2, calloc(8u, 4u) };
    // The left half is red, and the right one is see-through and green, which nobody may see.
    for (uint32_t i = 0; i < 8u; i++) memcpy(it.pixels + i * 4u, i % 4u < 2u ? (uint8_t[]){ 200, 0, 0, 255 } : (uint8_t[]){ 0, 200, 0, 0 }, 4u);
    uint8_t *small = raster_cover(&it, 2, 1), *middle = raster_cover(&it, 1, 1), *same = raster_cover(&it, 4, 2), *large = raster_cover(&it, 8, 4);
    assert(!memcmp(small, (uint8_t[]){ 200, 0, 0, 255, 0, 200, 0, 0 }, 4u) && small[7] == 0u);
    assert(!memcmp(middle, (uint8_t[]){ 200, 0, 0, 128 }, 4u));
    assert(!memcmp(same, it.pixels, 8u) && same[11] == 0u);
    assert(large[3] == 255u && large[3u * 4u] == 200u && large[3u * 4u + 3u] == 191u && large[7u * 4u + 3u] == 0u);
    size_t len;
    uint8_t *png = raster_png(&it, &len);
    Raster again;
    assert(png && raster_decode(png, len, &again) && again.w == 4u && again.h == 2u && !memcmp(again.pixels, it.pixels, 32u));
    free(small); free(middle); free(same); free(large); free(png); free(again.pixels); free(it.pixels);
}

int main(void) {
    test_kinds();
    test_ways();
    test_sizes();
    printf("raster: ok\n");
    return 0;
}

// Wuffs decodes (github.com/google/wuffs). Its code can't read or write outside of what it was given, which its compiler
// has proven, and these pictures come from agents and from the web.
#include "raster.h"
#include <math.h>
#include <png.h>
#include <stdlib.h>
#include <string.h>
#include <wuffs.h>

static wuffs_base__image_decoder *decoder_for(const uint8_t *bytes, size_t len) {
    switch (wuffs_base__magic_number_guess_fourcc(wuffs_base__make_slice_u8((uint8_t *)bytes, len), true)) {
    case WUFFS_BASE__FOURCC__BMP: return wuffs_bmp__decoder__alloc_as__wuffs_base__image_decoder();
    case WUFFS_BASE__FOURCC__GIF: return wuffs_gif__decoder__alloc_as__wuffs_base__image_decoder();
    case WUFFS_BASE__FOURCC__JPEG: return wuffs_jpeg__decoder__alloc_as__wuffs_base__image_decoder();
    case WUFFS_BASE__FOURCC__NPBM: return wuffs_netpbm__decoder__alloc_as__wuffs_base__image_decoder();
    case WUFFS_BASE__FOURCC__PNG: return wuffs_png__decoder__alloc_as__wuffs_base__image_decoder();
    case WUFFS_BASE__FOURCC__WEBP: return wuffs_webp__decoder__alloc_as__wuffs_base__image_decoder();
    default: return NULL;
    }
}

// ---- Which way is up

static uint32_t number(const uint8_t *at, uint32_t bytes, bool big) {
    uint32_t n = 0u;
    for (uint32_t i = 0; i < bytes; i++) n |= (uint32_t)at[i] << 8u * (big ? bytes - 1u - i : i);
    return n;
}
static uint32_t exif_way(const uint8_t *tiff, size_t len) {
    if (len < 8u || (memcmp(tiff, "II*", 4) != 0 && memcmp(tiff, "MM\0*", 4) != 0)) return 1u;
    const bool big = tiff[0] == 'M';
    const size_t list = number(tiff + 4, 4u, big);
    if (list > len - 2u) return 1u;
    for (size_t at = list + 2u, left = number(tiff + list, 2u, big); left && at + 12u <= len; left--, at += 12u) {
        if (number(tiff + at, 2u, big) != 0x0112u) continue;
        const uint32_t way = number(tiff + at + 8u, 2u, big);
        return way >= 1u && way <= 8u ? way : 1u;
    }
    return 1u;
}
// Photos say it in a part of their own before the picture. The other kinds are upright.
static uint32_t way_of(const uint8_t *bytes, size_t len) {
    if (len < 4u || bytes[0] != 0xFFu || bytes[1] != 0xD8u) return 1u;
    for (size_t at = 2u; at + 4u <= len && bytes[at] == 0xFFu;) {
        const uint8_t part = bytes[at + 1u];
        const size_t size = number(bytes + at + 2u, 2u, true);
        if (part == 0xDAu || size < 2u || size > len - at - 2u) break;
        if (part == 0xE1u && size >= 8u && memcmp(bytes + at + 4u, "Exif\0", 6) == 0) return exif_way(bytes + at + 10u, size - 8u);
        at += 2u + size;
    }
    return 1u;
}
static bool lies_aside(uint32_t way) { return way >= 5u && way <= 8u; }

bool raster_turn(Raster *it, uint32_t way) {
    if (way <= 1u || way > 8u) return true;
    const uint32_t w = it->w, h = it->h, to_w = lies_aside(way) ? h : w, to_h = lies_aside(way) ? w : h;
    uint32_t *to = malloc((size_t)w * h * 4u);
    if (!to) return false;
    const bool from_right = way == 2u || way == 3u || way == 7u || way == 8u, from_below = way == 3u || way == 4u || way == 6u || way == 7u;
    for (uint32_t y = 0; y < to_h; y++) {
        for (uint32_t x = 0; x < to_w; x++) {
            const uint32_t fx = lies_aside(way) ? y : x, fy = lies_aside(way) ? x : y;
            memcpy(&to[(size_t)y * to_w + x], it->pixels + ((size_t)(from_below ? h - 1u - fy : fy) * w + (from_right ? w - 1u - fx : fx)) * 4u, 4u);
        }
    }
    free(it->pixels);
    *it = (Raster){ to_w, to_h, (uint8_t *)to };
    return true;
}

// ---- From a file

static bool begin(wuffs_base__image_decoder *d, wuffs_base__io_buffer *from, wuffs_base__image_config *about, uint32_t *w, uint32_t *h) {
    const wuffs_base__status read = wuffs_base__image_decoder__decode_image_config(d, about, from);
    if (!wuffs_base__status__is_ok(&read)) return false;
    *w = wuffs_base__pixel_config__width(&about->pixcfg);
    *h = wuffs_base__pixel_config__height(&about->pixcfg);
    return *w && *h && *w <= RASTER_SIDE && *h <= RASTER_SIDE && (uint64_t)*w * *h <= RASTER_PIXELS;
}

bool raster_measure(const uint8_t *bytes, size_t len, uint32_t *w, uint32_t *h) {
    wuffs_base__image_decoder *d = decoder_for(bytes, len);
    wuffs_base__io_buffer from = wuffs_base__ptr_u8__reader((uint8_t *)bytes, len, true);
    wuffs_base__image_config about;
    uint32_t wide, high;
    const bool good = d && begin(d, &from, &about, &wide, &high);
    free(d);
    if (!good) return false;
    const bool aside = lies_aside(way_of(bytes, len));
    *w = aside ? high : wide;
    *h = aside ? wide : high;
    return true;
}

static uint8_t *decode(wuffs_base__image_decoder *d, wuffs_base__io_buffer *from, uint32_t *w, uint32_t *h) {
    wuffs_base__image_config about;
    if (!begin(d, from, &about, w, h)) return NULL;
    wuffs_base__pixel_config__set(&about.pixcfg, WUFFS_BASE__PIXEL_FORMAT__RGBA_NONPREMUL, WUFFS_BASE__PIXEL_SUBSAMPLING__NONE, *w, *h);
    const size_t size = (size_t)*w * *h * 4u;
    const uint64_t room = wuffs_base__image_decoder__workbuf_len(d).max_incl;
    wuffs_base__pixel_buffer to;
    uint8_t *pixels = calloc(size, 1u), *work = malloc(room ? room : 1u);
    bool good = pixels && work;
    if (good) {
        const wuffs_base__status set = wuffs_base__pixel_buffer__set_from_slice(&to, &about.pixcfg, wuffs_base__make_slice_u8(pixels, size));
        good = wuffs_base__status__is_ok(&set);
    }
    if (good) {
        const wuffs_base__status read = wuffs_base__image_decoder__decode_frame(d, &to, from, WUFFS_BASE__PIXEL_BLEND__SRC, wuffs_base__make_slice_u8(work, room), NULL);
        good = wuffs_base__status__is_ok(&read);
    }
    free(work);
    if (good) return pixels;
    free(pixels);
    return NULL;
}
bool raster_decode(const uint8_t *bytes, size_t len, Raster *out) {
    wuffs_base__image_decoder *d = decoder_for(bytes, len);
    wuffs_base__io_buffer from = wuffs_base__ptr_u8__reader((uint8_t *)bytes, len, true);
    *out = (Raster){ 0 };
    if (d) out->pixels = decode(d, &from, &out->w, &out->h);
    free(d);
    if (!out->pixels) return false;
    if (raster_turn(out, way_of(bytes, len))) return true;
    free(out->pixels);
    return false;
}

// ---- To another size

// What of one side lies under one pixel: all of each from `from` on, but for the first and the last.
typedef struct { uint32_t from, n; float first, last, all; } Under;

// Pixels that are smaller than those of the picture mix the two next to them.
static Under under(double middle, double half, uint32_t side) {
    const double a = fmax(middle - half, 0.0), b = fmin(middle + half, (double)side);
    const uint32_t from = (uint32_t)fmin(floor(a), side - 1.0), to = (uint32_t)fmax(ceil(b), from + 1.0);
    if (to - from == 1u) return (Under){ from, 1u, 1.0f, 1.0f, 1.0f };
    return (Under){ from, to - from, (float)(from + 1.0 - a), (float)(b - (to - 1.0)), (float)(b - a) };
}
static float share(const Under *u, uint32_t i) { return i == 0u ? u->first : i + 1u == u->n ? u->last : 1.0f; }

static void add_row(const Raster *from, uint32_t y, float by, const Under *across, uint32_t w, float *sums) {
    const uint8_t *row = from->pixels + (size_t)y * from->w * 4u;
    for (uint32_t x = 0; x < w; x++) {
        const Under *u = &across[x];
        const uint8_t *at = row + (size_t)u->from * 4u;
        float sum[4] = { 0 };
        for (uint32_t i = 0; i < u->n; i++, at += 4) {
            // Colors count as much as they cover.
            const float alpha = share(u, i) * (float)at[3];
            for (uint32_t c = 0; c < 3u; c++) sum[c] += alpha * (float)at[c];
            sum[3] += alpha;
        }
        for (uint32_t c = 0; c < 4u; c++) sums[x * 4u + c] += by * sum[c];
    }
}

uint8_t *raster_cover(const Raster *from, uint32_t w, uint32_t h) {
    const double step = fmin((double)from->w / w, (double)from->h / h), half = fmax(step, 1.0) / 2.0;
    const double x0 = (from->w - w * step) / 2.0, y0 = (from->h - h * step) / 2.0;
    uint8_t *out = malloc((size_t)w * h * 4u);
    Under *across = malloc(w * sizeof *across);
    float *sums = malloc((size_t)w * 4u * sizeof *sums);
    for (uint32_t x = 0; across && x < w; x++) across[x] = under(x0 + (x + 0.5) * step, half, from->w);
    for (uint32_t y = 0; out && across && sums && y < h; y++) {
        const Under down = under(y0 + (y + 0.5) * step, half, from->h);
        memset(sums, 0, (size_t)w * 4u * sizeof *sums);
        for (uint32_t i = 0; i < down.n; i++) add_row(from, down.from + i, share(&down, i), across, w, sums);
        uint8_t *to = out + (size_t)y * w * 4u;
        for (uint32_t x = 0; x < w; x++) {
            const float *sum = sums + x * 4u, alpha = sum[3];
            for (uint32_t c = 0; c < 3u; c++) to[x * 4u + c] = alpha > 0.0f ? (uint8_t)(sum[c] / alpha + 0.5f) : 0u;
            to[x * 4u + 3u] = (uint8_t)(alpha / (down.all * across[x].all) + 0.5f);
        }
    }
    if (!across || !sums) { free(out); out = NULL; }
    free(across);
    free(sums);
    return out;
}

// ---- To a file

uint8_t *raster_png(const Raster *from, size_t *len) {
    png_image image = { .version = PNG_IMAGE_VERSION, .width = from->w, .height = from->h, .format = PNG_FORMAT_RGBA };
    png_alloc_size_t size = PNG_IMAGE_PNG_SIZE_MAX(image);
    uint8_t *out = malloc(size);
    if (out && png_image_write_to_memory(&image, out, &size, 0, from->pixels, 0, NULL)) {
        *len = size;
        uint8_t *fitting = realloc(out, size);
        return fitting ? fitting : out;
    }
    png_image_free(&image);
    free(out);
    *len = 0u;
    return NULL;
}

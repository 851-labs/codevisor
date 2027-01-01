// Decodes the pictures in files, and keeps those that other apps gave us without one. raster.c does the work. What it
// doesn't know, such as HEIC, AVIF and SVG, GdkPixbuf may: its newest version has each kind in a package of its own, and
// without that the place of the picture is empty.
#define _GNU_SOURCE
#include "pictures.h"
#include <dlfcn.h>
#include <fcntl.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define HELD_BYTES (256uLL << 20)

// ---- Pictures without a file

// Each is a file in memory, so that it can be read like any other.
typedef struct Held {
    struct Held *next;
    uint64_t id;
    size_t len;
    int file;
} Held;
static struct { pthread_mutex_t mu; Held *all; uint64_t last, bytes; } held = { .mu = PTHREAD_MUTEX_INITIALIZER };

static bool write_all(int file, const uint8_t *bytes, size_t len) {
    for (size_t at = 0u; at < len;) {
        const ssize_t n = write(file, bytes + at, len - at);
        if (n <= 0) return false;
        at += (size_t)n;
    }
    return true;
}
uint64_t picture_hold(const uint8_t *bytes, size_t len) {
    Held *h = calloc(1, sizeof *h);
    const int file = h ? memfd_create("picture", MFD_CLOEXEC) : -1;
    const bool written = file >= 0 && write_all(file, bytes, len);
    uint64_t id = 0u;
    pthread_mutex_lock(&held.mu);
    if (written && held.bytes + len <= HELD_BYTES) {
        id = ++held.last;
        *h = (Held){ .next = held.all, .id = id, .len = len, .file = file };
        held.all = h;
        held.bytes += len;
    }
    pthread_mutex_unlock(&held.mu);
    if (id) return id;
    if (file >= 0) (void)close(file);
    free(h);
    return 0u;
}
bool picture_release(uint64_t id) {
    Held *gone = NULL;
    pthread_mutex_lock(&held.mu);
    for (Held **at = &held.all; *at; at = &(*at)->next) {
        if ((*at)->id != id) continue;
        gone = *at;
        *at = gone->next;
        held.bytes -= gone->len;
        break;
    }
    pthread_mutex_unlock(&held.mu);
    if (!gone) return false;
    (void)close(gone->file);
    free(gone);
    return true;
}
int picture_held(const char *source) {
    static const char tag[] = "held:";
    if (strncmp(source, tag, sizeof tag - 1u) != 0) return -1;
    const uint64_t id = strtoull(source + sizeof tag - 1u, NULL, 10);
    int copy = -1;
    pthread_mutex_lock(&held.mu);
    const Held *h = held.all;
    while (h && h->id != id) h = h->next;
    if (h) copy = fcntl(h->file, F_DUPFD_CLOEXEC, 0);
    pthread_mutex_unlock(&held.mu);
    return copy;
}

// ---- The kinds that raster.c doesn't know

static struct {
    void *(*load)(const char *path, int w, int h, int keep, void **error);
    void *(*turn)(void *);
    int (*width)(const void *), (*height)(const void *), (*row)(const void *), (*lanes)(const void *);
    const uint8_t *(*pixels)(const void *);
    void *(*info)(const char *path, int *w, int *h);
    void (*unref)(void *);
    void (*free_error)(void *);
    const char *(*option)(const void *, const char *key);
} pixbuf;
static pthread_once_t pixbuf_once = PTHREAD_ONCE_INIT;

static void find_pixbuf(void) {
    void *lib = dlopen("libgdk_pixbuf-2.0.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return;
    *(void **)&pixbuf.turn = dlsym(lib, "gdk_pixbuf_apply_embedded_orientation");
    *(void **)&pixbuf.width = dlsym(lib, "gdk_pixbuf_get_width");
    *(void **)&pixbuf.height = dlsym(lib, "gdk_pixbuf_get_height");
    *(void **)&pixbuf.row = dlsym(lib, "gdk_pixbuf_get_rowstride");
    *(void **)&pixbuf.lanes = dlsym(lib, "gdk_pixbuf_get_n_channels");
    *(void **)&pixbuf.pixels = dlsym(lib, "gdk_pixbuf_read_pixels");
    *(void **)&pixbuf.info = dlsym(lib, "gdk_pixbuf_get_file_info");
    *(void **)&pixbuf.unref = dlsym(lib, "g_object_unref");
    *(void **)&pixbuf.free_error = dlsym(lib, "g_error_free");
    *(void **)&pixbuf.option = dlsym(lib, "gdk_pixbuf_get_option");
    if (pixbuf.turn && pixbuf.width && pixbuf.height && pixbuf.row && pixbuf.lanes && pixbuf.pixels && pixbuf.info && pixbuf.unref && pixbuf.free_error && pixbuf.option)
        *(void **)&pixbuf.load = dlsym(lib, "gdk_pixbuf_new_from_file_at_scale");
}

static bool rare_info(const char *path, int *wide, int *high) {
    (void)pthread_once(&pixbuf_once, find_pixbuf);
    *wide = *high = 0;
    return pixbuf.load && pixbuf.info(path, wide, high) && *wide > 0 && *high > 0;
}
static void *rare_load(const char *path, double wide, double high) {
    void *error = NULL, *image = pixbuf.load(path, (int)fmax(1.0, ceil(wide)), (int)fmax(1.0, ceil(high)), 1, &error);
    if (!image && error) pixbuf.free_error(error);
    return image;
}
// At least as large as `w` by `h`, if it is, whichever way it lies.
static bool rare_decode(const char *path, uint32_t w, uint32_t h, Raster *out) {
    int wide, high;
    if (!rare_info(path, &wide, &high)) return false;
    const double by = fmin(1.0, fmax(fmax((double)w / wide, (double)h / high), fmax((double)w / high, (double)h / wide)));
    void *lying = rare_load(path, wide * by, high * by), *image = lying ? pixbuf.turn(lying) : NULL;
    if (lying) pixbuf.unref(lying);
    if (!image) return false;
    const int lanes = pixbuf.lanes(image), row = pixbuf.row(image);
    const uint8_t *from = pixbuf.pixels(image);
    *out = (Raster){ (uint32_t)pixbuf.width(image), (uint32_t)pixbuf.height(image), NULL };
    if (from && (lanes == 3 || lanes == 4)) out->pixels = malloc((size_t)out->w * out->h * 4u);
    for (uint32_t i = 0; out->pixels && i < out->w * out->h; i++) {
        memcpy(out->pixels + i * 4u, from + (size_t)(i / out->w) * (size_t)row + (size_t)(i % out->w) * (size_t)lanes, (size_t)lanes);
        if (lanes == 3) out->pixels[i * 4u + 3u] = 255u;
    }
    pixbuf.unref(image);
    return out->pixels != NULL;
}
static bool rare_size(const char *path, uint32_t *w, uint32_t *h) {
    int wide, high;
    if (!rare_info(path, &wide, &high)) return false;
    void *image = rare_load(path, 16.0, 16.0);
    const char *way = image ? pixbuf.option(image, "orientation") : NULL;
    const bool aside = way && *way >= '5' && *way <= '8';
    *w = (uint32_t)(aside ? high : wide);
    *h = (uint32_t)(aside ? wide : high);
    if (image) pixbuf.unref(image);
    return true;
}

// ---- All of them

// Its first `most` bytes at the most, or NULL. A file can become shorter while it is read, so it isn't mapped.
static uint8_t *read_file(const char *path, size_t most, size_t *len) {
    const int file = open(path, O_RDONLY | O_CLOEXEC);
    struct stat info;
    const bool usable = file >= 0 && fstat(file, &info) == 0 && S_ISREG(info.st_mode) && info.st_size > 0 && info.st_size <= RASTER_BYTES;
    *len = usable ? ((size_t)info.st_size < most ? (size_t)info.st_size : most) : 0u;
    uint8_t *out = *len ? malloc(*len) : NULL;
    for (size_t at = 0u; out && at < *len;) {
        const ssize_t n = pread(file, out + at, *len - at, (off_t)at);
        if (n > 0) { at += (size_t)n; continue; }
        free(out);
        out = NULL;
    }
    if (file >= 0) (void)close(file);
    return out;
}
// Large enough to cover `w` by `h` well.
static bool decode_file(const char *path, uint32_t w, uint32_t h, Raster *out) {
    size_t len;
    uint8_t *bytes = read_file(path, SIZE_MAX, &len);
    const bool known = bytes && raster_decode(bytes, len, out);
    free(bytes);
    return known || rare_decode(path, w, h, out);
}

bool picture_read(const char *path, Raster *out) { return decode_file(path, RASTER_SIDE, RASTER_SIDE, out); }

uint8_t *picture_cover(const char *source, uint32_t w, uint32_t h) {
    static const char tag[] = "file:";
    char held_path[32];
    const bool named = strncmp(source, tag, sizeof tag - 1u) == 0;
    const int file = named ? -1 : picture_held(source);
    if (!named && file < 0) return NULL;
    (void)snprintf(held_path, sizeof held_path, "/proc/self/fd/%d", file);
    Raster whole;
    uint8_t *out = NULL;
    if (decode_file(named ? source + sizeof tag - 1u : held_path, w, h, &whole)) {
        out = raster_cover(&whole, w, h);
        free(whole.pixels);
    }
    if (file >= 0) (void)close(file);
    return out;
}

bool picture_size(const char *path, uint32_t *w, uint32_t *h) {
    // Most say it at once. Photos can have a small copy of themselves before it.
    for (size_t most = 64u << 10; most; most = most == SIZE_MAX ? 0u : SIZE_MAX) {
        size_t len;
        uint8_t *bytes = read_file(path, most, &len);
        const bool known = bytes && raster_measure(bytes, len, w, h);
        free(bytes);
        if (known) return true;
    }
    return rare_size(path, w, h);
}

uint8_t *picture_png(const char *path, uint32_t side, size_t *len) {
    static const uint8_t mark[] = { 0x89, 'P', 'N', 'G' };
    uint8_t *bytes = read_file(path, SIZE_MAX, len);
    if (bytes && *len > sizeof mark && memcmp(bytes, mark, sizeof mark) == 0) return bytes;
    free(bytes);
    *len = 0u;
    Raster whole;
    if (!decode_file(path, side, side, &whole)) return NULL;
    const double by = fmin(1.0, (double)side / fmax(whole.w, whole.h));
    Raster small = { (uint32_t)fmax(1.0, round(whole.w * by)), (uint32_t)fmax(1.0, round(whole.h * by)), NULL };
    if (by < 1.0) small.pixels = raster_cover(&whole, small.w, small.h);
    uint8_t *out = raster_png(small.pixels ? &small : &whole, len);
    free(small.pixels);
    free(whole.pixels);
    return out;
}

bool is_picture_name(const char *name) {
    static const char *const endings[] = { "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "jxl", "ico", "svg", "ppm", "tga" };
    const char *dot = strrchr(name, '.');
    for (size_t i = 0; dot && i < sizeof endings / sizeof *endings; i++) if (strcasecmp(dot + 1, endings[i]) == 0) return true;
    return false;
}

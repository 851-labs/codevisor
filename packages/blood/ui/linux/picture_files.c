// Decodes the pictures in files, and keeps those that other apps gave us without one. GdkPixbuf does the work. Every GTK
// desktop has it, and without it the place of a picture is empty.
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

// ---- GdkPixbuf

static struct {
    void *(*load)(const char *path, int w, int h, int keep, void **error);
    void *(*turn)(void *);
    int (*width)(const void *), (*height)(const void *), (*row)(const void *), (*lanes)(const void *);
    const uint8_t *(*pixels)(const void *);
    void *(*info)(const char *path, int *w, int *h);
    void (*unref)(void *);
    void (*free_error)(void *), (*free)(void *);
    const char *(*option)(const void *, const char *key);
    char *(*name)(const void *info);
    int (*save)(void *, char **out, size_t *len, const char *type, char **keys, char **values, void **error);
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
    *(void **)&pixbuf.free = dlsym(lib, "g_free");
    *(void **)&pixbuf.option = dlsym(lib, "gdk_pixbuf_get_option");
    *(void **)&pixbuf.name = dlsym(lib, "gdk_pixbuf_format_get_name");
    *(void **)&pixbuf.save = dlsym(lib, "gdk_pixbuf_save_to_bufferv");
    if (pixbuf.turn && pixbuf.width && pixbuf.height && pixbuf.row && pixbuf.lanes && pixbuf.pixels && pixbuf.info && pixbuf.unref && pixbuf.free_error
        && pixbuf.free && pixbuf.option && pixbuf.name && pixbuf.save)
        *(void **)&pixbuf.load = dlsym(lib, "gdk_pixbuf_new_from_file_at_scale");
}

// Fills `w` by `h` with the middle of `image`, as straight RGBA.
static void cover_with(const void *image, uint8_t *out, uint32_t w, uint32_t h) {
    const int iw = pixbuf.width(image), ih = pixbuf.height(image), row = pixbuf.row(image), lanes = pixbuf.lanes(image);
    const uint8_t *from = pixbuf.pixels(image);
    const double fit = fmax((double)w / iw, (double)h / ih), x0 = (iw - w / fit) / 2.0, y0 = (ih - h / fit) / 2.0;
    for (uint32_t y = 0; y < h; y++) {
        const double sy = fmin(fmax(y0 + (y + 0.5) / fit - 0.5, 0.0), ih - 1.0);
        const int ya = (int)sy, yb = ya + 1 < ih ? ya + 1 : ya;
        for (uint32_t x = 0; x < w; x++) {
            const double sx = fmin(fmax(x0 + (x + 0.5) / fit - 0.5, 0.0), iw - 1.0), fx = sx - (int)sx, fy = sy - ya;
            const int xa = (int)sx, xb = xa + 1 < iw ? xa + 1 : xa;
            uint8_t *to = out + ((size_t)y * w + x) * 4u;
            to[3] = 255u;
            for (int c = 0; c < lanes; c++) {
                const double top = from[(size_t)ya * row + xa * lanes + c] * (1.0 - fx) + from[(size_t)ya * row + xb * lanes + c] * fx;
                const double low = from[(size_t)yb * row + xa * lanes + c] * (1.0 - fx) + from[(size_t)yb * row + xb * lanes + c] * fx;
                to[c] = (uint8_t)lround(top * (1.0 - fy) + low * fy);
            }
        }
    }
}

static void *info_of(const char *path, int *wide, int *high) {
    (void)pthread_once(&pixbuf_once, find_pixbuf);
    *wide = *high = 0;
    void *info = pixbuf.load ? pixbuf.info(path, wide, high) : NULL;
    return *wide > 0 && *high > 0 ? info : NULL;
}
static void *load(const char *path, double wide, double high) {
    void *error = NULL, *image = pixbuf.load(path, (int)fmax(1.0, ceil(wide)), (int)fmax(1.0, ceil(high)), 1, &error);
    if (!image && error) pixbuf.free_error(error);
    return image;
}
static void *turned(void *image) {
    void *other = image ? pixbuf.turn(image) : NULL;
    if (other) pixbuf.unref(image);
    return other ? other : image;
}

static uint8_t *decode_file(const char *path, uint32_t w, uint32_t h) {
    int wide, high;
    if (!info_of(path, &wide, &high)) return NULL;
    // The file may count its sides before the picture is turned, so it has to cover either way.
    const double by = fmin(1.0, fmax(fmax((double)w / wide, (double)h / high), fmax((double)w / high, (double)h / wide)));
    void *image = turned(load(path, wide * by, high * by));
    if (!image) return NULL;
    uint8_t *out = pixbuf.lanes(image) >= 3 && pixbuf.lanes(image) <= 4 && pixbuf.pixels(image) ? malloc((size_t)w * h * 4u) : NULL;
    if (out) cover_with(image, out, w, h);
    pixbuf.unref(image);
    return out;
}
uint8_t *picture_cover(const char *source, uint32_t w, uint32_t h) {
    if (strncmp(source, "file:", 5u) == 0) return decode_file(source + 5, w, h);
    const int file = picture_held(source);
    if (file < 0) return NULL;
    char path[32];
    (void)snprintf(path, sizeof path, "/proc/self/fd/%d", file);
    uint8_t *out = decode_file(path, w, h);
    (void)close(file);
    return out;
}
bool picture_size(const char *path, uint32_t *w, uint32_t *h) {
    int wide, high;
    void *info = info_of(path, &wide, &high);
    if (!info) return false;
    // Only photos lie on their side, and a small copy knows that too.
    char *name = pixbuf.name(info);
    void *image = name && (!strcmp(name, "jpeg") || !strcmp(name, "tiff")) ? load(path, 16.0, 16.0) : NULL;
    const char *way = image ? pixbuf.option(image, "orientation") : NULL;
    const bool aside = way && *way >= '5' && *way <= '8';
    *w = (uint32_t)(aside ? high : wide);
    *h = (uint32_t)(aside ? wide : high);
    if (image) pixbuf.unref(image);
    pixbuf.free(name);
    return true;
}

static uint8_t *read_png(const char *path, size_t *len) {
    static const uint8_t mark[] = { 0x89, 'P', 'N', 'G' };
    const int file = open(path, O_RDONLY | O_CLOEXEC);
    struct stat info;
    uint8_t head[sizeof mark], *out = NULL;
    const bool png = file >= 0 && fstat(file, &info) == 0 && S_ISREG(info.st_mode) && pread(file, head, sizeof head, 0) == (ssize_t)sizeof head && memcmp(head, mark, sizeof mark) == 0;
    if (png) out = malloc((size_t)info.st_size);
    *len = out ? (size_t)info.st_size : 0u;
    for (size_t at = 0u; out && at < *len;) {
        const ssize_t n = pread(file, out + at, *len - at, (off_t)at);
        if (n > 0) { at += (size_t)n; continue; }
        free(out);
        out = NULL;
    }
    if (file >= 0) (void)close(file);
    return out;
}
uint8_t *picture_png(const char *path, uint32_t side, size_t *len) {
    uint8_t *out = read_png(path, len);
    int wide, high;
    if (out || !info_of(path, &wide, &high)) return out;
    const double by = fmin(1.0, (double)side / fmax(wide, high));
    void *image = turned(load(path, wide * by, high * by)), *error = NULL;
    char *made = NULL;
    *len = 0u;
    if (image && pixbuf.save(image, &made, len, "png", NULL, NULL, &error) && (out = malloc(*len))) memcpy(out, made, *len);
    if (error) pixbuf.free_error(error);
    if (image) pixbuf.unref(image);
    pixbuf.free(made);
    return out;
}

bool is_picture_name(const char *name) {
    static const char *const endings[] = { "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "jxl", "ico", "svg", "ppm", "tga" };
    const char *dot = strrchr(name, '.');
    for (size_t i = 0; dot && i < sizeof endings / sizeof *endings; i++) if (strcasecmp(dot + 1, endings[i]) == 0) return true;
    return false;
}

#define _GNU_SOURCE
#include "../../../../packages/blood/ui/linux/raster.h"
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { LONGEST_SIDE = 2048, PATIENCE_MS = 15000, WITH_NOTES = 0x01, AS_RGBA = 0x10, FORM_HOOKS = 64, SCRIPTS = 15 };

static struct {
    void (*begin)(void);
    void *(*open)(const char *path, const char *password);
    int (*count)(void *document);
    void *(*page)(void *document, int index);
    float (*width)(void *page), (*height)(void *page);
    void *(*bitmap)(int width, int height, int format, void *pixels, int stride);
    void (*draw)(void *bitmap, void *page, int x, int y, int width, int height, int turn, int flags);
    void *(*form)(void *document, void *hooks);
    void (*draw_form)(void *form, void *bitmap, void *page, int x, int y, int width, int height, int turn, int flags);
} reader;
static pthread_once_t once = PTHREAD_ONCE_INIT;

static void load(void) {
    static const char name[] = "libpdfium.so";
    char path[PATH_MAX];
    const ssize_t size = readlink("/proc/self/exe", path, sizeof path - sizeof name);
    if (size <= 0) return;
    path[size] = 0;
    strcpy(strrchr(path, '/') + 1, name);
    void *lib = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!lib) return;
    const struct { const char *name; void *to; } wanted[] = {
        { "FPDF_LoadDocument", &reader.open }, { "FPDF_GetPageCount", &reader.count }, { "FPDF_LoadPage", &reader.page },
        { "FPDF_GetPageWidthF", &reader.width }, { "FPDF_GetPageHeightF", &reader.height }, { "FPDFBitmap_CreateEx", &reader.bitmap },
        { "FPDF_RenderPageBitmap", &reader.draw }, { "FPDFDOC_InitFormFillEnvironment", &reader.form }, { "FPDF_FFLDraw", &reader.draw_form },
        { "FPDF_InitLibrary", &reader.begin },
    };
    for (size_t i = 0; i < sizeof wanted / sizeof *wanted; i++) {
        void *found = dlsym(lib, wanted[i].name);
        if (!found) return;
        memcpy(wanted[i].to, &found, sizeof found);
    }
}
static int nothing(void) { return 0; }
static void draw_answers(void *document, void *bitmap, void *page, int width, int height) {
    struct { int version; int (*hooks[FORM_HOOKS])(void); } info = { .version = 1 };
    for (int i = 0; i < FORM_HOOKS; i++) info.hooks[i] = i == SCRIPTS ? NULL : nothing;
    void *form = reader.form(document, &info);
    if (form) reader.draw_form(form, bitmap, page, 0, 0, width, height, 0, WITH_NOTES | AS_RGBA);
}
static bool write_all(int file, const void *bytes, size_t size) {
    for (size_t at = 0; at < size;) {
        const ssize_t n = write(file, (const char *)bytes + at, size - at);
        if (n <= 0 && errno != EINTR) return false;
        if (n > 0) at += (size_t)n;
    }
    return true;
}
static uint32_t draw(const char *path, uint64_t number, int out) {
    reader.begin();
    void *document = reader.open(path, NULL);
    const int count = document ? reader.count(document) : 0;
    if (count <= 0 || number < 1 || number > (uint64_t)count) return 0;
    void *page = reader.page(document, (int)number - 1);
    const float wide = page ? reader.width(page) : 0, high = page ? reader.height(page) : 0;
    if (!(wide > 0) || !(high > 0)) return 0;
    const float scale = LONGEST_SIDE / fmaxf(wide, high);
    Raster to = { .w = (uint32_t)fmaxf(1, roundf(wide * scale)), .h = (uint32_t)fmaxf(1, roundf(high * scale)) };
    const size_t size = (size_t)to.w * to.h * 4;
    to.pixels = malloc(size);
    void *bitmap = to.pixels ? reader.bitmap((int)to.w, (int)to.h, 4, to.pixels, (int)to.w * 4) : NULL;
    if (!bitmap) return 0;
    memset(to.pixels, 255, size);
    reader.draw(bitmap, page, 0, 0, (int)to.w, (int)to.h, 0, WITH_NOTES | AS_RGBA);
    draw_answers(document, bitmap, page, (int)to.w, (int)to.h);
    size_t length = 0;
    const uint8_t *png = raster_png(&to, &length);
    return png && write_all(out, png, length) ? (uint32_t)count : 0;
}

static int64_t now_ms(void) {
    struct timespec at;
    clock_gettime(CLOCK_MONOTONIC, &at);
    return at.tv_sec * 1000 + at.tv_nsec / 1000000;
}
static uint32_t count_from(int pipe) {
    uint32_t count = 0;
    struct pollfd on = { .fd = pipe, .events = POLLIN };
    for (const int64_t until = now_ms() + PATIENCE_MS; now_ms() < until;) {
        const int ready = poll(&on, 1, (int)(until - now_ms()));
        if (ready < 0 && errno == EINTR) continue;
        return ready > 0 && read(pipe, &count, sizeof count) == sizeof count ? count : 0;
    }
    return 0;
}
static char *text_of(const uint8_t *bytes, uint64_t size) { return size && !memchr(bytes, 0, size) ? strndup((const char *)bytes, size) : NULL; }

uint64_t cv_markup_pdf(const uint8_t *path, uint64_t length, uint64_t number, const uint8_t *out, uint64_t size) {
    pthread_once(&once, load);
    char *from = text_of(path, length), *to = text_of(out, size);
    FILE *file = reader.begin && from && to ? fopen(to, "wxe") : NULL;
    int ends[2] = { -1, -1 };
    uint32_t count = 0;
    if (file && pipe2(ends, O_CLOEXEC) == 0) {
        const pid_t child = fork();
        if (child == 0) {
            for (int s = 1; s < NSIG; s++) signal(s, SIG_DFL);
            count = draw(from, number, fileno(file));
            (void)write_all(ends[1], &count, sizeof count);
            _exit(0);
        }
        close(ends[1]);
        if (child > 0) {
            count = count_from(ends[0]);
            kill(child, SIGKILL);
            while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
        }
        close(ends[0]);
    }
    if (file) fclose(file);
    if (file && !count) unlink(to);
    free(to);
    free(from);
    return count;
}

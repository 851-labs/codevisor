#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct { UINT32 version; void *debug; BOOL no_worker, no_external_codecs; } Startup;
typedef struct { float x, y; } Point;
typedef struct { ULONG_PTR token; void *image, *graphics; UINT w, h; BYTE *frame; } Drawing;
extern int WINAPI GdiplusStartup(ULONG_PTR *, const Startup *, void *);
extern void WINAPI GdiplusShutdown(ULONG_PTR);
extern int WINAPI GdipLoadImageFromFile(const WCHAR *, void **);
extern int WINAPI GdipDisposeImage(void *);
extern int WINAPI GdipGetImageWidth(void *, UINT *);
extern int WINAPI GdipGetImageHeight(void *, UINT *);
extern int WINAPI GdipGetImageGraphicsContext(void *, void **);
extern int WINAPI GdipDeleteGraphics(void *);
extern int WINAPI GdipSetSmoothingMode(void *, int);
extern int WINAPI GdipCreatePen1(UINT32, float, int, void **);
extern int WINAPI GdipSetPenLineCap197819(void *, int, int, int);
extern int WINAPI GdipSetPenLineJoin(void *, int);
extern int WINAPI GdipDeletePen(void *);
extern int WINAPI GdipDrawLines(void *, void *, const Point *, int);
extern int WINAPI GdipSaveImageToFile(void *, const WCHAR *, const GUID *, const void *);

static WCHAR *path(const uint8_t *bytes, uint64_t count) {
    if (!count || count > 131072 || memchr(bytes, 0, count)) return NULL;
    WCHAR *s = calloc(count + 1, sizeof *s);
    if (!s || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)bytes, (int)count, s, (int)count)) {
        free(s);
        return NULL;
    }
    return s;
}
void cv_markup_close(uint64_t handle) {
    Drawing *d = (Drawing *)(uintptr_t)handle;
    if (!d) return;
    if (d->graphics) GdipDeleteGraphics(d->graphics);
    if (d->image) GdipDisposeImage(d->image);
    if (d->token) GdiplusShutdown(d->token);
    free(d->frame);
    free(d);
}
uint64_t cv_markup_open(const uint8_t *bytes, uint64_t count) {
    WCHAR *s = path(bytes, count);
    if (!s) return 0;
    Drawing *d = calloc(1, sizeof *d);
    Startup input = {.version = 1, .no_external_codecs = TRUE};
    int failed = !d || GdiplusStartup(&d->token, &input, NULL) ||
        GdipLoadImageFromFile(s, &d->image) || GdipGetImageWidth(d->image, &d->w) ||
        GdipGetImageHeight(d->image, &d->h) || d->w > 16384 || d->h > 16384 || d->w * d->h > 32000000 ||
        GdipGetImageGraphicsContext(d->image, &d->graphics);
    free(s);
    if (failed) { cv_markup_close((uintptr_t)d); return 0; }
    GdipSetSmoothingMode(d->graphics, 4);
    return (uintptr_t)d;
}
void cv_markup_draw(uint64_t handle, uint32_t rgb, float width, const float *xy, uint64_t count) {
    Drawing *d = (Drawing *)(uintptr_t)handle;
    if (count < 4 || count % 2 || count > INT_MAX) return;
    Point *p = calloc(count / 2, sizeof *p);
    if (!p) return;
    for (uint64_t i = 0; i < count / 2; ++i) p[i] = (Point){xy[2*i] * d->w, xy[2*i+1] * d->h};
    void *pen = NULL;
    if (!GdipCreatePen1(0xff000000u | rgb, width * min(d->w, d->h), 2, &pen)) {
        GdipSetPenLineCap197819(pen, 2, 2, 2);
        GdipSetPenLineJoin(pen, 2);
        GdipDrawLines(d->graphics, pen, p, (int)(count/2));
        GdipDeletePen(pen);
    }
    free(p);
}
uint64_t cv_markup_save(uint64_t handle, const uint8_t *bytes, uint64_t count) {
    static const GUID png = {0x557cf406,0x1a04,0x11d3,{0x9a,0x73,0x00,0x00,0xf8,0x1e,0xf3,0x2e}};
    Drawing *d = (Drawing *)(uintptr_t)handle;
    WCHAR *s = path(bytes, count);
    if (!s) return 0;
    if (d->graphics) GdipDeleteGraphics(d->graphics);
    d->graphics = NULL;
    int ok = !GdipSaveImageToFile(d->image, s, &png, NULL);
    free(s);
    return ok;
}

extern int WINAPI GdipBitmapGetPixel(void *, int, int, UINT32 *);

uint32_t cv_markup_pixel(uint64_t handle, uint64_t x, uint64_t y) {
    Drawing *d = (Drawing *)(uintptr_t)handle;
    UINT32 color = 0;
    if (!d || x >= d->w || y >= d->h || GdipBitmapGetPixel(d->image, (int)x, (int)y, &color)) return 0;
    return color;
}

uint64_t cv_markup_width(uint64_t handle) {
    return ((Drawing *)(uintptr_t)handle)->w;
}

uint64_t cv_markup_height(uint64_t handle) {
    return ((Drawing *)(uintptr_t)handle)->h;
}

extern int WINAPI GdipCreateBitmapFromScan0(int, int, int, int, BYTE *, void **);

uint64_t cv_markup_frame(uint64_t w, uint64_t h, const uint8_t *bgra, uint64_t len) {
    if (!bgra || !w || !h || w > 8192 || h > 8192 || len != w * h * 4) return 0;
    Drawing *d = calloc(1, sizeof *d);
    Startup input = {.version = 1, .no_external_codecs = TRUE};
    if (!d) return 0;
    d->frame = malloc(len);
    if (!d->frame) { free(d); return 0; }
    CopyMemory(d->frame, bgra, len);
    const int pixel_format_32bpp_rgb = 0x22009;
    if (GdiplusStartup(&d->token, &input, NULL) ||
        GdipCreateBitmapFromScan0((int)w, (int)h, (int)w * 4, pixel_format_32bpp_rgb, d->frame, &d->image)) {
        cv_markup_close((uintptr_t)d);
        return 0;
    }
    d->w = (unsigned)w;
    d->h = (unsigned)h;
    return (uintptr_t)d;
}


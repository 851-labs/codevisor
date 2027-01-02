#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <limits.h>
#include <objidl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct { UINT32 version; void *debug; BOOL no_worker, no_external_codecs; } Startup;
typedef struct { INT x, y, w, h; } Area;
typedef struct { UINT w, h; INT stride, format; void *first; UINT_PTR reserved; } Locked;
typedef struct { ULONG_PTR token; IStream *read_by_image; void *image; UINT w, h; } Picture;
extern IStream *WINAPI SHCreateMemStream(const BYTE *, UINT);
extern int WINAPI GdiplusStartup(ULONG_PTR *, const Startup *, void *);
extern void WINAPI GdiplusShutdown(ULONG_PTR);
extern int WINAPI GdipCreateBitmapFromStream(IStream *, void **);
extern int WINAPI GdipDisposeImage(void *);
extern int WINAPI GdipGetImageWidth(void *, UINT *);
extern int WINAPI GdipGetImageHeight(void *, UINT *);
extern int WINAPI GdipBitmapLockBits(void *, const Area *, UINT, int, Locked *);
extern int WINAPI GdipBitmapUnlockBits(void *, Locked *);

void cv_pixels_close(uint64_t handle) {
    Picture *it = (Picture *)(uintptr_t)handle;
    if (it->image) GdipDisposeImage(it->image);
    if (it->read_by_image) IStream_Release(it->read_by_image);
    if (it->token) GdiplusShutdown(it->token);
    free(it);
}
uint64_t cv_pixels_open(const uint8_t *bytes, uint64_t count) {
    Picture *it = count && count <= INT_MAX ? calloc(1, sizeof *it) : NULL;
    if (!it) return 0;
    const Startup input = {.version = 1, .no_external_codecs = TRUE};
    it->read_by_image = SHCreateMemStream(bytes, (UINT)count);
    if (!it->read_by_image || GdiplusStartup(&it->token, &input, NULL) || GdipCreateBitmapFromStream(it->read_by_image, &it->image) ||
        GdipGetImageWidth(it->image, &it->w) || GdipGetImageHeight(it->image, &it->h)) {
        cv_pixels_close((uintptr_t)it);
        return 0;
    }
    return (uintptr_t)it;
}
uint64_t cv_pixels_width(uint64_t handle) { return ((const Picture *)(uintptr_t)handle)->w; }
uint64_t cv_pixels_height(uint64_t handle) { return ((const Picture *)(uintptr_t)handle)->h; }
uint64_t cv_pixels_copy(uint64_t handle, uint8_t *out, uint64_t count) {
    Picture *it = (Picture *)(uintptr_t)handle;
    if (count != (uint64_t)it->w * it->h * 4) return 0;
    const UINT to_read = 1;
    const int argb = 0x26200a;
    const Area all = {0, 0, (INT)it->w, (INT)it->h};
    Locked bits = {0};
    if (GdipBitmapLockBits(it->image, &all, to_read, argb, &bits)) return 0;
    for (UINT y = 0; y < it->h; ++y) {
        const BYTE *from = (const BYTE *)bits.first + (ptrdiff_t)y * bits.stride;
        for (UINT x = 0; x < it->w; ++x, from += 4, out += 4) {
            out[0] = from[2];
            out[1] = from[1];
            out[2] = from[0];
            out[3] = from[3];
        }
    }
    GdipBitmapUnlockBits(it->image, &bits);
    return 1;
}

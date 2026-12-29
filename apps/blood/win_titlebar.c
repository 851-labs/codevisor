#include <stdint.h>

#ifdef _WIN32
#include <math.h>
#include <windows.h>

extern void *ui_win_hwnd_for_host(uint64_t host);
extern uint32_t blood_win_set_titlebar(void *hwnd, float height, uint32_t flags,
                                       const float *rects, uint32_t count);

enum { FLOATS_PER_RECT = 4, MAX_TITLEBAR_RECTS = 256 };

static int valid_exclusions(const float *rects, uint64_t length) {
    if (length > MAX_TITLEBAR_RECTS * FLOATS_PER_RECT || length % FLOATS_PER_RECT) return 0;
    if (length && !rects) return 0;

    for (uint64_t i = 0; i < length; i += FLOATS_PER_RECT) {
        const float *r = rects + i;
        if (!isfinite(r[0]) || !isfinite(r[1]) || !isfinite(r[2]) || !isfinite(r[3])) return 0;
        if (r[2] < 0 || r[3] < 0) return 0;
    }
    return 1;
}
#endif

uint64_t codevisor_caption_visible(uint64_t host) {
#ifdef _WIN32
    HWND hwnd = host ? ui_win_hwnd_for_host(host) : NULL;
    return hwnd && (GetWindowLongPtrW(hwnd, GWL_STYLE) & WS_THICKFRAME) != 0;
#else
    (void)host;
    return 0;
#endif
}

uint64_t codevisor_titlebar(uint64_t host, float height, const float *rects, uint64_t length) {
#ifdef _WIN32
    if (!host || !isfinite(height) || height < 0 || height > 16384) return 0;
    if (!valid_exclusions(rects, length)) return 0;

    void *hwnd = ui_win_hwnd_for_host(host);
    if (!hwnd) return 0;
    uint32_t count = (uint32_t)(length / FLOATS_PER_RECT);
    return blood_win_set_titlebar(hwnd, height, 0, rects, count) == 1;
#else
    (void)host;
    (void)height;
    (void)rects;
    (void)length;
    return 0;
#endif
}

#include <math.h>
#include <stdint.h>
#include <string.h>

#ifdef NDEBUG
#undef NDEBUG
#endif
#include <assert.h>

uint64_t codevisor_titlebar(uint64_t host, float height, const float *rects, uint64_t length);

#ifdef _WIN32
static const uint64_t live_host = UINT64_C(0x100000007);
static int window;
static unsigned writes;
static float expected_height;
static float expected_rects[1024];
static uint32_t expected_count;
static uint32_t result = 1;

void *ui_win_hwnd_for_host(uint64_t host) {
    assert(host != 0);
    return host == live_host ? &window : NULL;
}

uint32_t blood_win_set_titlebar(void *hwnd, float height, uint32_t flags,
                                const float *rects, uint32_t count) {
    assert(hwnd == &window && flags == 0);
    assert(height == expected_height && count == expected_count);
    if (count) {
        assert(rects && memcmp(rects, expected_rects, count * 4 * sizeof(float)) == 0);
    }
    writes++;
    return result;
}

static void check_update(float height, const float *rects, uint32_t count) {
    expected_height = height;
    if (count) memcpy(expected_rects, rects, count * 4 * sizeof(float));
    expected_count = count;
    unsigned before = writes;
    assert(codevisor_titlebar(live_host, height, rects, count * 4) == result);
    assert(writes == before + 1);
}

static void check_rejections(void) {
    float rects[1028] = {0};
    unsigned before = writes;
    assert(codevisor_titlebar(0, 52, NULL, 0) == 0);
    assert(codevisor_titlebar(live_host + 1, 52, NULL, 0) == 0);
    assert(codevisor_titlebar(live_host, 52, NULL, 4) == 0);
    assert(codevisor_titlebar(live_host, 52, rects, 7) == 0);
    assert(codevisor_titlebar(live_host, 52, rects, 1028) == 0);
    assert(codevisor_titlebar(live_host, 52, rects, UINT64_C(1) << 34) == 0);

    const float invalid[] = {NAN, INFINITY, -INFINITY, -1, 16385};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); i++) {
        assert(codevisor_titlebar(live_host, invalid[i], NULL, 0) == 0);
    }
    for (int i = 4; i < 8; i++) {
        rects[i] = NAN;
        assert(codevisor_titlebar(live_host, 52, rects, 8) == 0);
        rects[i] = INFINITY;
        assert(codevisor_titlebar(live_host, 52, rects, 8) == 0);
        rects[i] = 0;
    }
    rects[1022] = -1;
    assert(codevisor_titlebar(live_host, 52, rects, 1024) == 0);
    rects[1022] = 0;
    rects[1023] = -1;
    assert(codevisor_titlebar(live_host, 52, rects, 1024) == 0);
    assert(writes == before);
}
#endif

int main(void) {
#ifdef _WIN32
    float rects[1024] = {-2, 8, 56, 36, 225, 7, 38, 38};
    rects[1020] = 480;
    rects[1021] = -2;
    rects[1022] = 16;
    rects[1023] = 24;
    check_update(52, rects, 2);
    check_update(16384, rects, 256);
    check_rejections();
    check_update(52, NULL, 0);
    check_update(0, rects, 0);
    result = 0;
    check_update(52, rects, 1);
#else
    assert(codevisor_titlebar(7, 52, NULL, 0) == 0);
#endif
    return 0;
}

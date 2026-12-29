#include <stdint.h>

void codevisor_interrupt_reader(void) {}

#if defined(_WIN32)
#include <windows.h>

uint64_t codevisor_dark_appearance(void) {
    DWORD light = 1;
    DWORD size = sizeof(light);
    LSTATUS status = RegGetValueW(HKEY_CURRENT_USER,
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"AppsUseLightTheme", RRF_RT_REG_DWORD, NULL, &light, &size);
    return status == ERROR_SUCCESS && light == 0;
}
#else
#include <stdlib.h>
#include <string.h>

uint64_t codevisor_dark_appearance(void) {
    const char *name = getenv("GTK_THEME");
    if (!name) return 0;
    const char *variant = strrchr(name, ':');
    return variant ? strcmp(variant, ":dark") == 0 : strstr(name, "-dark") != NULL;
}
#endif

uint64_t codevisor_window_visible(uint64_t host) {
    return host != 0;
}

uint64_t codevisor_metal_source(uint8_t *output, uint64_t capacity) {
    (void)output;
    (void)capacity;
    return 0;
}

uint64_t codevisor_reduce_transparency(void) {
#if defined(_WIN32)
    DWORD enabled = 1;
    DWORD size = sizeof(enabled);
    LSTATUS status = RegGetValueW(HKEY_CURRENT_USER,
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"EnableTransparency", RRF_RT_REG_DWORD, NULL, &enabled, &size);
    return status == ERROR_SUCCESS && enabled == 0;
#else
    return 0;
#endif
}

uint64_t codevisor_reduce_motion(void) {
#if defined(_WIN32)
    BOOL enabled = TRUE;
    return SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &enabled, 0) && !enabled;
#else
    return 0;
#endif
}

uint64_t codevisor_pointer_in_band(uint64_t host, float height) {
    (void)host;
    (void)height;
    return 0;
}

float codevisor_backing_scale(uint64_t host) {
    (void)host;
    return 1;
}

uint64_t codevisor_folder_icon(uint8_t *pixels, uint64_t length) {
    (void)pixels;
    (void)length;
    return 0;
}

uint64_t codevisor_image_fitting(void) {
    return 0;
}

uint64_t codevisor_fit_image(const uint8_t *rgba, uint64_t bytes, uint64_t width, uint64_t height,
                            uint64_t w, uint64_t h, uint64_t rgb, uint8_t *out, uint64_t capacity) {
    (void)rgba;
    (void)bytes;
    (void)width;
    (void)height;
    (void)w;
    (void)h;
    (void)rgb;
    (void)out;
    (void)capacity;
    return 0;
}

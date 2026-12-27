#include <stdint.h>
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

float codevisor_backing_scale(uint64_t host) {
    (void)host;
    return 1;
}

uint64_t codevisor_folder_icon(uint8_t *pixels, uint64_t length) {
    (void)pixels;
    (void)length;
    return 0;
}

uint64_t codevisor_symbol_icon(const uint8_t *name, uint64_t count, float points, uint64_t weight,
                               uint64_t size, uint64_t scale, uint8_t *rgba, uint64_t length) {
    (void)name;
    (void)count;
    (void)points;
    (void)weight;
    (void)size;
    (void)scale;
    (void)rgba;
    (void)length;
    return 0;
}

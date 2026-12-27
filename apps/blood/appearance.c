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

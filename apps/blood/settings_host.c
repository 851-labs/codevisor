#include <stdint.h>

uint64_t codevisor_menu_bar(uint64_t host, uint64_t enabled) {
    (void)host;
    (void)enabled;
    return 0;
}

uint64_t codevisor_settings_intent(uint64_t host) {
    (void)host;
    return 0;
}

void codevisor_configure_menu(uint64_t host, const uint8_t *path, uint64_t length) {
    (void)host;
    (void)path;
    (void)length;
}

void codevisor_release_menu(uint64_t host) {
    (void)host;
}

void codevisor_focus_after_settings(uint64_t host, uint64_t panel) {
    (void)host;
    (void)panel;
}

uint64_t codevisor_open_permission(uint64_t which) {
    (void)which;
    return 0;
}

uint64_t codevisor_confirm_exit(uint64_t host, uint64_t reason) {
    (void)host;
    (void)reason;
    return 0;
}

uint64_t codevisor_blood_sidebar(uint64_t host, float x, float y, const uint8_t *data, uint64_t length) {
    (void)host;
    (void)x;
    (void)y;
    (void)data;
    (void)length;
    return 0;
}

void codevisor_panel_help(uint64_t host, uint64_t slot, const float *area, uint64_t count,
                          const uint8_t *data, uint64_t length) {
    (void)host;
    (void)slot;
    (void)area;
    (void)count;
    (void)data;
    (void)length;
}

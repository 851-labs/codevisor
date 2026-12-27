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

void codevisor_configure_menu(uint64_t host) {
    (void)host;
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

uint64_t codevisor_confirm_exit(uint64_t working) {
    (void)working;
    return 0;
}

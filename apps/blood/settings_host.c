#include <stdint.h>

uint64_t codevisor_cloud_begin(uint64_t host, uint64_t serial, uint64_t provider, const uint8_t *link, uint64_t length) {
    (void)host;
    (void)serial;
    (void)provider;
    (void)link;
    (void)length;
    return 0;
}

uint64_t codevisor_cloud_poll(uint64_t serial, uint8_t *out, uint64_t capacity) {
    (void)serial;
    (void)out;
    (void)capacity;
    return 1;
}

void codevisor_cloud_cancel(uint64_t serial) {
    (void)serial;
}

uint64_t codevisor_device_reset(uint64_t choice) {
    (void)choice;
    return 0;
}

uint64_t codevisor_login_item(uint64_t requested) {
    (void)requested;
    return 0;
}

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

void codevisor_reopen_main(uint64_t host) {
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

uint64_t codevisor_notice_status(void) { return 0; }
void codevisor_notice_authorize(void) {}
uint64_t codevisor_notice_sounds(uint64_t operation, uint64_t index, uint8_t *out, uint64_t length) {
    (void)operation; (void)index; (void)out; (void)length;
    return 0;
}
uint64_t codevisor_notice_preview(uint64_t sound) { (void)sound; return 0; }
uint64_t codevisor_notice_result(void) { return 0; }
uint64_t codevisor_notice_test(uint64_t sound) { (void)sound; return 0; }
uint64_t codevisor_notice_post(const uint8_t *key, uint64_t length, const uint8_t *title,
                               uint64_t size, uint64_t action, uint64_t sound) {
    (void)key; (void)length; (void)title; (void)size; (void)action; (void)sound;
    return 0;
}
void codevisor_notice_clear(const uint8_t *key, uint64_t length) { (void)key; (void)length; }
uint64_t codevisor_notice_click(uint8_t *dst, uint64_t size) { (void)dst; (void)size; return 0; }

uint64_t codevisor_voice_preview(uint64_t command, const uint8_t *bytes, uint64_t length) {
    (void)command; (void)bytes; (void)length;
    return 0;
}

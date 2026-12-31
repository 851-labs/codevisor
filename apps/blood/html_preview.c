#include <stdint.h>

uint64_t codevisor_prepare_html(const uint8_t *input, uint64_t length, uint8_t *out, uint64_t capacity) { return 0; }
uint64_t codevisor_html_available(void) { return 0; }
void codevisor_html_stop(uint64_t host, uint64_t slot) {}
uint64_t codevisor_html_begin(uint64_t host, uint64_t slot, uint64_t revision, const uint8_t *raw, uint64_t length) { return 0; }
uint64_t codevisor_html_place(uint64_t host, uint64_t slot, uint64_t revision, const float *geometry, uint64_t count, uint64_t visible) { return 0; }
uint64_t codevisor_plugin_place(uint64_t host, uint64_t visit, const uint8_t *launch, uint64_t length, const float *geometry, uint64_t count, uint64_t dark) { return 0; }
uint64_t codevisor_plugin_event(uint64_t host, uint64_t visit, uint8_t *data, uint64_t length) { return 0; }
void codevisor_plugin_park(uint64_t host, uint64_t visit) {}
void codevisor_plugin_drop(uint64_t host, uint64_t visit) {}
void codevisor_plugin_stop(uint64_t host) {}
uint64_t codevisor_browser_place(uint64_t host, uint64_t visit, const uint8_t *origin, uint64_t length, const float *geometry, uint64_t count, uint64_t visible) { return 0; }
uint64_t codevisor_browser_closed(uint64_t host) { return 0; }
void codevisor_browser_park(uint64_t host, uint64_t visit) {}
void codevisor_browser_drop(uint64_t host, uint64_t visit) {}
void codevisor_browser_stop(uint64_t host) {}

uint64_t codevisor_video_available(void) { return 0; }
uint64_t codevisor_video_begin(uint64_t host, uint64_t visit, uint64_t size, uint64_t format) { return 0; }
uint64_t codevisor_video_feed(uint64_t host, uint64_t visit, uint64_t offset, const uint8_t *bytes, uint64_t length) { return 0; }
uint64_t codevisor_video_place(uint64_t host, uint64_t visit, const float *geometry, uint64_t count) { return 0; }
void codevisor_video_stop(uint64_t host) {}

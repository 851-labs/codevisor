#include <stdint.h>
#include <stddef.h>

void web_prepare(void) {}
int32_t web_start(void) { return 0; }
uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *proxy, size_t size) { return 0; }
void web_release(uint64_t view) {}
void web_action(uint32_t slot, int32_t action, const uint8_t *url, size_t length) {}
uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity) { return 0; }
void web_stop(void) {}
uint64_t web_pixels(uint32_t slot, uint8_t *out, size_t capacity, uint32_t *width, uint32_t *height, double *scale) {
    return 0;
}
int32_t web_attach(uint64_t host, uint32_t slot, uint64_t view) { return 0; }
int32_t web_transfer(uint32_t slot, uint64_t from, uint64_t to) { return 0; }

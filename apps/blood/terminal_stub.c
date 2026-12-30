#include <stdint.h>

uint64_t codevisor_console_available(void) { return 0; }
uint64_t codevisor_console_place(uint64_t host, uint64_t visit, const float *geometry, uint64_t length, uint64_t mode) { return 0; }
uint64_t codevisor_console_take(uint64_t host, uint64_t visit, uint8_t *out, uint64_t capacity) { return 0; }
uint64_t codevisor_console_feed(uint64_t host, uint64_t visit, const uint8_t *bytes, uint64_t length) { return 0; }
void codevisor_console_park(uint64_t host, uint64_t visit) {}
void codevisor_console_drop(uint64_t host, uint64_t visit) {}
void codevisor_console_stop(uint64_t host) {}

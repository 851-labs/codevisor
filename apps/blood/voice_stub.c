#include <stdint.h>

uint64_t codevisor_call_controls(uint64_t host, uint64_t generation) { return 0; }
uint64_t codevisor_call_start(uint64_t host, uint64_t generation, const uint8_t *name, uint64_t name_len, const uint8_t *avatar, uint64_t avatar_len) { return 0; }
uint64_t codevisor_call_poll(uint64_t host, uint64_t generation, uint8_t *out, uint64_t size) { return 0; }
uint64_t codevisor_call_answer(uint64_t host, uint64_t generation, const uint8_t *data, uint64_t size) { return 0; }
uint64_t codevisor_call_mute(uint64_t host, uint64_t generation, uint64_t muted) { return 0; }
void codevisor_call_stop(uint64_t host, uint64_t generation) {}

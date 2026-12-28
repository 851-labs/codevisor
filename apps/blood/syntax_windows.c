#include <stdint.h>

uint64_t codevisor_prepare_syntax(uint64_t fence, const uint8_t *name, uint64_t length) { return 0; }
uint64_t codevisor_source_ink(const uint8_t *name, uint64_t length, const uint8_t *source,
                              uint64_t bytes, uint32_t *out, uint64_t words) { return UINT64_MAX; }
uint64_t codevisor_fence_ink(const uint8_t *label, uint64_t length, const uint8_t *source,
                             uint64_t bytes, uint32_t *out, uint64_t words) { return UINT64_MAX; }

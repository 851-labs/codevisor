#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

uint64_t codevisor_syntax_supported(const uint8_t *name, uint64_t length);
uint64_t codevisor_fence_supported(const uint8_t *label, uint64_t length);
uint64_t codevisor_fence_ink(const uint8_t *label, uint64_t length,
                             const uint8_t *source, uint64_t bytes,
                             uint32_t *out, uint64_t words);
uint64_t codevisor_source_ink(const uint8_t *name, uint64_t length,
                              const uint8_t *source, uint64_t bytes,
                              uint32_t *out, uint64_t words);

#ifdef __cplusplus
}
#endif

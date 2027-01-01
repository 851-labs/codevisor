#include <stdint.h>

uint64_t cv_mac_host_call(uint64_t op, uint64_t ticket, const uint8_t *input, uint64_t count,
                          uint8_t *output, uint64_t capacity) {
    (void)op; (void)ticket; (void)input; (void)count; (void)output; (void)capacity;
    return 0;
}

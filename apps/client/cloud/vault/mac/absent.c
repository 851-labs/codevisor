#include <stdint.h>

int64_t cv_cloud_item_read(const uint8_t *scope, uint64_t n, const uint8_t *name, uint64_t m,
                           uint8_t *out, uint64_t capacity) {
    return -2;
}
int32_t cv_cloud_item_write(const uint8_t *scope, uint64_t n, const uint8_t *name, uint64_t m,
                            const uint8_t *bytes, uint64_t count, int32_t remove) {
    return -2;
}

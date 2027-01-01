#include <stdint.h>
typedef uint64_t (*Channel)(uint64_t, uint64_t, const uint8_t *, uint64_t, uint8_t *, uint64_t);
static Channel channel;
static void load_once(void);
uint64_t cv_channel_call(uint64_t handle, uint64_t op, const uint8_t *in, uint64_t n, uint8_t *out, uint64_t len) {
    load_once();
    return channel ? channel(handle, op, in, n, out, len) : 0;
}

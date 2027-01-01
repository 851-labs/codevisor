#include <stdint.h>

uint64_t codevisor_https_open(uint64_t limit) { return 0; }
void codevisor_https_close(uint64_t handle) {}
void codevisor_https_stay_local(uint64_t handle) {}
void codevisor_https_stay_put(uint64_t handle) {}
uint64_t codevisor_https_status(uint64_t handle) { return 0; }
uint64_t codevisor_https_body_length(uint64_t handle) { return 0; }
uint64_t codevisor_https_body(uint64_t handle, uint8_t *out, uint64_t count) { return 0; }
int32_t codevisor_https_header(uint64_t handle, const uint8_t *data, uint64_t count) { return -1; }
int32_t codevisor_https_send(uint64_t handle, const uint8_t *url, uint64_t n, const uint8_t *method,
                             uint64_t m, const uint8_t *body, uint64_t count, uint64_t timeout) { return -1; }
uint64_t codevisor_https_answer_header(uint64_t handle, const uint8_t *name, uint64_t n, uint8_t *out, uint64_t cap) {
    return 0;
}

int32_t codevisor_dial_open(const uint8_t *address, uint64_t length, int32_t local, uint64_t timeout) {
    return -1;
}

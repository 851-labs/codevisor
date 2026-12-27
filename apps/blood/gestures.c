#include <stdint.h>

uint64_t codevisor_gestures_begin(uint64_t host, uint64_t revision) {
    (void)host;
    (void)revision;
    return 0;
}

uint64_t codevisor_gestures_next(uint64_t host, uint64_t revision, float *sample, uint64_t length) {
    (void)host;
    (void)revision;
    (void)sample;
    (void)length;
    return 0;
}

void codevisor_gestures_stop(uint64_t host) {
    (void)host;
}

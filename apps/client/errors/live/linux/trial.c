#include <stdint.h>
#include <unistd.h>

enum { CRASH = 4, HANG = 5, LONGER_THAN_A_HANG = 7 };

__attribute__((noinline)) void cv_trial_break(uint8_t kind) {
    if (kind == CRASH) *(volatile int *)(uintptr_t)8 = 1;
    if (kind == HANG) for (unsigned left = LONGER_THAN_A_HANG; left;) left = sleep(left);
}

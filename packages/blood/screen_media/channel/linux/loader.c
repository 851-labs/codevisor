#define _POSIX_C_SOURCE 200809L
#include <unistd.h>
#define LIBRARY "libscreen_channel.so"
static int executable(char *path, size_t cap) {
    ssize_t n = readlink("/proc/self/exe", path, cap);
    if (n <= 0 || (size_t)n >= cap) return 0;
    path[n] = 0;
    return 1;
}
#include "unix.h"

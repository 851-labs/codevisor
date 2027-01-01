#include <mach-o/dyld.h>
#define LIBRARY "libscreen_channel.dylib"
static int executable(char *path, uint32_t cap) { return !_NSGetExecutablePath(path, &cap); }
#include "unix.h"

#include <stdint.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>
#include <pthread.h>
#include <string.h>

typedef uint64_t (*Host)(uint64_t, uint64_t, const uint8_t *, uint64_t, uint8_t *, uint64_t);
static Host host;

static void load_host(void) {
    char path[4096];
    uint32_t size = sizeof path;
    if (_NSGetExecutablePath(path, &size)) return;
    char *file = strrchr(path, '/');
    const char name[] = "libCodevisorMacHost.dylib";
    if (!file || file - path + 1 + sizeof name > sizeof path) return;
    memcpy(file + 1, name, sizeof name);
    void *lib = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (lib) host = (Host)dlsym(lib, "cv_mac_bridge_v1");
}

// The window has the real one. A program without a window, such as a test, has no links to open.
__attribute__((weak)) uint64_t ui_take_open_url(uint8_t *output, uint64_t capacity) {
    (void)output;
    (void)capacity;
    return 0;
}

uint64_t cv_mac_host_call(uint64_t op, uint64_t ticket, const uint8_t *input, uint64_t count,
                          uint8_t *output, uint64_t capacity) {
    if (op == 8) return ui_take_open_url(output, capacity);
    static pthread_once_t once = PTHREAD_ONCE_INIT;
    pthread_once(&once, load_host);
    return host ? host(op, ticket, input, count, output, capacity) : 0;
}

#include "entry.h"
#include <dlfcn.h>
#include <pthread.h>
#include <string.h>
static void load(void) {
    char path[4096];
    if (!executable(path, sizeof path)) return;
    char *file = strrchr(path, '/');
    if (!file || file - path + 1 + sizeof LIBRARY > sizeof path) return;
    memcpy(file + 1, LIBRARY, sizeof LIBRARY);
    void *lib = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (lib) channel = (Channel)dlsym(lib, "cv_media_v1");
}
static void load_once(void) {
    static pthread_once_t once = PTHREAD_ONCE_INIT;
    pthread_once(&once, load);
}

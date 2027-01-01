#ifndef __APPLE__
#define _POSIX_C_SOURCE 200809L
#endif
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

uint64_t cv_project_store(const uint8_t *folder, uint64_t len, const uint8_t *name, uint64_t n,
                          const uint8_t *data, uint64_t size) {
    if (!len || len > 32768 || !n || n > 128 || memchr(folder, 0, len) || memchr(name, '/', n)) return 0;
    char *dir = strndup((const char *)folder, len);
    char *path = malloc(len + n + 2), *temp = malloc(len + n + 10);
    int ok = 0, fd = -1, parent = -1;
    if (!dir || !path || !temp) goto done;
    parent = open(dir, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (parent < 0) goto done;
    snprintf(path, len + n + 2, "%s/%.*s", dir, (int)n, name);
    snprintf(temp, len + n + 10, "%s.XXXXXX", path);
    fd = mkstemp(temp);
    if (fd < 0) goto done;
    while (size) {
        ssize_t wrote = write(fd, data, size);
        if (wrote < 0 && errno == EINTR) continue;
        if (wrote <= 0) goto discard;
        data += wrote;
        size -= wrote;
    }
    if (fsync(fd) || rename(temp, path)) goto discard;
    if (fsync(parent)) goto done;
#ifdef __APPLE__
    if (fcntl(fd, F_FULLFSYNC) < 0) goto done;
#endif
    ok = 1;
    goto done;
discard:
    unlink(temp);
done:
    if (fd >= 0) close(fd);
    if (parent >= 0) close(parent);
    free(temp);
    free(path);
    free(dir);
    return ok;
}

#define _POSIX_C_SOURCE 200809L
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct { int64_t frames; int rate, channels, format, sections, seekable; } SoundInfo;
enum { INVALID = 0, DONE, LONG, EMPTY, IO, EXISTS, UNAVAILABLE };

uint64_t cv_sound_convert(const uint8_t *input, uint64_t n, const uint8_t *dest, uint64_t m) {
    if (!n || !m || n > 32768 || m > 32768 || memchr(input, 0, n) || memchr(dest, 0, m)) return INVALID;
    void *lib = dlopen("libsndfile.so.1", RTLD_LOCAL | RTLD_NOW);
    if (!lib) return UNAVAILABLE;
    void *(*read_file)(const char *, int, SoundInfo *) = dlsym(lib, "sf_open");
    void *(*write_file)(int, int, SoundInfo *, int) = dlsym(lib, "sf_open_fd");
    int64_t (*read_frames)(void *, short *, int64_t) = dlsym(lib, "sf_readf_short");
    int64_t (*write_frames)(void *, const short *, int64_t) = dlsym(lib, "sf_writef_short");
    int (*close_file)(void *) = dlsym(lib, "sf_close");
    char *source = strndup((const char *)input, n), *path = strndup((const char *)dest, m);
    void *file = NULL;
    int result = UNAVAILABLE;
    short *samples = NULL;
    if (!source || !path || !read_file || !write_file || !read_frames || !write_frames || !close_file) goto done;
    SoundInfo info = {0};
    result = INVALID;
    file = read_file(source, 0x10, &info);
    if (!file || info.channels < 1 || info.channels > 2 || info.rate <= 0 || info.rate > 192000) goto done;
    if (info.frames <= 0) { result = EMPTY; goto done; }
    if (info.frames > 5 * info.rate) { result = LONG; goto done; }
    samples = malloc(sizeof(short) * info.frames * info.channels);
    if (!samples || read_frames(file, samples, info.frames) != info.frames) goto done;
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd < 0) { result = errno == EEXIST ? EXISTS : IO; goto done; }
    SoundInfo out = {.format = 0x180002, .rate = info.rate, .channels = info.channels};
    void *copy = write_file(fd, 0x20, &out, 0);
    result = IO;
    if (copy) {
        int64_t written = write_frames(copy, samples, info.frames);
        if (!close_file(copy) && written == info.frames) result = DONE;
    }
    if (close(fd)) result = IO;
    if (result != DONE) unlink(path);
done:
    if (file) close_file(file);
    free(source);
    free(path);
    free(samples);
    dlclose(lib);
    return result;
}
uint64_t cv_sound_permission(uint64_t action) { (void)action; return 4; }
void cv_sound_removed(const uint8_t *path, uint64_t n) { (void)path; (void)n; }

uint64_t cv_disk_access(uint64_t action) { (void)action; return 4; }

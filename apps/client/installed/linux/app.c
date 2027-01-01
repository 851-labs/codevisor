#define _GNU_SOURCE
#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int64_t installed_build(void) {
    char path[PATH_MAX];
    const ssize_t length = readlink("/proc/self/exe", path, sizeof path);
    if (length <= 0 || (size_t)length == sizeof path) return 0;
    path[length] = 0;
    char *name = strrchr(path, '/') + 1;
    if ((size_t)(path + sizeof path - name) < sizeof "build") return 0;
    memcpy(name, "build", sizeof "build");
    FILE *file = fopen(path, "re");
    if (!file) return 0;
    long long build = 0;
    if (fscanf(file, "%18lld", &build) != 1) build = 0;
    fclose(file);
    return build;
}
int64_t installed_claim(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_is_on(const uint8_t *name, size_t length) { (void)name; (void)length; return 0; }
int64_t installed_is_own(int64_t process) { (void)process; return 0; }
void installed_start_agent(const uint8_t *name, size_t length) { (void)name; (void)length; }
int64_t installed_agent_answer(void) { return 0; }
int64_t installed_look_at_data(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_has_window(void) { return 1; }
void installed_crash_quietly(const uint8_t *path, size_t length) { (void)path; (void)length; }
void installed_crash_as_usual(void) {}
void installed_quit_without_asking(void) {}

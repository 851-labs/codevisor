#define _GNU_SOURCE
#include "server.h"

#include <stddef.h>
#include <stdint.h>

static bool own_version(char folder[static PATH_MAX]) {
    if (!program_of(getpid(), folder)) return false;
    for (int level = 0; level < 2; level++) {
        char *end = strrchr(folder, '/');
        if (!end || end == folder) return false;
        *end = 0;
    }
    return true;
}

int64_t installed_build(void) {
    char folder[PATH_MAX];
    return own_version(folder) ? build_in(folder) : 0;
}

int64_t installed_is_own(int64_t process) {
    char folder[PATH_MAX], program[PATH_MAX];
    if (process <= 1 || process > INT_MAX || !own_version(folder) || !program_of((pid_t)process, program)) return 0;
    const size_t length = strlen(folder);
    return strncmp(program, folder, length) == 0 && program[length] == '/';
}

int64_t installed_claim(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
size_t installed_info(const uint8_t *name, size_t length, uint8_t *out, size_t room) {
    (void)name; (void)length; (void)out; (void)room;
    return 0;
}
int64_t installed_can_replace(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_has_window(void) { return 1; }
void installed_crash_quietly(const uint8_t *path, size_t length) { (void)path; (void)length; }
void installed_crash_as_usual(void) {}
void installed_quit_without_asking(void) {}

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
    char path[PATH_MAX], text[4096], quoted[64];
    if (length > sizeof quoted - 3 || !own_version(path) || strlen(path) + sizeof "/BUILD.json" > sizeof path) return 0;
    strcat(path, "/BUILD.json");
    FILE *file = fopen(path, "re");
    if (!file) return 0;
    text[fread(text, 1, sizeof text - 1, file)] = 0;
    fclose(file);
    snprintf(quoted, sizeof quoted, "\"%.*s\"", (int)length, (const char *)name);
    const char *at = strstr(text, quoted);
    if (!at) return 0;
    at += strlen(quoted);
    at += strspn(at, " \t\r\n:");
    if (*at++ != '"') return 0;
    const size_t size = strcspn(at, "\"\\");
    if (at[size] != '"' || size > room) return 0;
    memcpy(out, at, size);
    return size;
}
int64_t installed_can_replace(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_run_as_admin(const uint8_t *command, size_t length, const uint8_t *words, size_t count, uint8_t *out, size_t room) {
    (void)command; (void)length; (void)words; (void)count; (void)out; (void)room;
    return 2;
}
int64_t installed_lacks_mark(const uint8_t *path, size_t length) { (void)path; (void)length; return 0; }
int64_t installed_has_window(void) { return 1; }
int64_t installed_server_work(void) { return 0; }
void installed_crash_quietly(const uint8_t *path, size_t length) { (void)path; (void)length; }
void installed_crash_as_usual(void) {}
void installed_quit_without_asking(void) {}

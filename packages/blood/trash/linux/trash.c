// The Trash as the desktops share it: https://specifications.freedesktop.org/trash-spec. What lies on the disk of the home
// folder goes to the person's own, and anything else to the one at the top of its disk, since only a rename is safe there.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

enum { TRIES = 10000 };

static bool is_own_folder(const char *path) {
    struct stat info;
    return lstat(path, &info) == 0 && S_ISDIR(info.st_mode) && info.st_uid == getuid();
}
static bool make_folder(const char *path) { return mkdir(path, 0700) == 0 || (errno == EEXIST && is_own_folder(path)); }
// Like `mkdir -p`. The folders above may belong to anyone.
static bool make_folders(char *path) {
    for (char *c = path + 1; *c; c++) {
        if (*c != '/') continue;
        *c = 0;
        const bool there = mkdir(path, 0700) == 0 || errno == EEXIST;
        *c = '/';
        if (!there) return false;
    }
    return make_folder(path);
}
static bool home_trash(char out[static PATH_MAX]) {
    const char *data = getenv("XDG_DATA_HOME"), *home = getenv("HOME");
    int n = -1;
    if (data && *data == '/') n = snprintf(out, PATH_MAX, "%s/Trash", data);
    else if (home && *home == '/') n = snprintf(out, PATH_MAX, "%s/.local/share/Trash", home);
    return n > 0 && n < PATH_MAX && make_folders(out);
}
// The highest folder on the disk that `path` lies on. Only folders are compared: in a container a file can say another disk.
static bool top_of_disk(const char *path, char out[static PATH_MAX]) {
    struct stat own, above;
    if (snprintf(out, PATH_MAX, "%s", path) >= PATH_MAX) return false;
    for (bool first = true;; first = false) {
        char *slash = strrchr(out, '/');
        const size_t length = (size_t)(slash - out);
        char shorter[PATH_MAX];
        memcpy(shorter, out, length);
        strcpy(shorter + length, length ? "" : "/");
        if (stat(shorter, first ? &own : &above) != 0) return false;
        if (!first && above.st_dev != own.st_dev) return true;
        strcpy(out, shorter);
        if (!length) return true;
    }
}
// `/disk/.Trash/UID` if an administrator made it as the specification wants it, and `/disk/.Trash-UID` otherwise.
static bool disk_trash(const char *top, char out[static PATH_MAX]) {
    const char *root = strcmp(top, "/") ? top : "";
    struct stat info;
    int n = snprintf(out, PATH_MAX, "%s/.Trash", root);
    if (n < PATH_MAX && lstat(out, &info) == 0 && S_ISDIR(info.st_mode) && info.st_mode & S_ISVTX) {
        n = snprintf(out, PATH_MAX, "%s/.Trash/%u", root, (unsigned)getuid());
        if (n < PATH_MAX && make_folder(out)) return true;
    }
    n = snprintf(out, PATH_MAX, "%s/.Trash-%u", root, (unsigned)getuid());
    return n < PATH_MAX && make_folder(out);
}
static bool write_note(int file, const char *path) {
    char when[32];
    const time_t now = time(NULL);
    struct tm day;
    if (!localtime_r(&now, &day) || !strftime(when, sizeof when, "%Y-%m-%dT%H:%M:%S", &day)) return false;
    FILE *out = fdopen(file, "w");
    if (!out) { close(file); return false; }
    fputs("[Trash Info]\nPath=", out);
    for (const unsigned char *c = (const unsigned char *)path; *c; c++) {
        const bool plain = (*c >= '0' && *c <= '9') || (*c >= 'A' && *c <= 'Z') || (*c >= 'a' && *c <= 'z') || strchr("/-_.~", *c);
        if (plain) fputc(*c, out); else fprintf(out, "%%%02X", *c);
    }
    fprintf(out, "\nDeletionDate=%s\n", when);
    const bool good = !ferror(out);
    return fclose(out) == 0 && good;
}
// The note keeps the name, so a disk that can't refuse to replace loses nothing either.
static bool move_to(const char *path, const char *target) {
    if (renameat2(AT_FDCWD, path, AT_FDCWD, target, RENAME_NOREPLACE) == 0) return true;
    struct stat there;
    return (errno == EINVAL || errno == ENOSYS) && lstat(target, &there) != 0 && rename(path, target) == 0;
}
static bool move_into(const char *trash, const char *path, const char *noted) {
    char folder[PATH_MAX], note[PATH_MAX], target[PATH_MAX];
    for (int i = 0; i < 2; i++) {
        if (snprintf(folder, PATH_MAX, "%s/%s", trash, i ? "info" : "files") >= PATH_MAX || !make_folder(folder)) return false;
    }
    const char *name = strrchr(path, '/') + 1;
    for (int n = 1; n < TRIES; n++) {
        char suffix[16] = "";
        if (n > 1) snprintf(suffix, sizeof suffix, ".%d", n);
        if (snprintf(note, PATH_MAX, "%s/info/%s%s.trashinfo", trash, name, suffix) >= PATH_MAX) return false;
        if (snprintf(target, PATH_MAX, "%s/files/%s%s", trash, name, suffix) >= PATH_MAX) return false;
        // The note reserves the name for both.
        const int file = open(note, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
        if (file < 0 && errno == EEXIST) continue;
        if (file < 0) return false;
        if (write_note(file, noted) && move_to(path, target)) return true;
        const int why = errno;
        unlink(note);
        if (why != EEXIST) return false;
    }
    return false;
}
uint64_t blood_trash_put(const uint8_t *bytes, uint64_t length) {
    char path[PATH_MAX], trash[PATH_MAX], top[PATH_MAX];
    if (length < 2u || length >= sizeof path || bytes[0] != '/') return 0;
    memcpy(path, bytes, length);
    path[length] = 0;
    while (length > 1u && path[length - 1u] == '/') path[--length] = 0;
    struct stat item;
    if (length < 2u || lstat(path, &item) != 0) return 0;
    if (home_trash(trash) && move_into(trash, path, path)) return 1;
    // Mostly because it lies on another disk, where a rename doesn't reach.
    if (!top_of_disk(path, top) || !disk_trash(top, trash)) return 0;
    // In the Trash of a disk the place is told from its top, because the disk can be somewhere else next time.
    return move_into(trash, path, path + (strcmp(top, "/") ? strlen(top) + 1u : 1u));
}

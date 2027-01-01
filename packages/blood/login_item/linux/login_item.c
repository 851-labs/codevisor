// Whether the desktop opens the app when the person logs in: a file in the folder from which every desktop starts
// programs then. The numbers are those of `status_of` in ../login_item.blood.
#define _GNU_SOURCE
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

enum { UNAVAILABLE = 0, OFF = 1, ON = 2 };
#define NAME "dev.codevisor.Codevisor"
// The command is that of the package. It starts the newest version, also after the app has updated itself, and with
// TryExec nothing happens once the package is gone.
static const char entry[] = "[Desktop Entry]\nType=Application\nName=Codevisor\nExec=codevisor-app\nTryExec=codevisor-app\nIcon=" NAME "\nX-GNOME-Autostart-enabled=true\n";

// An installed version has its build beside its programs. One that a developer built has none.
static bool is_app(void) {
    char path[PATH_MAX];
    const ssize_t length = readlink("/proc/self/exe", path, sizeof path - sizeof "BUILD.json");
    if (length <= 0) return false;
    path[length] = 0;
    for (int level = 0; level < 2; level++) {
        char *end = strrchr(path, '/');
        if (!end) return false;
        *end = 0;
    }
    return access(strcat(path, "/BUILD.json"), R_OK) == 0;
}
static bool folder_of(char out[static PATH_MAX]) {
    const char *own = getenv("XDG_CONFIG_HOME"), *home = getenv("HOME");
    const bool has_own = own && *own == '/';
    if (!has_own && (!home || *home != '/')) return false;
    const int length = snprintf(out, PATH_MAX, "%s%s/autostart", has_own ? own : home, has_own ? "" : "/.config");
    return length > 0 && length < PATH_MAX - 64;
}

// The settings of some desktops keep the file and write into it that it doesn't count.
static bool counts(const char *path) {
    char line[512];
    FILE *file = fopen(path, "re");
    if (!file) return false;
    bool on = true;
    while (fgets(line, sizeof line, file)) {
        line[strcspn(line, "\r\n")] = 0;
        if (!strcmp(line, "Hidden=true") || !strcmp(line, "X-GNOME-Autostart-enabled=false")) on = false;
    }
    (void)fclose(file);
    return on;
}
static bool make_folder(char *path) {
    for (char *at = path + 1; (at = strchr(at, '/')); *at++ = '/') {
        *at = 0;
        (void)mkdir(path, 0700);
    }
    struct stat is;
    (void)mkdir(path, 0700);
    return stat(path, &is) == 0 && S_ISDIR(is.st_mode);
}
// In one step, so that no half of it is ever there.
static void write_entry(const char *path) {
    char fresh[PATH_MAX + 16];
    (void)snprintf(fresh, sizeof fresh, "%s.XXXXXX", path);
    const int file = mkostemp(fresh, O_CLOEXEC);
    if (file < 0) return;
    const bool good = write(file, entry, sizeof entry - 1u) == (ssize_t)(sizeof entry - 1u) && fchmod(file, 0644) == 0;
    if (close(file) || !good || rename(fresh, path)) (void)unlink(fresh);
}

static bool path_of(char out[static PATH_MAX], bool make) {
    if (!is_app() || !folder_of(out) || (make && !make_folder(out))) return false;
    (void)strcat(out, "/" NAME ".desktop");
    return true;
}
uint64_t login_item_status(void) {
    char path[PATH_MAX];
    if (!path_of(path, false)) return UNAVAILABLE;
    return counts(path) ? ON : OFF;
}
// What it is afterwards says whether that worked.
uint64_t login_item_set(bool on) {
    char path[PATH_MAX];
    if (!path_of(path, on)) return login_item_status();
    if (on) write_entry(path); else (void)unlink(path);
    return login_item_status();
}
void login_item_show_settings(void) {}

#define _GNU_SOURCE
#include <dlfcn.h>
#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

enum Data { Missing, Whole, Damaged, Unreadable };

static constexpr int READ_ONLY = 1, OK = 0, CORRUPT = 11, NOT_A_DATABASE = 26, ROW = 100;
static constexpr int PATIENCE_MS = 2000;

struct Sqlite {
    int (*open_v2)(const char *, void **, int, const char *);
    int (*busy_timeout)(void *, int);
    int (*prepare_v2)(void *, const char *, int, void **, const char **);
    int (*step)(void *);
    const unsigned char *(*column_text)(void *, int);
    int (*finalize)(void *);
    int (*close)(void *);
};

static bool load(struct Sqlite *sqlite) {
    static const char *const names[] = {
        "sqlite3_open_v2", "sqlite3_busy_timeout", "sqlite3_prepare_v2", "sqlite3_step",
        "sqlite3_column_text", "sqlite3_finalize", "sqlite3_close",
    };
    void *functions[sizeof names / sizeof *names];
    static_assert(sizeof functions == sizeof *sqlite);
    void *library = dlopen("libsqlite3.so.0", RTLD_LOCAL | RTLD_NOW);
    if (!library) return false;
    for (size_t i = 0; i < sizeof names / sizeof *names; i++)
        if (!(functions[i] = dlsym(library, names[i]))) return false;
    memcpy(sqlite, functions, sizeof functions);
    return true;
}

static enum Data answer_for(int code) {
    return (code & 0xff) == CORRUPT || (code & 0xff) == NOT_A_DATABASE ? Damaged : Unreadable;
}

static enum Data read_all(const struct Sqlite *sqlite, void *database) {
    void *check = nullptr;
    int code = sqlite->prepare_v2(database, "PRAGMA quick_check(1)", -1, &check, nullptr);
    if (code == OK) code = sqlite->step(check);
    enum Data data = answer_for(code);
    if (code == ROW) {
        const char *said = (const char *)sqlite->column_text(check, 0);
        data = said && strcmp(said, "ok") == 0 ? Whole : Damaged;
    }
    sqlite->finalize(check);
    return data;
}

int64_t installed_look_at_data(const uint8_t *name, size_t length) {
    char path[PATH_MAX];
    if (length >= sizeof path) return Unreadable;
    memcpy(path, name, length);
    path[length] = 0;
    if (access(path, F_OK) != 0) return Missing;
    struct Sqlite sqlite;
    if (!load(&sqlite)) return Unreadable;
    void *database = nullptr;
    const int code = sqlite.open_v2(path, &database, READ_ONLY, nullptr);
    if (code == OK) sqlite.busy_timeout(database, PATIENCE_MS);
    const enum Data data = code == OK ? read_all(&sqlite, database) : answer_for(code);
    sqlite.close(database);
    return data;
}

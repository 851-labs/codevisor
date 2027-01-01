#define WIN32_LEAN_AND_MEAN
#include <stdint.h>
#include <string.h>
#include <windows.h>

enum Data { Missing, Whole, Damaged, Unreadable };
enum { READ_ONLY = 1, OK = 0, CORRUPT = 11, NOT_A_DATABASE = 26, ROW = 100, PATIENCE_MS = 2000, PATH_ROOM = 2048 };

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
    FARPROC functions[ARRAYSIZE(names)];
    static_assert(sizeof functions == sizeof *sqlite);
    const HMODULE library = LoadLibraryExW(L"winsqlite3.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!library) return false;
    for (size_t i = 0; i < ARRAYSIZE(names); i++)
        if (!(functions[i] = GetProcAddress(library, names[i]))) return false;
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
    char path[PATH_ROOM];
    WCHAR wide[PATH_ROOM];
    if (length >= sizeof path) return Unreadable;
    memcpy(path, name, length);
    path[length] = 0;
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, PATH_ROOM)) return Unreadable;
    if (GetFileAttributesW(wide) == INVALID_FILE_ATTRIBUTES)
        return GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND ? Missing : Unreadable;
    struct Sqlite sqlite;
    if (!load(&sqlite)) return Unreadable;
    void *database = nullptr;
    const int code = sqlite.open_v2(path, &database, READ_ONLY, nullptr);
    if (code == OK) sqlite.busy_timeout(database, PATIENCE_MS);
    const enum Data data = code == OK ? read_all(&sqlite, database) : answer_for(code);
    sqlite.close(database);
    return data;
}

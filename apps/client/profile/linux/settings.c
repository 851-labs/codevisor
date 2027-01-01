#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#ifdef _WIN32
#include <windows.h>
#define library() LoadLibraryExW(L"winsqlite3.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32)
#define symbol GetProcAddress
#define unload FreeLibrary
#else
#include <dlfcn.h>
#ifdef __APPLE__
#define library() dlopen("/usr/lib/libsqlite3.dylib", RTLD_LOCAL | RTLD_NOW)
#else
#define library() dlopen("libsqlite3.so.0", RTLD_LOCAL | RTLD_NOW)
#endif
#define symbol dlsym
#define unload dlclose
#endif

static uint64_t access_value(const uint8_t *key, uint64_t key_size, const uint8_t *folder, uint64_t len,
                             const uint8_t *patch, uint64_t size,
                             uint8_t *out, uint64_t capacity) {
    if (key_size > 256) return 0;
    if (!len || len > 32000 || memchr(folder, 0, len) || size > 1048576) return 0;
    char *file = malloc(len + 32);
    if (!file) return 0;
    memcpy(file, folder, len);
    strcpy(file + len, "/client.sqlite");
    int fresh = 0;
#ifdef _WIN32
    wchar_t *wide = malloc((len + 32) * sizeof(wchar_t));
    if (!wide || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, file, -1, wide, (int)len + 32)) {
        free(wide);
        free(file);
        return 0;
    }
    fresh = GetFileAttributesW(wide) == INVALID_FILE_ATTRIBUTES && GetLastError() == ERROR_FILE_NOT_FOUND;
    free(wide);
#else
    struct stat info;
    fresh = lstat(file, &info) && errno == ENOENT;
#endif
    if (fresh) strcpy(file + len, "/welcome.sqlite");
    void *lib = library(), *db = NULL, *statement = NULL;
    uint64_t result = 0;
    if (!lib) { free(file); return 0; }
#define LOAD(name, ret, ...) ret (*name)(__VA_ARGS__) = (void *)symbol(lib, "sqlite3_" #name)
    LOAD(open_v2, int, const char *, void **, int, const char *);
    LOAD(close, int, void *);
    LOAD(busy_timeout, int, void *, int);
    LOAD(exec, int, void *, const char *, void *, void *, void *);
    LOAD(prepare_v2, int, void *, const char *, int, void **, const char **);
    LOAD(bind_text, int, void *, int, const char *, int, void (*)(void *));
    LOAD(step, int, void *);
    LOAD(column_bytes, int, void *, int);
    LOAD(column_text, const unsigned char *, void *, int);
    LOAD(finalize, int, void *);
    if (!open_v2 || !close || !exec || !prepare_v2 || !bind_text || !step || !busy_timeout ||
        !column_bytes || !column_text || !finalize) goto done;
    if (open_v2(file, &db, fresh ? 6 : 2, NULL)) goto done;
    busy_timeout(db, 2000);
    if (fresh && exec(db, "CREATE TABLE IF NOT EXISTS client_values("
        "key TEXT PRIMARY KEY, value BLOB NOT NULL, updated_at TEXT NOT NULL)", NULL, NULL, NULL)) goto done;
    if (fresh && key_size && exec(db, "CREATE TABLE IF NOT EXISTS client_preferences("
        "key TEXT PRIMARY KEY, value BLOB NOT NULL, updated_at TEXT NOT NULL)", NULL, NULL, NULL)) goto done;
    const char *sql;
    if (key_size) {
        sql = size ?
            "INSERT INTO client_preferences(key,value,updated_at) VALUES(?2,CAST(json(?1) AS BLOB),"
            "strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET "
            "value=excluded.value,updated_at=excluded.updated_at" :
            "SELECT CAST(value AS TEXT) FROM client_preferences WHERE key=?2";
    } else sql = size ?
        "INSERT INTO client_values(key,value,updated_at) VALUES('settings',CAST(json(?1) AS BLOB),"
        "strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET "
        "value=CAST(json_patch(CAST(client_values.value AS TEXT),?1) AS BLOB), updated_at=excluded.updated_at" :
        "SELECT coalesce((SELECT CAST(value AS TEXT) FROM client_values WHERE key='settings'),'{}')";
    if (prepare_v2(db, sql, -1, &statement, NULL)) goto done;
    if (key_size && bind_text(statement, 2, (const char *)key, (int)key_size, NULL)) goto done;
    if (size) {
        if (!bind_text(statement, 1, (const char *)patch, (int)size, NULL) && step(statement) == 101) result = 1;
    } else if (step(statement) == 100) {
        const unsigned char *text = column_text(statement, 0);
        int n = column_bytes(statement, 0);
        if (text && n > 0 && (uint64_t)n <= capacity) {
            memcpy(out, text, n);
            result = n;
        }
    }
done:
    if (statement) finalize(statement);
    if (db) close(db);
    unload(lib);
    free(file);
    return result;
}

uint64_t cv_profile_settings(const uint8_t *folder, uint64_t len, const uint8_t *patch, uint64_t size,
                             uint8_t *out, uint64_t capacity) {
    return access_value(NULL, 0, folder, len, patch, size, out, capacity);
}

uint64_t cv_profile_preference(const uint8_t *folder, uint64_t len, const uint8_t *key, uint64_t key_size,
                               const uint8_t *value, uint64_t size, uint8_t *out, uint64_t capacity) {
    if (!key_size) return 0;
    return access_value(key, key_size, folder, len, value, size, out, capacity);
}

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
#include <CoreFoundation/CoreFoundation.h>
#else
#define library() dlopen("libsqlite3.so.0", RTLD_LOCAL | RTLD_NOW)
#endif
#define symbol dlsym
#define unload dlclose
#endif

#define DONE 101
#define ROW 100
#define NOW "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
#define ROWS(name, key) "CREATE TABLE IF NOT EXISTS " name "(" key " TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL," \
    " updated_at TEXT NOT NULL)"
#define PUT(name, key) "INSERT INTO " name "(" key ",value,updated_at) VALUES(?2,CAST(json(?1) AS BLOB)," NOW ")" \
    " ON CONFLICT(" key ") DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at"

struct store {
    void *lib, *db;
    int (*open_v2)(const char *, void **, int, const char *);
    int (*close)(void *);
    int (*busy_timeout)(void *, int);
    int (*exec)(void *, const char *, void *, void *, void *);
    int (*prepare_v2)(void *, const char *, int, void **, const char **);
    int (*bind_text)(void *, int, const char *, int, void (*)(void *));
    int (*step)(void *);
    int (*changes)(void *);
    int (*column_bytes)(void *, int);
    const unsigned char *(*column_text)(void *, int);
    int (*finalize)(void *);
};
struct text { const uint8_t *bytes; uint64_t size; };
static const struct text nothing = {NULL, 0};
enum import { IMPORT_RETRY, TAKEN_OVER, TAKEN_BEFORE };

static int is_missing(const char *file) {
#ifdef _WIN32
    size_t room = strlen(file) + 1;
    wchar_t *wide = malloc(room * sizeof(wchar_t));
    int answer = -1;
    if (wide && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, file, -1, wide, (int)room))
        answer = GetFileAttributesW(wide) == INVALID_FILE_ATTRIBUTES && GetLastError() == ERROR_FILE_NOT_FOUND;
    free(wide);
    return answer;
#else
    struct stat info;
    return lstat(file, &info) && errno == ENOENT;
#endif
}

static int run(struct store *s, const char *sql) { return !s->exec(s->db, sql, NULL, NULL, NULL); }

static int open_store(struct store *s, struct text folder) {
    memset(s, 0, sizeof *s);
    if (!folder.size || folder.size > 32000 || memchr(folder.bytes, 0, folder.size)) return 0;
    char *file = malloc(folder.size + 32);
    if (!file) return 0;
    memcpy(file, folder.bytes, folder.size);
    strcpy(file + folder.size, "/client.sqlite");
    int fresh = is_missing(file), ready = 0;
    if (fresh > 0) strcpy(file + folder.size, "/welcome.sqlite");
    if (fresh < 0 || !(s->lib = library())) goto done;
#define LOAD(name) if (!(s->name = (void *)symbol(s->lib, "sqlite3_" #name))) goto done
    LOAD(open_v2); LOAD(close); LOAD(busy_timeout); LOAD(exec); LOAD(prepare_v2); LOAD(bind_text); LOAD(step);
    LOAD(changes); LOAD(column_bytes); LOAD(column_text); LOAD(finalize);
    if (s->open_v2(file, &s->db, fresh ? 6 : 2, NULL)) goto done;
    s->busy_timeout(s->db, 2000);
    ready = !fresh || (run(s, ROWS("client_values", "key")) && run(s, ROWS("client_preferences", "key")));
done:
    free(file);
    return ready;
}

static void close_store(struct store *s) {
    if (s->db) s->close(s->db);
    if (s->lib) unload(s->lib);
}

static void *prepare(struct store *s, const char *sql, struct text value, struct text key) {
    void *statement = NULL;
    if (s->prepare_v2(s->db, sql, -1, &statement, NULL)) return NULL;
    if ((value.size && s->bind_text(statement, 1, (const char *)value.bytes, (int)value.size, NULL)) ||
        (key.size && s->bind_text(statement, 2, (const char *)key.bytes, (int)key.size, NULL))) {
        s->finalize(statement);
        return NULL;
    }
    return statement;
}

static int change(struct store *s, const char *sql, struct text value, struct text key) {
    void *statement = prepare(s, sql, value, key);
    int is_done = statement && s->step(statement) == DONE;
    if (statement) s->finalize(statement);
    return is_done;
}

static uint64_t copy_if_it_fits(struct store *s, const char *sql, struct text key, uint8_t *out, uint64_t capacity) {
    void *statement = prepare(s, sql, nothing, key);
    uint64_t size = 0;
    if (statement && s->step(statement) == ROW) {
        const unsigned char *text = s->column_text(statement, 0);
        int n = s->column_bytes(statement, 0);
        if (text && n > 0) size = (uint64_t)n;
        if (size && size <= capacity) memcpy(out, text, size);
    }
    if (statement) s->finalize(statement);
    return size;
}

uint64_t cv_profile_settings(const uint8_t *folder, uint64_t len, const uint8_t *patch, uint64_t size,
                             uint8_t *out, uint64_t capacity) {
    struct store s;
    uint64_t result = 0;
    if (size > 1048576) return 0;
    if (open_store(&s, (struct text){folder, len})) {
        result = size ?
            (uint64_t)change(&s, "INSERT INTO client_values(key,value,updated_at) VALUES('settings',"
                "CAST(json(?1) AS BLOB)," NOW ") ON CONFLICT(key) DO UPDATE SET value=CAST(json_patch("
                "CAST(client_values.value AS TEXT),?1) AS BLOB), updated_at=excluded.updated_at",
                (struct text){patch, size}, nothing) :
            copy_if_it_fits(&s, "SELECT coalesce((SELECT CAST(value AS TEXT) FROM client_values WHERE key='settings'),"
                "'{}')", nothing, out, capacity);
    }
    close_store(&s);
    return result;
}

uint64_t cv_profile_preference(const uint8_t *folder, uint64_t len, const uint8_t *key, uint64_t key_size,
                               const uint8_t *value, uint64_t size, uint8_t *out, uint64_t capacity) {
    struct store s;
    struct text name = {key, key_size};
    uint64_t result = 0;
    if (!key_size || key_size > 256 || size > 1048576) return 0;
    if (open_store(&s, (struct text){folder, len})) {
        result = size ?
            (uint64_t)change(&s, PUT("client_preferences", "key"), (struct text){value, size}, name) :
            copy_if_it_fits(&s, "SELECT CAST(value AS TEXT) FROM client_preferences WHERE key=?2", name, out, capacity);
    }
    close_store(&s);
    return result;
}

uint64_t cv_profile_value(const uint8_t *folder, uint64_t len, const uint8_t *key, uint64_t key_size,
                          uint8_t *out, uint64_t capacity) {
    struct store s;
    uint64_t result = 0;
    if (!key_size || key_size > 256) return 0;
    if (open_store(&s, (struct text){folder, len}))
        result = copy_if_it_fits(&s, "SELECT CAST(value AS TEXT) FROM client_values WHERE key=?2",
            (struct text){key, key_size}, out, capacity);
    close_store(&s);
    return result;
}

static const char drafts_table[] = ROWS("client_drafts", "place");
static const char imports_table[] = ROWS("client_draft_imports", "name");

uint64_t cv_profile_drafts(const uint8_t *folder, uint64_t len, uint8_t *out, uint64_t capacity) {
    struct store s;
    uint64_t result = 0;
    if (open_store(&s, (struct text){folder, len}) && run(&s, drafts_table))
        result = copy_if_it_fits(&s, "SELECT json_group_array(json(CAST(value AS TEXT))) FROM (SELECT value FROM"
            " client_drafts WHERE json_valid(CAST(value AS TEXT)) ORDER BY updated_at)", nothing, out, capacity);
    close_store(&s);
    return result;
}

uint64_t cv_profile_draft(const uint8_t *folder, uint64_t len, const uint8_t *place, uint64_t place_size,
                          const uint8_t *value, uint64_t size) {
    struct store s;
    struct text at = {place, place_size};
    int is_kept = 0;
    if (!place_size || place_size > 1024 || size > 16777216) return 0;
    if (open_store(&s, (struct text){folder, len}) && run(&s, drafts_table))
        is_kept = size ? change(&s, PUT("client_drafts", "place"), (struct text){value, size}, at) :
            change(&s, "DELETE FROM client_drafts WHERE place=?2", nothing, at);
    close_store(&s);
    return (uint64_t)is_kept;
}

uint64_t cv_profile_import(const uint8_t *folder, uint64_t len, const uint8_t *name, uint64_t name_size,
                           const uint8_t *drafts, uint64_t size) {
    struct store s;
    struct text who = {name, name_size};
    enum import result = IMPORT_RETRY;
    if (!name_size || name_size > 256 || size > 16777216) return IMPORT_RETRY;
    if (!open_store(&s, (struct text){folder, len}) || !run(&s, drafts_table) || !run(&s, imports_table)) goto done;
    if (!size) {
        uint8_t found[8];
        if (copy_if_it_fits(&s, "SELECT 'yes' FROM client_draft_imports WHERE name=?2", who, found, sizeof found))
            result = TAKEN_BEFORE;
        goto done;
    }
    if (!run(&s, "BEGIN IMMEDIATE")) goto done;
    if (change(&s, "INSERT OR IGNORE INTO client_draft_imports(name,value,updated_at) VALUES(?2,'true'," NOW ")",
               nothing, who)) {
        if (!s.changes(s.db)) result = TAKEN_BEFORE;
        else if (change(&s, "INSERT OR IGNORE INTO client_drafts(place,value,updated_at) SELECT"
                     " json_extract(value,'$.place.text'),CAST(value AS BLOB)," NOW " FROM json_each(?1)",
                     (struct text){drafts, size}, nothing)) result = TAKEN_OVER;
    }
    if (!run(&s, result == TAKEN_OVER ? "COMMIT" : "ROLLBACK") && result == TAKEN_OVER) {
        run(&s, "ROLLBACK");
        result = IMPORT_RETRY;
    }
done:
    close_store(&s);
    return result;
}

#ifdef __APPLE__
static CFStringRef flag_name(const uint8_t *name, uint64_t size) {
    CFBundleRef app = CFBundleGetMainBundle();
    if (!app || !CFBundleGetIdentifier(app)) return NULL;
    return CFStringCreateWithBytes(NULL, name, (CFIndex)size, kCFStringEncodingUTF8, false);
}

uint64_t cv_profile_flag(const uint8_t *name, uint64_t size) {
    CFStringRef key = flag_name(name, size);
    if (!key) return 0;
    Boolean is_on = CFPreferencesGetAppBooleanValue(key, kCFPreferencesCurrentApplication, NULL);
    CFRelease(key);
    return is_on ? 2 : 1;
}

uint64_t cv_profile_set_flag(const uint8_t *name, uint64_t size, uint64_t value) {
    CFStringRef key = flag_name(name, size);
    if (!key) return 0;
    CFBooleanRef wanted = value == 2 ? kCFBooleanTrue : value == 1 ? kCFBooleanFalse : NULL;
    CFPreferencesSetAppValue(key, wanted, kCFPreferencesCurrentApplication);
    CFRelease(key);
    return CFPreferencesAppSynchronize(kCFPreferencesCurrentApplication) ? 1 : 0;
}
#else
uint64_t cv_profile_flag(const uint8_t *name, uint64_t size) { (void)name; (void)size; return 0; }
uint64_t cv_profile_set_flag(const uint8_t *name, uint64_t size, uint64_t value) {
    (void)name; (void)size; (void)value;
    return 0;
}
#endif

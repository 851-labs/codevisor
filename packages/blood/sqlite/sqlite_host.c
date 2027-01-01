// What Blood can't say to SQLite itself: texts that end with a zero, and who owns the bytes.
//
// It is the library that every system has already. We find it while the app runs, so that building for another system
// needs nothing of it, and an app on a computer without it can say so instead of not starting.
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
static void *open_library(void) { return LoadLibraryExW(L"winsqlite3.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32); }
static void *find(void *library, const char *name) { return (void *)GetProcAddress(library, name); }
static void rest(void) { Sleep(0); }
#else
#include <dlfcn.h>
#include <sched.h>
#ifdef __APPLE__
static void *open_library(void) { return dlopen("/usr/lib/libsqlite3.dylib", RTLD_LOCAL | RTLD_NOW); }
#else
static void *open_library(void) { return dlopen("libsqlite3.so.0", RTLD_LOCAL | RTLD_NOW); }
#endif
static void *find(void *library, const char *name) { return dlsym(library, name); }
static void rest(void) { sched_yield(); }
#endif

typedef struct sqlite3 sqlite3;
typedef struct sqlite3_stmt sqlite3_stmt;
typedef void (*Destructor)(void *);

enum { NO_LIBRARY = 255, NO_MEMORY = 7, TOO_BIG = 18 };
enum { OPEN_READWRITE = 2, OPEN_CREATE = 4, UTF8 = 1 };
// SQLite makes its own copy of a value.
#define TRANSIENT ((Destructor)(intptr_t)-1)

#define FUNCTIONS(X)                                                                                        \
    X(int, open_v2, const char *, sqlite3 **, int, const char *)                                            \
    X(int, close_v2, sqlite3 *)                                                                             \
    X(int, extended_result_codes, sqlite3 *, int)                                                           \
    X(int, busy_timeout, sqlite3 *, int)                                                                    \
    X(const char *, errmsg, sqlite3 *)                                                                      \
    X(int, get_autocommit, sqlite3 *)                                                                       \
    X(int, exec, sqlite3 *, const char *, void *, void *, char **)                                          \
    X(int, prepare_v2, sqlite3 *, const char *, int, sqlite3_stmt **, const char **)                        \
    X(int, step, sqlite3_stmt *)                                                                            \
    X(int, finalize, sqlite3_stmt *)                                                                        \
    X(int, bind_parameter_count, sqlite3_stmt *)                                                            \
    X(int, bind_null, sqlite3_stmt *, int)                                                                  \
    X(int, bind_int64, sqlite3_stmt *, int, int64_t)                                                        \
    X(int, bind_double, sqlite3_stmt *, int, double)                                                        \
    X(int, bind_text64, sqlite3_stmt *, int, const char *, uint64_t, Destructor, unsigned char)             \
    X(int, bind_blob64, sqlite3_stmt *, int, const void *, uint64_t, Destructor)                            \
    X(int, column_count, sqlite3_stmt *)                                                                    \
    X(int, column_type, sqlite3_stmt *, int)                                                                \
    X(int64_t, column_int64, sqlite3_stmt *, int)                                                           \
    X(double, column_double, sqlite3_stmt *, int)                                                           \
    X(const void *, column_blob, sqlite3_stmt *, int)                                                       \
    X(int, column_bytes, sqlite3_stmt *, int)

#define MEMBER(result, name, ...) result (*name)(__VA_ARGS__);
static struct { FUNCTIONS(MEMBER) } lib;

static bool find_all(void) {
    void *library = open_library();
    if (library == NULL) return false;
#define FIND(result, name, ...) \
    if ((lib.name = (result (*)(__VA_ARGS__))find(library, "sqlite3_" #name)) == NULL) return false;
    FUNCTIONS(FIND)
    return true;
}

// Several workers can ask at once. The first one loads it, and the others wait.
static bool is_there(void) {
    enum { UNKNOWN, LOADING, THERE, MISSING };
    static atomic_int state = UNKNOWN;
    int seen = UNKNOWN;
    if (atomic_compare_exchange_strong(&state, &seen, LOADING)) {
        seen = find_all() ? THERE : MISSING;
        atomic_store(&state, seen);
    }
    while (seen == LOADING) {
        rest();
        seen = atomic_load(&state);
    }
    return seen == THERE;
}

static sqlite3 *database(uint64_t handle) { return (sqlite3 *)(uintptr_t)handle; }

static sqlite3_stmt *statement(uint64_t handle) { return (sqlite3_stmt *)(uintptr_t)handle; }

static char *text_of(const uint8_t *bytes, size_t length) {
    char *text = malloc(length + 1);
    if (text == NULL) return NULL;
    if (length > 0) memcpy(text, bytes, length);
    text[length] = 0;
    return text;
}

// Says how long it is, and copies it if there is room for all of it.
static uint64_t copy_out(const void *from, size_t length, uint8_t *out, size_t room) {
    if (from != NULL && length > 0 && length <= room) memcpy(out, from, length);
    return length;
}

// A database that couldn't be opened has a handle too, unless the memory is full. It says why, and is closed as well.
int32_t blood_sqlite_open(const uint8_t *path, size_t length, int32_t create, int32_t busy_ms, uint64_t *opened) {
    *opened = 0;
    if (!is_there()) return NO_LIBRARY;
    char *name = text_of(path, length);
    if (name == NULL) return NO_MEMORY;
    sqlite3 *db = NULL;
    int status = lib.open_v2(name, &db, OPEN_READWRITE | (create ? OPEN_CREATE : 0), NULL);
    free(name);
    if (db != NULL) {
        lib.extended_result_codes(db, 1);
        lib.busy_timeout(db, busy_ms);
    }
    *opened = (uint64_t)(uintptr_t)db;
    return status;
}

void blood_sqlite_close(uint64_t db) { lib.close_v2(database(db)); }

uint64_t blood_sqlite_message(uint64_t db, uint8_t *out, size_t room) {
    const char *message = lib.errmsg(database(db));
    return copy_out(message, strlen(message), out, room);
}

int32_t blood_sqlite_is_in_transaction(uint64_t db) { return lib.get_autocommit(database(db)) == 0; }

// Several statements without values.
int32_t blood_sqlite_run_script(uint64_t db, const uint8_t *script, size_t length) {
    char *text = text_of(script, length);
    if (text == NULL) return NO_MEMORY;
    int status = lib.exec(database(db), text, NULL, NULL, NULL);
    free(text);
    return status;
}

int32_t blood_sqlite_prepare(uint64_t db, const uint8_t *text, size_t length, uint64_t *prepared) {
    *prepared = 0;
    if (length > INT32_MAX) return TOO_BIG;
    sqlite3_stmt *one = NULL;
    int status = lib.prepare_v2(database(db), (const char *)text, (int)length, &one, NULL);
    *prepared = (uint64_t)(uintptr_t)one;
    return status;
}

int32_t blood_sqlite_step(uint64_t stmt) { return lib.step(statement(stmt)); }

void blood_sqlite_finalize(uint64_t stmt) { lib.finalize(statement(stmt)); }

int32_t blood_sqlite_parameters(uint64_t stmt) { return lib.bind_parameter_count(statement(stmt)); }

int32_t blood_sqlite_bind_null(uint64_t stmt, int32_t at) { return lib.bind_null(statement(stmt), at); }

int32_t blood_sqlite_bind_int(uint64_t stmt, int32_t at, int64_t value) {
    return lib.bind_int64(statement(stmt), at, value);
}

int32_t blood_sqlite_bind_real(uint64_t stmt, int32_t at, double value) {
    return lib.bind_double(statement(stmt), at, value);
}

// Without a pointer SQLite would store nothing instead of an empty text.
int32_t blood_sqlite_bind_text(uint64_t stmt, int32_t at, const uint8_t *text, size_t length) {
    const char *value = length == 0 ? "" : (const char *)text;
    return lib.bind_text64(statement(stmt), at, value, length, TRANSIENT, UTF8);
}

int32_t blood_sqlite_bind_bytes(uint64_t stmt, int32_t at, const uint8_t *bytes, size_t length) {
    const void *value = length == 0 ? (const void *)"" : bytes;
    return lib.bind_blob64(statement(stmt), at, value, length, TRANSIENT);
}

int32_t blood_sqlite_columns(uint64_t stmt) { return lib.column_count(statement(stmt)); }

int32_t blood_sqlite_column_type(uint64_t stmt, int32_t at) { return lib.column_type(statement(stmt), at); }

int64_t blood_sqlite_column_int(uint64_t stmt, int32_t at) { return lib.column_int64(statement(stmt), at); }

double blood_sqlite_column_real(uint64_t stmt, int32_t at) { return lib.column_double(statement(stmt), at); }

uint64_t blood_sqlite_column_bytes(uint64_t stmt, int32_t at, uint8_t *out, size_t room) {
    const void *value = lib.column_blob(statement(stmt), at);
    return copy_out(value, (size_t)lib.column_bytes(statement(stmt), at), out, room);
}

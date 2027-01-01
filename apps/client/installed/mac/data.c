#include <limits.h>
#include <sqlite3.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

enum Data { Missing = 0, Whole = 1, Damaged = 2, Unreadable = 3 };
enum { Patience = 2000 };

static enum Data answerFor(int code) {
    switch (code & 0xff) {
        case SQLITE_CORRUPT: case SQLITE_NOTADB: return Damaged;
        default: return Unreadable;
    }
}

static enum Data readAll(sqlite3 *database) {
    sqlite3_stmt *check = NULL;
    int code = sqlite3_prepare_v2(database, "PRAGMA quick_check(1)", -1, &check, NULL);
    if (code == SQLITE_OK) code = sqlite3_step(check);
    if (code != SQLITE_ROW) {
        sqlite3_finalize(check);
        return answerFor(code);
    }
    const char *said = (const char *)sqlite3_column_text(check, 0);
    bool isWhole = said && strcmp(said, "ok") == 0;
    sqlite3_finalize(check);
    return isWhole ? Whole : Damaged;
}

int64_t installed_look_at_data(const uint8_t *name, size_t length) {
    char path[PATH_MAX];
    if (length >= sizeof path) return Unreadable;
    memcpy(path, name, length);
    path[length] = 0;
    if (access(path, F_OK) != 0) return Missing;
    sqlite3 *database = NULL;
    int code = sqlite3_open_v2(path, &database, SQLITE_OPEN_READONLY, NULL);
    if (code == SQLITE_OK) sqlite3_busy_timeout(database, Patience);
    enum Data data = code == SQLITE_OK ? readAll(database) : answerFor(code);
    sqlite3_close(database);
    return data;
}

static const char MarkOfVersionsWithGuard[] = "SELECT 1 FROM client_metadata WHERE key = 'update_guard.opened_by_build'";

int64_t installed_lacks_mark(const uint8_t *name, size_t length) {
    char path[PATH_MAX];
    if (length >= sizeof path) return 0;
    memcpy(path, name, length);
    path[length] = 0;
    sqlite3 *database = NULL;
    sqlite3_stmt *ask = NULL;
    int64_t isMissing = 0;
    if (access(path, F_OK) == 0 && sqlite3_open_v2(path, &database, SQLITE_OPEN_READONLY, NULL) == SQLITE_OK) {
        sqlite3_busy_timeout(database, Patience);
        int code = sqlite3_prepare_v2(database, MarkOfVersionsWithGuard, -1, &ask, NULL);
        bool hasNoSuchTable = code == SQLITE_ERROR;
        isMissing = hasNoSuchTable || (code == SQLITE_OK && sqlite3_step(ask) == SQLITE_DONE);
        sqlite3_finalize(ask);
    }
    sqlite3_close(database);
    return isMissing;
}

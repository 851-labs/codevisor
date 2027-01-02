#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "sqlite3.h"

static sqlite3 *database(uint64_t handle) { return (sqlite3 *)(uintptr_t)handle; }

static sqlite3_stmt *statement(uint64_t handle) { return (sqlite3_stmt *)(uintptr_t)handle; }

static size_t copy_out(const void *source, size_t length, uint8_t *out, size_t capacity) {
  if (source != NULL && length > 0 && length <= capacity) memcpy(out, source, length);
  return length;
}

enum { SLOW_MS = 50, QUIET_SECONDS = 60, SHOWN_LETTERS = 90, REMEMBERED = 64 };

typedef struct {
  uint32_t mark;
  time_t told;
} Telling;

static Telling tellings[REMEMBERED];

static bool told_lately(const char *text) {
  uint32_t mark = 2166136261u;
  for (const char *letter = text; *letter; letter++) mark = (mark ^ (uint8_t)*letter) * 16777619u;
  time_t now = time(NULL);
  sqlite3_mutex *telling = sqlite3_mutex_alloc(SQLITE_MUTEX_STATIC_APP1);
  sqlite3_mutex_enter(telling);
  Telling *last = &tellings[mark % REMEMBERED];
  bool is_repeat = last->mark == mark && now - last->told < QUIET_SECONDS;
  if (!is_repeat) *last = (Telling){mark, now};
  sqlite3_mutex_leave(telling);
  return is_repeat;
}

typedef struct {
  struct timespec began;
  int statements;
  char first[SHOWN_LETTERS + 1];
} Change;

static _Thread_local Change change = {{0, 0}, -1, ""};

static _Thread_local char latest[SHOWN_LETTERS + 1];

void codevisor_sqlite_tell_held(uint64_t ms) {
  fprintf(stderr, "The database was held for %llu ms, last by: %s\n", (unsigned long long)ms, latest);
}

static int64_t ms_since(struct timespec then) {
  struct timespec now;
  timespec_get(&now, TIME_UTC);
  return (int64_t)(now.tv_sec - then.tv_sec) * 1000 + (now.tv_nsec - then.tv_nsec) / 1000000;
}

static bool is_write(const char *text) {
  return strncmp(text, "insert", 6) == 0 || strncmp(text, "update", 6) == 0 || strncmp(text, "delete", 6) == 0;
}

static void follow_change(const char *text, int64_t ms) {
  if (strncmp(text, "begin immediate", 15) == 0) {
    timespec_get(&change.began, TIME_UTC);
    change.statements = 0;
    change.first[0] = 0;
    return;
  }
  if (change.statements < 0) return;
  change.statements++;
  if (change.first[0] == 0 && is_write(text)) snprintf(change.first, sizeof change.first, "%.*s", (int)strcspn(text, "\n"), text);
  if (strcmp(text, "commit") != 0) return;
  int64_t held = ms_since(change.began);
  if (held >= SLOW_MS && held > ms) fprintf(stderr, "Slow database change: %s and %d more calls took %lld ms\n", change.first, change.statements, (long long)held);
  change.statements = -1;
}

static int warn_when_slow(unsigned kind, void *context, void *run, void *spent) {
  int64_t ms = *(int64_t *)spent / 1000000;
  const char *text = sqlite3_sql(run);
  if (text == NULL) return 0;
  while (*text == ' ' || *text == '\n') text++;
  snprintf(latest, sizeof latest, "%.*s", (int)strcspn(text, "\n"), text);
  follow_change(text, ms);
  if (ms < SLOW_MS || told_lately(text)) return 0;
  int length = (int)strcspn(text, "\n");
  fprintf(stderr, "Slow database call: %.*s took %lld ms\n", length < SHOWN_LETTERS ? length : SHOWN_LETTERS, text, (long long)ms);
  return 0;
}

enum { STEPS_PER_TICK = 10000 };

static _Atomic uint64_t ticks;

static int count_work(void *context) {
  (void)context;
  atomic_fetch_add_explicit(&ticks, 1, memory_order_relaxed);
  return 0;
}

uint64_t codevisor_sqlite_ticks(void) { return atomic_load_explicit(&ticks, memory_order_relaxed); }

static int open_named(const uint8_t *path, size_t length, int flags, sqlite3 **opened) {
  char *name = malloc(length + 1);
  if (name == NULL) return SQLITE_NOMEM;
  memcpy(name, path, length);
  name[length] = 0;
  int status = sqlite3_open_v2(name, opened, flags, NULL);
  free(name);
  return status;
}

uint64_t codevisor_sqlite_open(const uint8_t *path, size_t length, int32_t read_only,
                               int32_t busy_ms, int32_t *status) {
  sqlite3 *opened = NULL;
  int flags = read_only ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE;
  *status = open_named(path, length, flags, &opened);
  if (*status != SQLITE_OK) {
    sqlite3_close_v2(opened);
    return 0;
  }
  sqlite3_extended_result_codes(opened, 1);
  sqlite3_busy_timeout(opened, busy_ms);
  sqlite3_trace_v2(opened, SQLITE_TRACE_PROFILE, warn_when_slow, NULL);
  sqlite3_progress_handler(opened, STEPS_PER_TICK, count_work, NULL);
  return (uint64_t)(uintptr_t)opened;
}

int32_t codevisor_sqlite_close(uint64_t db) { return sqlite3_close(database(db)); }

int32_t codevisor_sqlite_back_up(uint64_t db, const uint8_t *path, size_t length) {
  sqlite3 *copy = NULL;
  int status = open_named(path, length, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, &copy);
  if (status == SQLITE_OK) {
    sqlite3_backup *backup = sqlite3_backup_init(copy, "main", database(db), "main");
    if (backup != NULL) {
      sqlite3_backup_step(backup, -1);
      sqlite3_backup_finish(backup);
    }
    status = sqlite3_extended_errcode(copy);
  }
  sqlite3_close_v2(copy);
  return status;
}

int32_t codevisor_sqlite_code(uint64_t db) { return sqlite3_extended_errcode(database(db)); }

int32_t codevisor_sqlite_error_offset(uint64_t db) { return sqlite3_error_offset(database(db)); }

uint64_t codevisor_sqlite_message(uint64_t db, uint8_t *out, size_t capacity) {
  const char *message = sqlite3_errmsg(database(db));
  size_t length = strlen(message);
  return copy_out(message, length < capacity ? length : capacity, out, capacity);
}

int32_t codevisor_sqlite_autocommit(uint64_t db) { return sqlite3_get_autocommit(database(db)); }

int64_t codevisor_sqlite_changes(uint64_t db) { return sqlite3_changes64(database(db)); }

int64_t codevisor_sqlite_last_rowid(uint64_t db) { return sqlite3_last_insert_rowid(database(db)); }

uint64_t codevisor_sqlite_prepare(uint64_t db, const uint8_t *sql, size_t length, uint64_t *used,
                                  int32_t *status) {
  *used = length;
  if (length > INT32_MAX) {
    *status = SQLITE_TOOBIG;
    return 0;
  }
  sqlite3_stmt *prepared = NULL;
  const char *tail = NULL;
  *status = sqlite3_prepare_v3(database(db), (const char *)sql, (int)length, 0, &prepared, &tail);
  if (tail != NULL) *used = (uint64_t)(tail - (const char *)sql);
  return (uint64_t)(uintptr_t)prepared;
}

int32_t codevisor_sqlite_step(uint64_t stmt) { return sqlite3_step(statement(stmt)); }

int32_t codevisor_sqlite_reset(uint64_t stmt) {
  int status = sqlite3_reset(statement(stmt));
  sqlite3_clear_bindings(statement(stmt));
  return status;
}

int32_t codevisor_sqlite_finalize(uint64_t stmt) { return sqlite3_finalize(statement(stmt)); }

int32_t codevisor_sqlite_parameters(uint64_t stmt) {
  return sqlite3_bind_parameter_count(statement(stmt));
}

int32_t codevisor_sqlite_bind_null(uint64_t stmt, int32_t at) {
  return sqlite3_bind_null(statement(stmt), at);
}

int32_t codevisor_sqlite_bind_int(uint64_t stmt, int32_t at, int64_t value) {
  return sqlite3_bind_int64(statement(stmt), at, value);
}

int32_t codevisor_sqlite_bind_real(uint64_t stmt, int32_t at, double value) {
  return sqlite3_bind_double(statement(stmt), at, value);
}

int32_t codevisor_sqlite_bind_text(uint64_t stmt, int32_t at, const uint8_t *text, size_t length) {
  const char *value = length == 0 ? "" : (const char *)text;
  return sqlite3_bind_text64(statement(stmt), at, value, length, SQLITE_TRANSIENT, SQLITE_UTF8);
}

int32_t codevisor_sqlite_bind_blob(uint64_t stmt, int32_t at, const uint8_t *bytes, size_t length) {
  const void *value = length == 0 ? (const void *)"" : bytes;
  return sqlite3_bind_blob64(statement(stmt), at, value, length, SQLITE_TRANSIENT);
}

int32_t codevisor_sqlite_columns(uint64_t stmt) { return sqlite3_column_count(statement(stmt)); }

uint64_t codevisor_sqlite_column_name(uint64_t stmt, int32_t at, uint8_t *out, size_t capacity) {
  const char *name = sqlite3_column_name(statement(stmt), at);
  return name == NULL ? 0 : copy_out(name, strlen(name), out, capacity);
}

int32_t codevisor_sqlite_column_type(uint64_t stmt, int32_t at) {
  return sqlite3_column_type(statement(stmt), at);
}

int64_t codevisor_sqlite_column_int(uint64_t stmt, int32_t at) {
  return sqlite3_column_int64(statement(stmt), at);
}

double codevisor_sqlite_column_real(uint64_t stmt, int32_t at) {
  return sqlite3_column_double(statement(stmt), at);
}

uint64_t codevisor_sqlite_column_length(uint64_t stmt, int32_t at) {
  return (uint64_t)sqlite3_column_bytes(statement(stmt), at);
}

uint64_t codevisor_sqlite_column_bytes(uint64_t stmt, int32_t at, uint8_t *out, size_t capacity) {
  const void *value = sqlite3_column_blob(statement(stmt), at);
  return copy_out(value, (size_t)sqlite3_column_bytes(statement(stmt), at), out, capacity);
}

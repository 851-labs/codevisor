#include <pwd.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

enum { ACCOUNT_BUFFER_BYTES = 16384 };

static size_t copy_field(const char *field, uint8_t *out, size_t capacity) {
  if (field == NULL) return 0;
  size_t length = strlen(field);
  if (length > capacity) return 0;
  memcpy(out, field, length);
  return length;
}

enum account_part { ACCOUNT_HOME, ACCOUNT_SHELL, ACCOUNT_NAME };

static const char *part_of(const struct passwd *entry, enum account_part part) {
  if (part == ACCOUNT_SHELL) return entry->pw_shell;
  if (part == ACCOUNT_NAME) return entry->pw_name;
  return entry->pw_dir;
}

static size_t account_field(enum account_part part, uint8_t *out, size_t capacity) {
  char buffer[ACCOUNT_BUFFER_BYTES];
  struct passwd entry;
  struct passwd *found = NULL;
  if (getpwuid_r(geteuid(), &entry, buffer, sizeof buffer, &found) != 0 || found == NULL) return 0;
  return copy_field(part_of(found, part), out, capacity);
}

uint64_t codevisor_account_shell(uint8_t *out, size_t capacity) { return account_field(ACCOUNT_SHELL, out, capacity); }

uint64_t codevisor_account_home(uint8_t *out, size_t capacity) { return account_field(ACCOUNT_HOME, out, capacity); }

uint64_t codevisor_account_name(uint8_t *out, size_t capacity) { return account_field(ACCOUNT_NAME, out, capacity); }

uint32_t codevisor_account_id(void) { return (uint32_t)getuid(); }

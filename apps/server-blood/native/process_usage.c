#include <stddef.h>
#include <stdint.h>

#if defined(__linux__)
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum { MILLISECONDS = 1000, LONGEST_PATH = 4096, LONGEST_NAME = 64, SAVED_STDOUT_IN_DASH = 10 };

static int ends_with(const char *text, size_t length, const char *end) {
  size_t wanted = strlen(end);
  return length >= wanted && memcmp(text + length - wanted, end, wanted) == 0;
}

static size_t output_of(const char *pid, const char *end, char *path, size_t capacity) {
  static const int descriptors[] = {1, 2, SAVED_STDOUT_IN_DASH};
  for (size_t at = 0; at < sizeof descriptors / sizeof *descriptors; at++) {
    char link[64];
    snprintf(link, sizeof link, "/proc/%s/fd/%d", pid, descriptors[at]);
    ssize_t length = readlink(link, path, capacity);
    if (length > 0 && (size_t)length < capacity && ends_with(path, (size_t)length, end)) return (size_t)length;
  }
  return 0;
}

uint64_t codevisor_process_writers(const char *end, int32_t *out, size_t capacity, uint8_t *path, size_t path_capacity,
                                   uint64_t *path_length, size_t room) {
  (void)room;
  *path_length = 0;
  DIR *folder = opendir("/proc");
  if (folder == NULL) return 0;
  uint64_t count = 0;
  struct dirent *item;
  while ((item = readdir(folder)) != NULL) {
    if (item->d_name[0] < '1' || item->d_name[0] > '9') continue;
    char found[LONGEST_PATH];
    size_t length = output_of(item->d_name, end, found, sizeof found);
    if (length == 0) continue;
    if (count < capacity) out[count++] = atoi(item->d_name);
    if (length > path_capacity) continue;
    memcpy(path, found, length);
    *path_length = length;
  }
  closedir(folder);
  return count;
}

static int read_stat(int32_t pid, char *text, size_t capacity) {
  char path[64];
  snprintf(path, sizeof path, "/proc/%d/stat", (int)pid);
  int file = open(path, O_RDONLY | O_CLOEXEC);
  if (file == -1) return 0;
  ssize_t length = read(file, text, capacity - 1);
  close(file);
  if (length <= 0) return 0;
  text[length] = 0;
  return 1;
}

uint64_t codevisor_process_worked_ms(int32_t pid) {
  char text[1024];
  if (!read_stat(pid, text, sizeof text)) return 0;
  const char *fields = strrchr(text, ')');
  unsigned long long own = 0, system = 0, children = 0, children_system = 0;
  if (fields == NULL || sscanf(fields + 1, " %*c %*d %*d %*d %*d %*d %*u %*u %*u %*u %*u %llu %llu %llu %llu", &own, &system,
                               &children, &children_system) != 4)
    return 0;
  return (own + system + children + children_system) * MILLISECONDS / (unsigned long long)sysconf(_SC_CLK_TCK);
}

int32_t codevisor_process_is_named(int32_t pid, const char *name) {
  char text[1024], wanted[LONGEST_NAME + 3];
  if (strlen(name) > LONGEST_NAME || !read_stat(pid, text, sizeof text)) return 0;
  int length = snprintf(wanted, sizeof wanted, "(%s)", name);
  const char *shown = strchr(text, '(');
  return shown != NULL && strncmp(shown, wanted, (size_t)length) == 0;
}
#else
uint64_t codevisor_process_writers(const char *end, int32_t *out, size_t capacity, uint8_t *path, size_t path_capacity,
                                   uint64_t *path_length, size_t room) {
  (void)end, (void)out, (void)capacity, (void)path, (void)path_capacity, (void)room;
  *path_length = 0;
  return 0;
}
uint64_t codevisor_process_worked_ms(int32_t pid) {
  (void)pid;
  return 0;
}
int32_t codevisor_process_is_named(int32_t pid, const char *name) {
  (void)pid, (void)name;
  return 0;
}
#endif

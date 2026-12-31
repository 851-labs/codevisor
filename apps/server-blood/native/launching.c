#define _GNU_SOURCE
#include "launching.h"

#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <crt_externs.h>
#include <libproc.h>
#include <sys/proc_info.h>
#else
#include <fcntl.h>
#include <stdint.h>
#include <sys/resource.h>
#include <sys/syscall.h>
extern char **environ;

#ifndef SYS_close_range
#define SYS_close_range 436
#endif
#endif

#ifndef NSIG
#define NSIG 32
#endif

enum { FIRST_INHERITED_FD = 3, MOST_LISTED_FDS = 1024 };

static size_t count_words(const char *words, size_t length) {
  size_t count = 0;
  for (size_t at = 0; at < length; at++) count += words[at] == 0;
  return count;
}

char **split_words(const char *words, size_t length) {
  size_t count = count_words(words, length);
  char **list = calloc(count + 1, sizeof *list);
  if (list == NULL) return NULL;
  const char *next = words;
  for (size_t at = 0; at < count; at++) {
    list[at] = (char *)next;
    next += strlen(next) + 1;
  }
  return list;
}

#if defined(__APPLE__)
void close_inherited(int kept) {
  struct proc_fdinfo open_fds[MOST_LISTED_FDS];
  int bytes = proc_pidinfo(getpid(), PROC_PIDLISTFDS, 0, open_fds, sizeof open_fds);
  for (int at = 0; at < bytes / (int)sizeof open_fds[0]; at++) {
    int fd = open_fds[at].proc_fd;
    if (fd >= FIRST_INHERITED_FD && fd != kept) close(fd);
  }
}
#else
struct listed_file {
  uint64_t inode;
  int64_t offset;
  unsigned short length;
  unsigned char kind;
  char name[];
};

static int close_range_of(unsigned first, unsigned last) { return (int)syscall(SYS_close_range, first, last, 0); }

static int close_at_once(int kept) {
  if (kept < FIRST_INHERITED_FD) return close_range_of(FIRST_INHERITED_FD, ~0U);
  if (kept > FIRST_INHERITED_FD && close_range_of(FIRST_INHERITED_FD, kept - 1) != 0) return -1;
  return close_range_of(kept + 1, ~0U);
}

static int number_in(const char *name) {
  int number = 0;
  if (*name == 0) return -1;
  for (; *name != 0; name++) {
    if (*name < '0' || *name > '9') return -1;
    number = number * 10 + (*name - '0');
  }
  return number;
}

static int close_page(const char *page, long length, int folder, int kept) {
  int closed = 0;
  for (long at = 0; at < length;) {
    const struct listed_file *file = (const struct listed_file *)(page + at);
    int fd = number_in(file->name);
    if (fd >= FIRST_INHERITED_FD && fd != kept && fd != folder && close(fd) == 0) closed++;
    at += file->length;
  }
  return closed;
}

static int close_listed(int kept) {
  _Alignas(struct listed_file) char page[4096];
  int folder = open("/proc/self/fd", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (folder == -1) return -1;
  int closed;
  do {
    closed = 0;
    lseek(folder, 0, SEEK_SET);
    long length;
    while ((length = syscall(SYS_getdents64, folder, page, sizeof page)) > 0) {
      closed += close_page(page, length, folder, kept);
    }
  } while (closed > 0);
  close(folder);
  return 0;
}

static void close_every_number(int kept) {
  struct rlimit limit;
  if (getrlimit(RLIMIT_NOFILE, &limit) != 0) return;
  for (int fd = FIRST_INHERITED_FD; (rlim_t)fd < limit.rlim_cur; fd++) {
    if (fd != kept) close(fd);
  }
}

void close_inherited(int kept) {
  if (close_at_once(kept) != 0 && close_listed(kept) != 0) close_every_number(kept);
}
#endif

void reset_signals(void) {
  struct sigaction standard = {0};
  standard.sa_handler = SIG_DFL;
  for (int number = 1; number < NSIG; number++) sigaction(number, &standard, NULL);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
}

void use_environment(char **env) {
#if defined(__APPLE__)
  *_NSGetEnviron() = env;
#else
  environ = env;
#endif
}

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
#include <sys/syscall.h>
extern char **environ;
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

void close_inherited(int kept) {
#if defined(__APPLE__)
  struct proc_fdinfo open_fds[MOST_LISTED_FDS];
  int bytes = proc_pidinfo(getpid(), PROC_PIDLISTFDS, 0, open_fds, sizeof open_fds);
  for (int at = 0; at < bytes / (int)sizeof open_fds[0]; at++) {
    int fd = open_fds[at].proc_fd;
    if (fd >= FIRST_INHERITED_FD && fd != kept) close(fd);
  }
#else
  if (kept < FIRST_INHERITED_FD) {
    syscall(SYS_close_range, FIRST_INHERITED_FD, ~0U, 0);
    return;
  }
  if (kept > FIRST_INHERITED_FD) syscall(SYS_close_range, FIRST_INHERITED_FD, kept - 1, 0);
  syscall(SYS_close_range, kept + 1, ~0U, 0);
#endif
}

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

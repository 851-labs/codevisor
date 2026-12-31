#define _GNU_SOURCE
#include "launching.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

enum { STREAMS = 3, READ_END = 0, WRITE_END = 1, HIGHEST_STANDARD_FD = 2, START_FAILED = 127 };

struct pipes {
  int near[STREAMS];
  int far[STREAMS];
};

static void close_all(const int *fds, size_t count) {
  int failure = errno;
  for (size_t at = 0; at < count; at++) {
    if (fds[at] != -1) close(fds[at]);
  }
  errno = failure;
}

static int above_standard(int fd) {
  int moved = fcntl(fd, F_DUPFD_CLOEXEC, HIGHEST_STANDARD_FD + 1);
  int failure = errno;
  close(fd);
  errno = failure;
  return moved;
}

static int open_pipe(int *reading, int *writing) {
  int ends[2];
  if (pipe(ends) != 0) return -1;
  *reading = above_standard(ends[READ_END]);
  *writing = above_standard(ends[WRITE_END]);
  return *reading == -1 || *writing == -1 ? -1 : 0;
}

static int open_pipes(struct pipes *pipes) {
  for (size_t at = 0; at < STREAMS; at++) pipes->near[at] = pipes->far[at] = -1;
  if (open_pipe(&pipes->far[STDIN_FILENO], &pipes->near[STDIN_FILENO]) != 0) return -1;
  if (open_pipe(&pipes->near[STDOUT_FILENO], &pipes->far[STDOUT_FILENO]) != 0) return -1;
  return open_pipe(&pipes->near[STDERR_FILENO], &pipes->far[STDERR_FILENO]);
}

static void report_failure(int report) {
  int failure = errno;
  ssize_t written = write(report, &failure, sizeof failure);
  (void)written;
  _exit(START_FAILED);
}

static void become_program(const struct pipes *pipes, int report, const char *folder, char **argv, char **env, int leads) {
  if (leads) setsid();
  for (int at = 0; at < STREAMS; at++) {
    if (dup2(pipes->far[at], at) == -1) report_failure(report);
  }
  close_inherited(report);
  reset_signals();
  if (folder[0] != 0 && chdir(folder) != 0) report_failure(report);
  use_environment(env);
  execvp(argv[0], argv);
  report_failure(report);
}

static pid_t fork_program(const struct pipes *pipes, int report, const char *folder, char **argv, char **env, int leads) {
  sigset_t all;
  sigset_t before;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  pid_t pid = fork();
  if (pid == 0) become_program(pipes, report, folder, argv, env, leads);
  int failure = errno;
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  errno = failure;
  return pid;
}

static int reported_failure(int reading) {
  int failure = 0;
  ssize_t length;
  do length = read(reading, &failure, sizeof failure);
  while (length == -1 && errno == EINTR);
  return length == sizeof failure ? failure : 0;
}

static void collect(pid_t pid) {
  while (waitpid(pid, NULL, 0) == -1 && errno == EINTR) {
  }
}

static int outcome_of(pid_t pid, int reading) {
  if (pid == -1) return errno;
  int failure = reported_failure(reading);
  if (failure != 0) collect(pid);
  return failure;
}

static pid_t start_program(const struct pipes *pipes, const char *folder, char **argv, char **env, int leads) {
  if (argv == NULL || env == NULL || argv[0] == NULL) {
    errno = EINVAL;
    return -1;
  }
  int reading = -1;
  int report = -1;
  if (open_pipe(&reading, &report) != 0) return -1;
  pid_t pid = fork_program(pipes, report, folder, argv, env, leads);
  int refused = errno;
  close(report);
  errno = refused;
  int failure = outcome_of(pid, reading);
  close(reading);
  errno = failure;
  return failure == 0 ? pid : -1;
}

int32_t codevisor_child_start(const uint8_t *folder, size_t folder_length, const uint8_t *args, size_t args_length,
                              const uint8_t *env, size_t env_length, uint32_t leads, int32_t *streams, size_t count) {
  if (folder_length == 0 || folder[folder_length - 1] != 0 || count != STREAMS) {
    errno = EINVAL;
    return -1;
  }
  struct pipes pipes;
  char **argv = split_words((const char *)args, args_length);
  char **variables = split_words((const char *)env, env_length);
  pid_t pid = -1;
  if (open_pipes(&pipes) == 0) pid = start_program(&pipes, (const char *)folder, argv, variables, leads != 0);
  int failure = errno;
  free(argv);
  free(variables);
  close_all(pipes.far, STREAMS);
  if (pid == -1) close_all(pipes.near, STREAMS);
  for (size_t at = 0; at < STREAMS; at++) streams[at] = pipes.near[at];
  errno = failure;
  return pid;
}

enum { LINK_FD = 3, FIRST_FREE_FD = 4 };

static void become_runner(int link, int report, char **argv, char **env) {
  setsid();
  int moved_report = fcntl(report, F_DUPFD_CLOEXEC, FIRST_FREE_FD);
  if (moved_report == -1 || dup2(link, STDIN_FILENO) == -1) report_failure(report);
  close_inherited(moved_report);
  if (dup2(STDIN_FILENO, LINK_FD) == -1) report_failure(moved_report);
  int nothing = open("/dev/null", O_RDONLY);
  if (nothing == -1 || dup2(nothing, STDIN_FILENO) == -1) report_failure(moved_report);
  close(nothing);
  reset_signals();
  use_environment(env);
  execvp(argv[0], argv);
  report_failure(moved_report);
}

int32_t codevisor_child_start_linked(const uint8_t *args, size_t args_length, const uint8_t *env, size_t env_length, int32_t link) {
  char **argv = split_words((const char *)args, args_length);
  char **variables = split_words((const char *)env, env_length);
  int reading = -1;
  int report = -1;
  pid_t pid = -1;
  if (argv != NULL && variables != NULL && argv[0] != NULL && open_pipe(&reading, &report) == 0) {
    pid = fork();
    if (pid == 0) become_runner(link, report, argv, variables);
  }
  int refused = errno;
  if (report != -1) close(report);
  errno = refused;
  int failure = outcome_of(pid, reading);
  if (reading != -1) close(reading);
  free(argv);
  free(variables);
  errno = failure;
  return failure == 0 && pid != -1 ? pid : -1;
}

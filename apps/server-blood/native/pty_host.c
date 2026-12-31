#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>

#include "launching.h"

#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif

enum { TTY_NAME_BYTES = 128, START_FAILED = 1 };

static struct termios starting_modes(void) {
  struct termios modes = {0};
  modes.c_iflag = ICRNL | IXON | IXANY | IMAXBEL | BRKINT | IUTF8;
  modes.c_oflag = OPOST | ONLCR;
  modes.c_cflag = CREAD | CS8 | HUPCL;
  modes.c_lflag = ICANON | ISIG | IEXTEN | ECHO | ECHOE | ECHOK | ECHOKE | ECHOCTL;
  modes.c_cc[VEOF] = 4;
  modes.c_cc[VEOL] = (cc_t)-1;
  modes.c_cc[VEOL2] = (cc_t)-1;
  modes.c_cc[VERASE] = 0x7f;
  modes.c_cc[VWERASE] = 23;
  modes.c_cc[VKILL] = 21;
  modes.c_cc[VREPRINT] = 18;
  modes.c_cc[VINTR] = 3;
  modes.c_cc[VQUIT] = 0x1c;
  modes.c_cc[VSUSP] = 26;
  modes.c_cc[VSTART] = 17;
  modes.c_cc[VSTOP] = 19;
  modes.c_cc[VLNEXT] = 22;
  modes.c_cc[VDISCARD] = 15;
  modes.c_cc[VMIN] = 1;
#if defined(__APPLE__)
  modes.c_cc[VDSUSP] = 25;
  modes.c_cc[VSTATUS] = 20;
#endif
  cfsetispeed(&modes, B38400);
  cfsetospeed(&modes, B38400);
  return modes;
}

static int name_of_slave(int master, char *name, size_t capacity) {
#if defined(__APPLE__)
  (void)capacity;
  return ioctl(master, TIOCPTYGNAME, name);
#else
  return ptsname_r(master, name, capacity) == 0 ? 0 : -1;
#endif
}

static int open_slave(int master) {
  char name[TTY_NAME_BYTES];
  if (grantpt(master) != 0 || unlockpt(master) != 0) return -1;
  if (name_of_slave(master, name, sizeof name) != 0) return -1;
  return open(name, O_RDWR | O_NOCTTY | O_CLOEXEC);
}

static int prepare_slave(int slave, uint32_t cols, uint32_t rows) {
  struct termios modes = starting_modes();
  struct winsize size = {.ws_col = (unsigned short)cols, .ws_row = (unsigned short)rows};
  if (tcsetattr(slave, TCSANOW, &modes) != 0) return -1;
  return ioctl(slave, TIOCSWINSZ, &size);
}

static int prepare_master(int master) {
  int flags = fcntl(master, F_GETFL, 0);
  if (flags == -1 || fcntl(master, F_SETFL, flags | O_NONBLOCK) == -1) return -1;
  return fcntl(master, F_SETFD, FD_CLOEXEC);
}

static void become_shell(int slave, const char *folder, char **argv, char **env) {
  setsid();
  ioctl(slave, TIOCSCTTY, 0);
  dup2(slave, STDIN_FILENO);
  dup2(slave, STDOUT_FILENO);
  dup2(slave, STDERR_FILENO);
  close_inherited(-1);
  reset_signals();
  if (folder[0] != 0 && chdir(folder) != 0) _exit(START_FAILED);
  use_environment(env);
  execvp(argv[0], argv);
  _exit(START_FAILED);
}

static pid_t fork_shell(int slave, const char *folder, char **argv, char **env) {
  sigset_t all;
  sigset_t before;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  pid_t pid = fork();
  if (pid == 0) become_shell(slave, folder, argv, env);
  int failure = errno;
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  errno = failure;
  return pid;
}

static pid_t start_shell(int master, const char *folder, char **argv, char **env, uint32_t cols, uint32_t rows) {
  if (argv == NULL || env == NULL || argv[0] == NULL) {
    errno = EINVAL;
    return -1;
  }
  int slave = open_slave(master);
  if (slave == -1) return -1;
  pid_t pid = -1;
  if (prepare_slave(slave, cols, rows) == 0 && prepare_master(master) == 0) {
    pid = fork_shell(slave, folder, argv, env);
  }
  int failure = errno;
  close(slave);
  errno = failure;
  return pid;
}

int32_t codevisor_pty_start(const uint8_t *folder, size_t folder_length, const uint8_t *args, size_t args_length,
                            const uint8_t *env, size_t env_length, uint32_t cols, uint32_t rows, int32_t *pid) {
  if (folder_length == 0 || folder[folder_length - 1] != 0) {
    errno = EINVAL;
    return -1;
  }
  int master = posix_openpt(O_RDWR | O_NOCTTY);
  if (master == -1) return -1;

  char **argv = split_words((const char *)args, args_length);
  char **variables = split_words((const char *)env, env_length);
  *pid = start_shell(master, (const char *)folder, argv, variables, cols, rows);
  int failure = errno;
  free(argv);
  free(variables);
  if (*pid > 0) return master;

  close(master);
  errno = failure;
  return -1;
}

int32_t codevisor_pty_resize(int32_t master, uint32_t cols, uint32_t rows) {
  struct winsize size = {.ws_col = (unsigned short)cols, .ws_row = (unsigned short)rows};
  return ioctl(master, TIOCSWINSZ, &size);
}

static size_t copy_name(const char *name, uint8_t *out, size_t capacity) {
  size_t length = strlen(name);
  if (length > capacity) return 0;
  memcpy(out, name, length);
  return length;
}

#if defined(__APPLE__)
static size_t name_of_group(pid_t group, uint8_t *out, size_t capacity) {
  int query[] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, group};
  struct kinfo_proc found;
  size_t size = sizeof found;
  if (sysctl(query, 4, &found, &size, NULL, 0) != 0 || size != sizeof found) return 0;
  return copy_name(found.kp_proc.p_comm, out, capacity);
}
#else
static size_t name_of_group(pid_t group, uint8_t *out, size_t capacity) {
  char path[64];
  char command[4096] = {0};
  snprintf(path, sizeof path, "/proc/%d/cmdline", (int)group);
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd == -1) return 0;
  ssize_t length = read(fd, command, sizeof command - 1);
  close(fd);
  return length <= 0 ? 0 : copy_name(command, out, capacity);
}
#endif

uint64_t codevisor_pty_foreground(int32_t master, uint8_t *out, size_t capacity) {
  pid_t group = tcgetpgrp(master);
  return group <= 0 ? 0 : name_of_group(group, out, capacity);
}

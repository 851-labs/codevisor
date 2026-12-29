#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

typedef struct {
    pid_t pid;
    int input;
    int output;
    int savedInput;
    int savedOutput;
} ReaderProcess;

static ReaderProcess Child = { -1, -1, -1, -1, -1 };

static void CloseEndpoint(int *fd) {
    if (*fd < 0) return;
    close(*fd);
    *fd = -1;
}

static int Duplicate(int fd) {
    if (fcntl(fd, F_GETFD) < 0 && errno == EBADF) {
        int empty = open("/dev/null", O_RDWR);
        if (empty < 0) return -1;
        if (empty != fd) {
            int result = dup2(empty, fd);
            close(empty);
            if (result < 0) return -1;
        }
    }
    return fcntl(fd, F_DUPFD_CLOEXEC, STDERR_FILENO + 1);
}

static int Pair(int fds[2]) {
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, fds)) return 0;
    const int enabled = 1;
    for (int end = 0; end < 2; end++) {
        if (fds[end] <= STDERR_FILENO || fcntl(fds[end], F_SETFD, FD_CLOEXEC) ||
            setsockopt(fds[end], SOL_SOCKET, SO_NOSIGPIPE, &enabled, sizeof(enabled))) return 0;
    }
    return 1;
}

static int ReceiveDeadline(int fd, int seconds) {
    struct timeval period = { .tv_sec = seconds };
    return setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &period, sizeof(period)) == 0;
}

static int SetRoot(posix_spawn_file_actions_t *actions) {
    if (__builtin_available(macOS 26.0, *)) return posix_spawn_file_actions_addchdir(actions, "/");
    return posix_spawn_file_actions_addchdir_np(actions, "/");
}

static pid_t Spawn(const char *file, const char *mode, const char *home, int request, int reply) {
    char userHome[PATH_MAX + 5];
    if (snprintf(userHome, sizeof(userHome), "HOME=%s", home) >= (int)sizeof(userHome)) return -1;
    char *argv[] = { (char *)file, (char *)mode, NULL };
    char *env[] = { userHome, "PATH=/usr/bin:/bin", "LANG=en_US.UTF-8", NULL };
    posix_spawnattr_t attr;
    if (posix_spawnattr_init(&attr)) return -1;
    pid_t pid = -1;
    posix_spawn_file_actions_t actions;
    if (!posix_spawn_file_actions_init(&actions)) {
        if (!posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT) &&
            !SetRoot(&actions) &&
            !posix_spawn_file_actions_adddup2(&actions, request, STDIN_FILENO) &&
            !posix_spawn_file_actions_adddup2(&actions, reply, STDOUT_FILENO) &&
            !posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0)) {
            if (posix_spawn(&pid, file, &actions, &attr, argv, env)) pid = -1;
        }
        posix_spawn_file_actions_destroy(&actions);
    }
    posix_spawnattr_destroy(&attr);
    return pid;
}

static int Reap(ReaderProcess *child, int wait) {
    if (child->pid <= 0) return -1;
    int status = 0;
    pid_t result;
    do {
        result = waitpid(child->pid, &status, wait ? 0 : WNOHANG);
    } while (result < 0 && errno == EINTR);
    if (result == 0) return 0;
    child->pid = -1;
    return result > 0 && WIFEXITED(status) && WEXITSTATUS(status) == 0 ? 1 : -1;
}

static int ObserveExit(pid_t pid, uint64_t limit) {
    int queue = kqueue();
    if (queue < 0) return 0;
    struct kevent wake;
    EV_SET(&wake, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
    int exited = 0;
    if (kevent(queue, &wake, 1, NULL, 0, NULL) == 0) {
        while (1) {
            uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
            if (now >= limit) break;
            uint64_t left = limit - now;
            struct timespec timeout = { left / 1000000000, left % 1000000000 };
            struct kevent event;
            int result = kevent(queue, NULL, 0, &event, 1, &timeout);
            if (result < 0 && errno == EINTR) continue;
            exited = result == 1 && !(event.flags & EV_ERROR) && (event.fflags & NOTE_EXIT);
            break;
        }
    }
    close(queue);
    return exited;
}

static int WaitFor(ReaderProcess *child, unsigned milliseconds) {
    int done = Reap(child, 0);
    if (done) return done;
    uint64_t limit = clock_gettime_nsec_np(CLOCK_MONOTONIC) + milliseconds * 1000000ULL;
    if (ObserveExit(child->pid, limit)) return Reap(child, 1);
    while ((done = Reap(child, 0)) == 0) {
        uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
        if (now >= limit) break;
        uint64_t left = limit - now;
        struct timespec pause = { 0, left < 5000000 ? (long)left : 5000000 };
        nanosleep(&pause, NULL);
    }
    return done;
}

static int Finish(ReaderProcess *child, unsigned grace) {
    CloseEndpoint(&child->input);
    CloseEndpoint(&child->output);
    int done = WaitFor(child, grace);
    if (!done && child->pid > 0) {
        kill(child->pid, SIGTERM);
        if (!WaitFor(child, 350) && child->pid > 0) {
            kill(child->pid, SIGKILL);
            Reap(child, 1);
        }
    }
    CloseEndpoint(&child->savedInput);
    CloseEndpoint(&child->savedOutput);
    return done == 1;
}

int BloodStartChild(const char *file, const char *mode, const char *home) {
    if (Child.savedInput >= 0 || !file || file[0] != '/' || !mode || !*mode || !home || home[0] != '/') return 0;
    int request[2] = { -1, -1 };
    int response[2] = { -1, -1 };
    ReaderProcess next = { -1, -1, -1, Duplicate(STDIN_FILENO), Duplicate(STDOUT_FILENO) };
    int spare = -1;
    if (fcntl(STDERR_FILENO, F_GETFD) == -1 && errno == EBADF) spare = open("/dev/null", O_WRONLY | O_CLOEXEC);
    if (next.savedInput >= 0 && next.savedOutput >= 0 && Pair(request) && Pair(response) &&
        ReceiveDeadline(response[0], 45)) {
        next.pid = Spawn(file, mode, home, request[1], response[1]);
    }
    CloseEndpoint(&spare);
    CloseEndpoint(&request[1]);
    CloseEndpoint(&response[1]);
    next.input = response[0];
    next.output = request[0];
    if (next.pid > 0 && dup2(next.input, STDIN_FILENO) >= 0) {
        if (dup2(next.output, STDOUT_FILENO) >= 0 &&
            fcntl(STDIN_FILENO, F_SETFD, FD_CLOEXEC) == 0 &&
            fcntl(STDOUT_FILENO, F_SETFD, FD_CLOEXEC) == 0) {
            Child = next;
            return 1;
        }
        dup2(next.savedInput, STDIN_FILENO);
        dup2(next.savedOutput, STDOUT_FILENO);
    }
    Finish(&next, 100);
    return 0;
}

int BloodReaderReady(void) {
    return Child.pid > 0 && !Reap(&Child, 0) && ReceiveDeadline(Child.input, 0);
}

void BloodInterruptReader(void) {
    if (Child.input >= 0) shutdown(Child.input, SHUT_RDWR);
    if (Child.output >= 0) shutdown(Child.output, SHUT_RDWR);
}

static int StopChild(unsigned grace) {
    if (Child.savedInput < 0) return 0;
    BloodInterruptReader();
    int input = dup2(Child.savedInput, STDIN_FILENO);
    int output = dup2(Child.savedOutput, STDOUT_FILENO);
    int clean = Finish(&Child, grace);
    return input >= 0 && output >= 0 && clean;
}

int BloodStopChild(void) {
    return StopChild(1000);
}

int BloodCheckChild(const char *path) {
    if (!BloodStartChild(path, "--sanity", "/var/empty")) return 0;
    return StopChild(16000);
}

#pragma once
#include <errno.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <poll.h>
#if defined(__linux__) && !defined(SYS_close_range)
#define SYS_close_range 436
#endif

static int previous_stderr = -1;
static pid_t observer;
static int control = -1;
static struct {
    _Atomic uint64_t steps;
    _Atomic uint8_t flags;
    _Atomic uint64_t server;
} *shared_context;

static void trap_line(const char *line, size_t n, int *state, uint32_t *frames, unsigned *count) {
    if (n >= 12 && !memcmp(line, "blood trap: ", 12)) {
        *state = 1;
        *count = 0;
        return;
    }
    if (*state == 1 && n == 10 && !memcmp(line, "backtrace:", 10)) {
        *state = 2;
        return;
    }
    if (*state != 2 || *count >= 64 || n < 7 || memcmp(line, "  #", 3)) {
        *state = 0;
        return;
    }
    size_t i = 3;
    while (i + 2 < n && memcmp(line + i, "(0x", 3)) i++;
    if (i + 4 >= n || line[n - 1] != ')' || n - i > 20) return;
    uintptr_t pc = 0;
    for (i += 3; i < n - 1; i++) {
        unsigned digit = line[i] - '0';
        if (digit > 9) {
            if (line[i] < 'a' || line[i] > 'f') return;
            digit = line[i] - 'a' + 10;
        }
        pc = (pc << 4) | digit;
    }
    if (pc > first && pc <= last && pc - base <= UINT32_MAX)
        frames[(*count)++] = (uint32_t)(pc - base - 1);
}
static void observe(int input, int output, int stop) {
    char chunk[4096], line[1024];
    uint32_t frames[64];
    unsigned count = 0;
    size_t used = 0;
    int state = 0;
    for (;;) {
        struct pollfd fds[] = {{ .fd = input, .events = POLLIN }, { .fd = stop, .events = POLLIN }};
        int result = poll(fds, 2, -1);
        if (result < 0 && errno == EINTR) continue;
        if (result < 0 || !(fds[0].revents & POLLIN)) break;
        ssize_t n = read(input, chunk, sizeof chunk);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        for (ssize_t i = 0; i < n; i++) {
            if (chunk[i] == '\n') {
                if (used < sizeof line) trap_line(line, used, &state, frames, &count);
                used = 0;
            } else if (used < sizeof line) line[used++] = chunk[i];
        }
        ssize_t sent = write(STDERR_FILENO, chunk, (size_t)n);
        (void)sent;
    }
    if (count && lseek(output, 0, SEEK_END) == 0) {
        size_t length = encode(line, 3, build, atomic_load(&shared_context->steps), atomic_load(&shared_context->flags),
                               atomic_load(&shared_context->server), frames, count);
        ssize_t sent = write(output, line, length);
        (void)sent;
    }
    _exit(0);
}
static int observer_pipe(int ends[2]) {
#ifdef __APPLE__
    if (pipe(ends)) return -1;
    if (fcntl(ends[0], F_SETFD, FD_CLOEXEC) || fcntl(ends[1], F_SETFD, FD_CLOEXEC)) {
        close(ends[0]);
        close(ends[1]);
        return -1;
    }
    return 0;
#else
    return pipe2(ends, O_CLOEXEC);
#endif
}
static int start_observer(int fd) {
    int ends[2], done[2];
    if (observer_pipe(ends)) return 0;
    if (observer_pipe(done)) { close(ends[0]); close(ends[1]); return 0; }
    previous_stderr = fcntl(STDERR_FILENO, F_DUPFD_CLOEXEC, 3);
    if (previous_stderr < 0) goto failed;
    shared_context = mmap(NULL, sizeof *shared_context, PROT_READ | PROT_WRITE, MAP_ANON | MAP_SHARED, -1, 0);
    if (shared_context == MAP_FAILED) goto failed;
    observer = fork();
    if (observer == 0) {
        close(ends[1]);
        if (dup2(ends[0], 0) < 0 || dup2(fd, 1) < 0 || dup2(done[0], 3) < 0) _exit(1);
#ifdef __linux__
        if (syscall(SYS_close_range, 4, ~0U, 0) < 0)
#endif
            for (int i = 4; i < 65536; i++) close(i);
        observe(0, 1, 3);
    }
    if (observer < 0 || dup2(ends[1], STDERR_FILENO) < 0) goto failed;
    close(ends[0]);
    close(ends[1]);
    close(done[0]);
    control = done[1];
    return 1;
failed:
    close(done[0]);
    close(done[1]);
    close(ends[0]);
    close(ends[1]);
    if (previous_stderr >= 0) close(previous_stderr);
    previous_stderr = -1;
    if (shared_context && shared_context != MAP_FAILED) munmap(shared_context, sizeof *shared_context);
    shared_context = NULL;
    return 0;
}
static void end_observer(void) {
    if (previous_stderr < 0) return;
    dup2(previous_stderr, STDERR_FILENO);
    close(previous_stderr);
    previous_stderr = -1;
    close(control);
    control = -1;
    munmap(shared_context, sizeof *shared_context);
    shared_context = NULL;
    while (waitpid(observer, NULL, 0) < 0 && errno == EINTR) {}
}

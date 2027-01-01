#define _GNU_SOURCE
#include <errno.h>
#include <sys/syscall.h>
#include <time.h>
#include <ucontext.h>
#include <limits.h>
#include <fcntl.h>
#include <link.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>
#include <sys/uio.h>
#include <unistd.h>

static uintptr_t base, first, last;
static int image(struct dl_phdr_info *info, size_t size, void *arg) {
    (void)size;
    (void)arg;
    if (*info->dlpi_name) return 0;
    base = info->dlpi_addr;
    for (int i = 0; i < info->dlpi_phnum; i++) {
        const ElfW(Phdr) *p = &info->dlpi_phdr[i];
        if (p->p_type == PT_LOAD && (p->p_flags & PF_X)) {
            first = base + p->p_vaddr;
            last = first + p->p_memsz;
            return 1;
        }
    }
    return 0;
}
static _Atomic int pending = -1;
static _Atomic uint64_t steps;
static _Atomic uint8_t flags;
static _Atomic uint64_t server;
static uint64_t build;
#include <sys/utsname.h>
extern uint32_t ui_renderer_vendor(void) __attribute__((weak));
static unsigned graphics;
static uint64_t kernel;
static uint64_t kernel_version(void) {
    struct utsname system;
    if (uname(&system)) return 0;
    const char *p = system.release;
    uint64_t version = 0;
    for (int i = 0; i < 3; i++) {
        if (i && *p++ != '.') return 0;
        if (*p < '0' || *p > '9') return 0;
        unsigned n = 0;
        while (*p >= '0' && *p <= '9') {
            n = n * 10 + (*p++ - '0');
            if (n >= 1000000) return 0;
        }
        version = version * 1000000 + n;
    }
    return version + 1;
}
static unsigned adapter(void) {
    switch (ui_renderer_vendor ? ui_renderer_vendor() : 0) {
        case 0x1002: return 1;
        case 0x8086: return 2;
        case 0x10de: return 3;
        case UINT32_MAX: return 4;
        default: return 0;
    }
}
#define CV_SYSTEM_CONTEXT
#include "record.h"
#include "traps.h"
#include "unwind.h"
static size_t trace(char record[1024], int kind, void *opaque) {
    uint32_t frames[64];
    ucontext_t *context = opaque;
#if defined(__x86_64__)
    uintptr_t pc = context->uc_mcontext.gregs[REG_RIP];
    uintptr_t fp = context->uc_mcontext.gregs[REG_RBP];
#elif defined(__aarch64__)
    uintptr_t pc = context->uc_mcontext.pc;
    uintptr_t fp = context->uc_mcontext.regs[29];
#endif
    unsigned count = unwind_local(context, frames);
    for (int i = count ? 64 : 0; i < 64; i++) {
        if (pc >= first && pc < last && pc - base <= UINT32_MAX) {
            frames[count++] = pc - base;
        }
        uintptr_t pair[2];
        struct iovec dst = { pair, sizeof pair }, src = { (void *)fp, sizeof pair };
        if (process_vm_readv(getpid(), &dst, 1, &src, 1, 0) != sizeof pair || pair[0] <= fp) break;
        fp = pair[0];
        pc = pair[1] - 1;
    }
    return encode(record, kind, build, atomic_load(&steps), atomic_load(&flags),
                  atomic_load(&server), frames, count);
}
uint64_t cv_report_failure(uint8_t kind, uint8_t *out, uint64_t room) {
    ucontext_t context;
    if (room < 1024 || atomic_load(&pending) < 0 || getcontext(&context) != 0) return 0;
    return trace((char *)out, kind, &context);
}
static void save_record(int fd, int kind, void *opaque) {
    if (fd >= 0) {
        char record[1024];
        size_t length = trace(record, kind, opaque);
        ssize_t written = write(fd, record, length);
        (void)written;
    }
}
static void capture(int number, siginfo_t *info, void *opaque) {
    (void)info;
    save_record(atomic_exchange(&pending, -1), 4, opaque);
    raise(number);
}
static const int faults[] = { SIGSEGV, SIGBUS, SIGILL, SIGABRT, SIGFPE, SIGTRAP };
static struct sigaction previous[sizeof faults / sizeof *faults];
static char file[PATH_MAX];
static size_t installed;
static timer_t timer;
static int alarm_signal;
static _Atomic uint64_t deadline;
static uint64_t monotonic_ns(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}
static void sample_window(int sig, siginfo_t *info, void *context) {
    (void)sig;
    int saved = errno;
    uint64_t due = atomic_load(&deadline);
    if (info->si_code == SI_TIMER && due && monotonic_ns() >= due) {
        int fd = atomic_exchange(&pending, -1);
        if (fd >= 0) {
            save_record(fd, 5, context);
            close(fd);
        }
    }
    errno = saved;
}
static void watch_window(void) {
    int sig = SIGRTMAX;
    struct sigaction current;
    if (sigaction(sig, NULL, &current) || current.sa_handler != SIG_DFL) return;
    struct sigevent event = { .sigev_notify = SIGEV_THREAD_ID, .sigev_signo = sig };
    event._sigev_un._tid = syscall(SYS_gettid);
    if (timer_create(CLOCK_MONOTONIC, &event, &timer)) return;
    struct sigaction action = { .sa_sigaction = sample_window, .sa_flags = SA_SIGINFO | SA_RESTART };
    sigemptyset(&action.sa_mask);
    if (sigaction(sig, &action, NULL)) {
        timer_delete(timer);
        return;
    }
    alarm_signal = sig;
}
void cv_report_busy(int active) {
    if (!alarm_signal) return;
    struct itimerspec when = {0};
    uint64_t due = active ? monotonic_ns() + 5000000000ULL : 0;
    atomic_store(&deadline, due);
    when.it_value.tv_sec = due / 1000000000;
    when.it_value.tv_nsec = due % 1000000000;
    timer_settime(timer, TIMER_ABSTIME, &when, NULL);
}

void cv_report_flags(uint8_t value) {
    atomic_store(&flags, value);
    if (shared_context) atomic_store(&shared_context->flags, value);
}
void cv_report_server(uint64_t value) {
    atomic_store(&server, value);
    if (shared_context) atomic_store(&shared_context->server, value);
}
void cv_report_note(uint8_t step) {
    if (atomic_load(&pending) >= 0 && step >= 1 && step <= 36)
        atomic_store(&steps, (atomic_load(&steps) << 8) | step);
    if (shared_context) atomic_store(&shared_context->steps, atomic_load(&steps));
}
void cv_report_stop(void) {
    if (alarm_signal) {
        cv_report_busy(0);
        timer_delete(timer);
        signal(alarm_signal, SIG_DFL);
        alarm_signal = 0;
    }
    int fd = atomic_exchange(&pending, -1);
    while (installed) {
        size_t i = --installed;
        sigaction(faults[i], &previous[i], NULL);
    }
    if (fd >= 0) {
        unlink(file);
        close(fd);
    }
    end_observer();
    atomic_store(&steps, 0);
    cv_report_flags(0);
    cv_report_server(0);
}
int cv_report_start(const unsigned char *path, size_t length, uint64_t number) {
    if (installed || !number || !length || length >= sizeof file || memchr(path, 0, length)) return 0;
    if (!dl_iterate_phdr(image, NULL)) return 0;
    memcpy(file, path, length);
    file[length] = 0;
    int fd = open(file, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return 0;
    build = number;
    kernel = kernel_version();
    graphics = adapter();
    prepare_unwind();
    if (fd > 2) start_observer(fd);
    atomic_store(&pending, fd);
    struct sigaction action = { .sa_sigaction = capture, .sa_flags = SA_SIGINFO | SA_RESETHAND };
    sigemptyset(&action.sa_mask);
    for (size_t i = 0; i < sizeof faults / sizeof *faults; i++) {
        if (sigaction(faults[i], &action, &previous[i]) < 0) {
            cv_report_stop();
            return 0;
        }
        installed++;
    }
    watch_window();
    return 1;
}

void cv_report_fault(uint8_t kind) {
    ucontext_t context;
    if (kind >= 1 && kind <= 5 && getcontext(&context) == 0) {
        int fd = atomic_exchange(&pending, -1);
        if (fd >= 0) {
            save_record(fd, kind, &context);
            close(fd);
        }
    }
}

uint64_t cv_report_packaged(char *out, size_t room) {
    char path[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", path, sizeof path);
    if (n <= 0 || (size_t)n >= sizeof path) return room;
    path[n] = 0;
    char *file = strrchr(path, '/');
    if (!file || sizeof "/report-build.json" > (size_t)(path + sizeof path - file)) return room;
    memcpy(file, "/report-build.json", sizeof "/report-build.json");
    int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return errno == ENOENT ? 0 : room;
    ssize_t size = read(fd, out, room);
    close(fd);
    return size > 0 ? (size_t)size : room;
}

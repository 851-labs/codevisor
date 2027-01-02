#define _DARWIN_C_SOURCE
#include <CoreFoundation/CoreFoundation.h>
#include <stdio.h>
#include <mach/mach_vm.h>
#include <time.h>
#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <execinfo.h>
#include <fcntl.h>
#include <limits.h>
#include <mach/mach.h>
#include <mach-o/dyld.h>
#include <mach-o/getsect.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <string.h>
#include <sys/ucontext.h>
#include <unistd.h>
#include <sys/sysctl.h>

static uint64_t kernel;
static unsigned graphics;
#define CV_SYSTEM_CONTEXT
#include "../linux/record.h"

static uint64_t system_version(void) {
    char text[32] = {0};
    size_t size = sizeof text - 1;
    unsigned major = 0, minor = 0, patch = 0;
    if (sysctlbyname("kern.osproductversion", text, &size, NULL, 0)) return 0;
    if (sscanf(text, "%5u.%5u.%5u", &major, &minor, &patch) < 1) return 0;
    return (major * 1000000ULL + minor) * 1000000ULL + patch + 1;
}
#ifdef __arm64__
enum { MAC_GRAPHICS = 5 };
#else
enum { MAC_GRAPHICS = 0 };
#endif

static _Atomic int pending = -1;
static _Atomic uint64_t steps;
static _Atomic uint8_t flags;
static _Atomic uint64_t server;
static uint64_t build;
static uintptr_t base, first, last;
#include "../linux/traps.h"
static char file[PATH_MAX];
static int faults[] = { SIGSEGV, SIGBUS, SIGILL, SIGABRT, SIGFPE, SIGTRAP, SIGSYS };
static struct sigaction previous[sizeof faults / sizeof *faults];
static unsigned installed;
static dispatch_source_t timer;
static pthread_t window;

static size_t trace(char record[1024], unsigned kind, uintptr_t pc, uintptr_t fp) {
    uint32_t frames[64];
    unsigned count = 0;
    for (unsigned i = 0; i < 64; i++) {
        if (pc >= first && pc < last && pc - base <= UINT32_MAX) frames[count++] = pc - base;
        uintptr_t pair[2];
        mach_vm_size_t size;
        if (mach_vm_read_overwrite(mach_task_self(), fp, sizeof pair, (mach_vm_address_t)pair, &size) != KERN_SUCCESS ||
            size != sizeof pair || pair[0] <= fp) break;
        fp = pair[0];
        pc = (pair[1] & 0x0000ffffffffffffULL) - 1;
    }
    return encode(record, kind, build, atomic_load(&steps), atomic_load(&flags),
                  atomic_load(&server), frames, count);
}
uint64_t cv_report_failure(uint8_t kind, uint8_t *out, uint64_t room) {
    if (room < 1024 || atomic_load(&pending) < 0) return 0;
    return trace((char *)out, kind, (uintptr_t)__builtin_return_address(0), (uintptr_t)__builtin_frame_address(0));
}
static void save(unsigned kind, uintptr_t pc, uintptr_t fp) {
    int fd = atomic_exchange(&pending, -1);
    if (fd < 0) return;
    char record[1024];
    size_t length = trace(record, kind, pc, fp);
    ssize_t written = write(fd, record, length);
    (void)written;
    close(fd);
}
static void capture(int number, siginfo_t *info, void *opaque) {
    (void)info;
    ucontext_t *context = opaque;
#ifdef __arm64__
    save(4, __darwin_arm_thread_state64_get_pc(context->uc_mcontext->__ss),
         __darwin_arm_thread_state64_get_fp(context->uc_mcontext->__ss));
#else
    save(4, context->uc_mcontext->__ss.__rip, context->uc_mcontext->__ss.__rbp);
#endif
    raise(number);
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
void cv_report_fault(uint8_t kind) {
    save(kind, (uintptr_t)__builtin_return_address(0), (uintptr_t)__builtin_frame_address(0));
}
static _Atomic uint64_t due;
static void sample(void *arg) {
    (void)arg;
    uint64_t deadline = atomic_load(&due);
    if (!deadline || clock_gettime_nsec_np(CLOCK_UPTIME_RAW) < deadline) return;
    thread_t thread = pthread_mach_thread_np(window);
#ifdef __arm64__
    arm_thread_state64_t state;
    mach_msg_type_number_t count = ARM_THREAD_STATE64_COUNT;
    if (thread_get_state(thread, ARM_THREAD_STATE64, (thread_state_t)&state, &count) == KERN_SUCCESS)
        save(5, __darwin_arm_thread_state64_get_pc(state), __darwin_arm_thread_state64_get_fp(state));
#else
    x86_thread_state64_t state;
    mach_msg_type_number_t count = x86_THREAD_STATE64_COUNT;
    if (thread_get_state(thread, x86_THREAD_STATE64, (thread_state_t)&state, &count) == KERN_SUCCESS)
        save(5, state.__rip, state.__rbp);
#endif
}
void cv_report_busy(int active) {
    if (!timer) return;
    atomic_store(&due, active ? clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + 5 * NSEC_PER_SEC : 0);
    dispatch_source_set_timer(timer, active ? dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC) : DISPATCH_TIME_FOREVER,
                              DISPATCH_TIME_FOREVER, 0);
}
static dispatch_queue_t queue;
static void drain(void *ignored) { (void)ignored; }
void cv_report_stop(void) {
    if (timer) {
        cv_report_busy(0);
        dispatch_source_cancel(timer);
        dispatch_sync_f(queue, NULL, drain);
        dispatch_release(timer);
        dispatch_release(queue);
        timer = NULL;
    }
    int fd = atomic_exchange(&pending, -1);
    while (installed) {
        unsigned i = --installed;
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
int cv_report_start(const char *path, size_t length, uint64_t number) {
    if (installed || !number || !length || length >= sizeof file || memchr(path, 0, length)) return 0;
    base = (uintptr_t)_dyld_get_image_header(0);
    unsigned long size;
    first = (uintptr_t)getsectiondata((const struct mach_header_64 *)base, "__TEXT", "__text", &size);
    if (!first) return 0;
    last = first + size;
    memcpy(file, path, length);
    file[length] = 0;
    int fd = open(file, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return 0;
    build = number;
    kernel = system_version();
    graphics = MAC_GRAPHICS;
    if (fd > 2) start_observer(fd);
    atomic_store(&pending, fd);
    struct sigaction action = { .sa_sigaction = capture, .sa_flags = SA_SIGINFO | SA_RESETHAND };
    sigemptyset(&action.sa_mask);
    for (unsigned i = 0; i < sizeof faults / sizeof *faults; i++) {
        if (sigaction(faults[i], &action, &previous[i])) {
            cv_report_stop();
            return 0;
        }
        installed++;
    }
    window = pthread_self();
    queue = dispatch_queue_create("report", DISPATCH_QUEUE_SERIAL);
    timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
    dispatch_source_set_event_handler_f(timer, sample);
    dispatch_resume(timer);
    return 1;
}
uint64_t cv_report_symbol(uint32_t pc, char *out, size_t room) {
    uintptr_t image = (uintptr_t)_dyld_get_image_header(0);
    Dl_info info;
    if (!dladdr((void *)(image + pc), &info) || (uintptr_t)info.dli_fbase != image || !info.dli_sname) return 0;
    const char *name = info.dli_sname;
    if (!strncmp(name, "blood$", 6)) {
        name += 6;
        const char *separator = strchr(name, '_');
        if (separator && !strncmp(separator + 1, "client.", 7)) name = separator + 1;
    }
    size_t n = strcspn(name, "$");
    if (n > room || n != strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.")) return 0;
    memcpy(out, name, n);
    return n;
}

uint64_t cv_report_packaged(char *out, size_t room) {
    CFBundleRef app = CFBundleGetMainBundle();
    if (!app || !CFBundleGetIdentifier(app)) return 0;
    CFTypeRef version = CFBundleGetValueForInfoDictionaryKey(app, CFSTR("CFBundleShortVersionString"));
    CFTypeRef number = CFBundleGetValueForInfoDictionaryKey(app, CFSTR("CFBundleVersion"));
    char v[32], b[24];
    if (!version || !number || CFGetTypeID(version) != CFStringGetTypeID() ||
        CFGetTypeID(number) != CFStringGetTypeID() ||
        !CFStringGetCString(version, v, sizeof v, kCFStringEncodingASCII) ||
        !CFStringGetCString(number, b, sizeof b, kCFStringEncodingASCII) ||
        strspn(v, "0123456789.") != strlen(v) || strspn(b, "0123456789") != strlen(b)) return room;
    int n = snprintf(out, room, "{\"version\":\"%s\",\"number\":\"%s\",\"system\":\"macOS\"}", v, b);
    return n > 0 ? (size_t)n : room;
}

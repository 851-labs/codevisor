#include <execinfo.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

enum { Count = 7, Frames = 64, LongestReport = 3, StackSize = 64 * 1024 };
static const int crashes[Count] = {SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGSEGV, SIGSYS, SIGTRAP};
static struct sigaction usual[Count];
static char report[PATH_MAX];
static char stack[StackSize];

static void endQuietly(int crash) {
    signal(SIGALRM, SIG_DFL);
    alarm(LongestReport);
    int file = open(report, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (file >= 0) {
        void *frames[Frames];
        backtrace_symbols_fd(frames, backtrace(frames, Frames), file);
        close(file);
    }
    _exit(128 + crash);
}

void installed_crash_quietly(const uint8_t *path, size_t length) {
    if (length >= sizeof report) return;
    memcpy(report, path, length);
    report[length] = 0;
    sigaltstack(&(stack_t){.ss_sp = stack, .ss_size = StackSize}, NULL);
    struct sigaction quiet = {.sa_handler = endQuietly, .sa_flags = SA_ONSTACK | SA_RESETHAND};
    sigfillset(&quiet.sa_mask);
    sigdelset(&quiet.sa_mask, SIGALRM);
    for (int each = 0; each < Count; each++) sigaction(crashes[each], &quiet, &usual[each]);
}

void installed_crash_as_usual(void) {
    for (int each = 0; each < Count; each++) sigaction(crashes[each], &usual[each], NULL);
}

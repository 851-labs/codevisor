// The clocks of the app, and what is known of each frame, for ../window/probe.blood.
#define _GNU_SOURCE
#include "host.h"
#include <linux/perf_event.h>
#include <stdatomic.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

enum { RECEIPTS = 1024 };
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static FrameReceipt receipts[RECEIPTS];
static uint64_t written, taken;
static atomic_bool measures, pictures_late;
// Where the clocks stand, or 0 while they go on, and the time that a capture took and the app never sees.
static _Atomic uint64_t stopped_ns, hidden_ns;

uint64_t blood_ui_probe_clock(void) {
    const uint64_t stopped = atomic_load(&stopped_ns);
    if (stopped) return stopped;
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint64_t)now.tv_sec * 1000000000uLL + (uint64_t)now.tv_nsec;
}
uint64_t host_now(void) {
    const uint64_t stopped = atomic_load(&stopped_ns);
    return stopped ? stopped : blood_ui_probe_clock() - atomic_load(&hidden_ns);
}
uint64_t blood_ui_now_ns(void) { return host_now(); }
void blood_ui_hide_time(uint64_t ns) { atomic_fetch_add(&hidden_ns, ns); }
void blood_ui_stop_clock(uint64_t ns) { atomic_store(&stopped_ns, ns); }
bool host_clock_stands(void) { return atomic_load(&stopped_ns) != 0u; }

void blood_ui_late_pictures(uint64_t on) { atomic_store(&pictures_late, on != 0u); }
UiPicturesCome host_pictures(void) { return atomic_load(&pictures_late) ? UI_PICTURES_LATER : UI_PICTURES_AT_ONCE; }

void blood_ui_probe_enable(uint64_t on) { atomic_store(&measures, on != 0u); }
void probe_frame(UiRenderer *renderer) {
    (void)renderer;
    if (!atomic_load(&measures)) return;
    pthread_mutex_lock(&mu);
    written++;
    receipts[written % RECEIPTS] = (FrameReceipt){ .seq = written, .submit_ns = blood_ui_probe_clock() };
    pthread_mutex_unlock(&mu);
}
uint64_t blood_ui_probe_count(void) {
    pthread_mutex_lock(&mu);
    const uint64_t n = written;
    pthread_mutex_unlock(&mu);
    return n;
}
uint64_t blood_ui_probe_read(FrameReceipt *out, uint64_t cap) {
    uint64_t n = 0;
    pthread_mutex_lock(&mu);
    if (written - taken > RECEIPTS) taken = written - RECEIPTS;
    while (n < cap && taken < written) out[n++] = receipts[++taken % RECEIPTS];
    pthread_mutex_unlock(&mu);
    return n;
}

// Counts from the first call on, in this thread and those it starts. 0 where the kernel doesn't let a program count.
uint64_t blood_ui_probe_instructions(void) {
    static atomic_int counter = -2;
    if (atomic_load(&counter) == -2) {
        struct perf_event_attr what = {
            .type = PERF_TYPE_HARDWARE, .size = sizeof what, .config = PERF_COUNT_HW_INSTRUCTIONS, .inherit = 1, .exclude_kernel = 1, .exclude_hv = 1,
        };
        atomic_store(&counter, (int)syscall(SYS_perf_event_open, &what, 0, -1, -1, PERF_FLAG_FD_CLOEXEC));
    }
    uint64_t n = 0;
    return atomic_load(&counter) >= 0 && read(atomic_load(&counter), &n, sizeof n) == sizeof n ? n : 0u;
}

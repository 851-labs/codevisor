// The frame records behind probe_mac.h. Metal reports from threads of its own, so a lock guards them.
#import <Foundation/Foundation.h>
#import <os/lock.h>
#include <libproc.h>
#include <time.h>
#include <unistd.h>
#include "probe_mac.h"

#define PROBE_CAP 1024u
#define PROBE_LATE_NS 250000000ull

bool g_ui_probe_on = false;
uint64_t g_ui_probe_draws = 0;
uint64_t g_ui_probe_wait_ns = 0;
_Atomic uint64_t g_ui_clock_skew_ns = 0;
_Atomic uint64_t g_ui_clock_stopped_ns = 0;
atomic_bool g_ui_pictures_late = false;

typedef struct { UiProbeFrame frame; bool gpu_done, shown_done; } Record;
static os_unfair_lock g_lock = OS_UNFAIR_LOCK_INIT;
static Record g_records[PROBE_CAP];
static uint64_t g_seq = 0, g_read = 0;

uint64_t ui_probe_clock(void) { return atomic_load(&g_ui_clock_stopped_ns) ?: clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

// The record of `seq`, or NULL once newer frames took its place. Call with the lock held.
static Record *record_of(uint64_t seq) {
    Record *r = &g_records[seq % PROBE_CAP];
    return r->frame.seq == seq ? r : NULL;
}

void ui_probe_frame(id<MTLCommandBuffer> cb, id<MTLDrawable> drawable) {
    if (__builtin_expect(!g_ui_probe_on, 1)) return;
    os_unfair_lock_lock(&g_lock);
    uint64_t seq = ++g_seq;
    g_records[seq % PROBE_CAP] = (Record){ .frame = {
        .seq = seq, .submit_ns = ui_probe_clock(), .wait_ns = g_ui_probe_wait_ns, .draws = g_ui_probe_draws },
        .shown_done = drawable == nil }; // without a drawable nobody tells when it is shown
    os_unfair_lock_unlock(&g_lock);
    [cb addCompletedHandler:^(id<MTLCommandBuffer> done) {
        double seconds = done.GPUEndTime - done.GPUStartTime;
        os_unfair_lock_lock(&g_lock);
        Record *r = record_of(seq);
        if (r) { r->frame.gpu_ns = seconds > 0 ? (uint64_t)(seconds * 1e9) : 0; r->gpu_done = true; }
        os_unfair_lock_unlock(&g_lock);
    }];
    [drawable addPresentedHandler:^(id<MTLDrawable> d) {
        double at = d.presentedTime;
        os_unfair_lock_lock(&g_lock);
        Record *r = record_of(seq);
        if (r) { r->frame.shown_ns = at > 0 ? (uint64_t)(at * 1e9) : 0; r->shown_done = true; }
        os_unfair_lock_unlock(&g_lock);
    }];
}

// The record is there already, so it takes the time itself.
void ui_probe_waited(uint64_t since) {
    if (!since) return;
    uint64_t waited = ui_probe_clock() - since;
    os_unfair_lock_lock(&g_lock);
    Record *r = record_of(g_seq);
    if (r) r->frame.wait_ns += waited;
    os_unfair_lock_unlock(&g_lock);
}

// Starts or stops the records.
void blood_ui_probe_enable(uint64_t on) { g_ui_probe_on = on != 0; }

// How many frames have been handed to the GPU since the start.
uint64_t blood_ui_probe_count(void) { return g_seq; }

uint64_t blood_ui_probe_instructions(void) {
    struct rusage_info_v4 used = {0};
    return proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&used) == 0 ? used.ri_instructions : 0;
}

// Moves finished records into `out`, oldest first. A frame that Metal says nothing about for a
// quarter of a second is given as it is.
uint64_t blood_ui_probe_read(UiProbeFrame *out, uint64_t cap) {
    uint64_t n = 0, now = ui_probe_clock();
    os_unfair_lock_lock(&g_lock);
    if (g_seq - g_read > PROBE_CAP) g_read = g_seq - PROBE_CAP;
    while (n < cap && g_read < g_seq) {
        Record *r = record_of(g_read + 1);
        if (r && !(r->gpu_done && r->shown_done) && now - r->frame.submit_ns < PROBE_LATE_NS) break;
        if (r) out[n++] = r->frame;
        g_read++;
    }
    os_unfair_lock_unlock(&g_lock);
    return n;
}

uint64_t blood_ui_probe_clock(void) { return ui_probe_clock(); }

// Hides `ns` nanoseconds that just passed from every timestamp the app gets from now on.
void blood_ui_hide_time(uint64_t ns) { atomic_fetch_add(&g_ui_clock_skew_ns, ns); }

// Every clock of the app shows `ns` until the next call. 0 lets them go on.
void blood_ui_stop_clock(uint64_t ns) { atomic_store(&g_ui_clock_stopped_ns, ns); }

// For the bench, before its windows open: pictures come late in a window without a screen, too.
void blood_ui_late_pictures(uint64_t on) { atomic_store(&g_ui_pictures_late, on != 0); }

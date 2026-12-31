// Host clock and submission receipts. GPU timing stays zero unless provided by the renderer.
typedef struct {
    uint64_t seq, submit_ns, shown_ns, wait_ns, gpu_ns, draws;
} Receipt;
static Receipt receipts[1024];
static uint64_t submitted, consumed;
static bool measuring;
void blood_ui_probe_enable(uint64_t on) { measuring = on != 0; }
uint64_t blood_ui_probe_count(void) { return submitted; }
uint64_t blood_ui_probe_instructions(void) { return 0; }
void blood_ui_hide_time(uint64_t ns) { hidden_ns += ns; }
void blood_ui_stop_clock(uint64_t ns) { stopped_ns = ns; }
uint64_t blood_ui_probe_clock(void) { uint64_t stopped = stopped_ns; return stopped ? stopped : real_ns(); }
void blood_ui_late_pictures(uint64_t on) {}
static void record_submission(void) {
    if (!measuring)
        return;
    ++submitted;
    receipts[submitted % 1024] = (Receipt){.seq = submitted, .submit_ns = blood_ui_probe_clock()};
}
uint64_t blood_ui_probe_read(Receipt *out, uint64_t cap) {
    if (submitted - consumed > 1024)
        consumed = submitted - 1024;
    uint64_t n = 0;
    while (n < cap && consumed < submitted)
        out[n++] = receipts[++consumed % 1024];
    return n;
}

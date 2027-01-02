// The display link stays on for one refresh after a single frame, and off after one that only a timer asked for.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#include "shell_mac.m"
#include "harness.h"

static bool runs_after(uint64_t flags) {
    (void)blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
                                 NULL, 0u, flags);
    BORROW_SHELL(s, g_host);
    return s->link_running;
}

static void settle(void) {
    HostEvent some[64];
    for (int i = 0; i < 20; i++) (void)blood_ui_poll(g_host, 10u, some, 64u);
}

int main(void) {
    @autoreleasepool {
        start();
        settle();
        enum { PAINT = 2u };
        CHECK(!runs_after(PAINT | UI_PRESENT_TIMER), "the display link runs for a timer");
        CHECK(runs_after(PAINT), "scrolling has nothing to follow");
        settle();
        CHECK(!runs_after(PAINT | UI_PRESENT_TIMER));
        // A motion that a timer begins goes on by itself.
        CHECK(runs_after(PAINT | UI_PRESENT_TIMER | 1u), "a motion stands still");
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

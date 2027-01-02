// How often a window that nobody can see wakes the app while something moves in it.
#include "harness.h"
#import <objc/runtime.h>

static NSWindowOcclusionState unseen(id self, SEL _cmd) { (void)self; (void)_cmd; return 0; }

static void present(bool moves) {
    CHECK(blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
                                 NULL, 0u, moves ? 1u : 0u) == 0u);
}

// The ticks of `seconds`, each answered with a frame, as the app does.
static int ticks(double seconds, bool moves) {
    int n = 0;
    HostEvent some[64];
    for (double end = NSProcessInfo.processInfo.systemUptime + seconds; NSProcessInfo.processInfo.systemUptime < end;) {
        uint64_t got = blood_ui_poll(g_host, 20u, some, 64u);
        bool ticked = false;
        for (uint64_t i = 0u; i < got; i++) ticked = ticked || some[i].kind == UI_INBOX_EV_TICK;
        if (!ticked) continue;
        n++;
        present(moves);
    }
    return n;
}

int main(void) {
    @autoreleasepool {
        start();
        setenv("MISO_BACKGROUND", "rest", 1);
        class_replaceMethod(g_window.class, @selector(occlusionState), (IMP)unseen, "Q@:");
        [g_window.delegate windowDidChangeOcclusionState:[NSNotification notificationWithName:@"Test" object:g_window]];
        take(UI_EV_SEEN);
        CHECK(g_count == 1u && g_got[0].a == 0, "the app doesn't hear that nobody sees it");

        present(true);
        int first = ticks(0.8, true);
        CHECK(first >= 3 && first <= 8, "%d", first);
        (void)ticks(2.5, true);
        int later = ticks(3.0, true);
        CHECK(later >= 1 && later <= 4, "%d", later);

        // Nothing moves, so nothing wakes. The next motion starts quickly again.
        (void)ticks(1.2, false);
        CHECK(ticks(0.5, false) == 0);
        present(true);
        int again = ticks(0.8, true);
        CHECK(again >= 3, "%d", again);
        CHECK(blood_ui_set_visible(g_host, 1u));
        take(UI_EV_SEEN);
        CHECK(g_count >= 1u && g_got[0].a == 1, "the app doesn't hear that it shows again");
        blood_ui_close(g_host);
        fprintf(stderr, "%d %d %d\n", first, later, again);
        puts("ok");
    }
    return 0;
}

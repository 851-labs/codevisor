// A window while its display goes away, comes back, changes or wakes up.
#include "harness.h"
#import <objc/runtime.h>

static NSRect anywhere(id self, SEL _cmd, NSRect frame, id screen) { (void)self; (void)_cmd; (void)screen; return frame; }
static NSWindowOcclusionState in_sight(id self, SEL _cmd) { (void)self; (void)_cmd; return NSWindowOcclusionStateVisible; }

static void present(bool moves) {
    (void)blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
                                 NULL, 0u, moves ? 1u : 0u);
}

// The ticks and repaints of `seconds`, each answered with a frame, as the app does.
static int frames(double seconds, bool moves) {
    int n = 0;
    HostEvent some[64];
    for (double end = NSProcessInfo.processInfo.systemUptime + seconds; NSProcessInfo.processInfo.systemUptime < end;) {
        uint64_t got = blood_ui_poll(g_host, 20u, some, 64u);
        bool wants = false;
        for (uint64_t i = 0u; i < got; i++) wants = wants || some[i].kind == UI_INBOX_EV_TICK || some[i].kind == UI_INBOX_EV_RESIZE;
        if (!wants) continue;
        n++;
        present(moves);
    }
    return n;
}

int main(void) {
    @autoreleasepool {
        start();
        // Nothing to see on a Mac without a display.
        if (!g_window.screen) { puts("ok"); return 0; }
        setenv("MISO_BACKGROUND", "rest", 1);
        class_replaceMethod(g_window.class, @selector(constrainFrameRect:toScreen:), (IMP)anywhere,
            method_getTypeEncoding(class_getInstanceMethod(NSWindow.class, @selector(constrainFrameRect:toScreen:))));
        class_replaceMethod(g_window.class, @selector(occlusionState), (IMP)in_sight, "Q@:");
        NSRect home = g_window.frame, away = NSOffsetRect(home, -30000.0, -30000.0);

        // On no display the link says nothing, but the app's motion and timers go on, slowly.
        present(true);
        (void)frames(0.5, true);  // The first frame makes the pipelines, which takes long under a sanitizer.
        int on = frames(0.5, true);
        [g_window setFrame:away display:NO];
        CHECK(!g_window.screen);
        int off = frames(0.8, true);
        [g_window setFrame:home display:NO];
        (void)frames(0.2, true);
        int back = frames(0.5, true);
        CHECK(off >= 3 && off <= 9, "%d", off);
        CHECK(on >= 15 && back >= 15, "%d %d", on, back);

        // A window at rest draws once for displays that changed or woke, and then rests again.
        present(false);
        (void)frames(0.3, false);
        CHECK(frames(0.2, false) == 0);
        NSNotificationCenter *spaces = NSWorkspace.sharedWorkspace.notificationCenter;
        [NSNotificationCenter.defaultCenter postNotificationName:NSApplicationDidChangeScreenParametersNotification object:NSApp];
        int changed = frames(0.3, false);
        [spaces postNotificationName:NSWorkspaceScreensDidWakeNotification object:NSWorkspace.sharedWorkspace];
        int woke = frames(0.3, false);
        CHECK(changed == 1 && woke == 1, "%d %d", changed, woke);
        blood_ui_close(g_host);
        fprintf(stderr, "%d %d %d\n", on, off, back);
        puts("ok");
    }
    return 0;
}

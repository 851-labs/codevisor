// Apps in panes that hang, crash and close in any order, and windows that close or are covered around them.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#import <Cocoa/Cocoa.h>
#include <fcntl.h>
#include "ui_abi.h"
static bool counted_draw(UiMetal *m);
static bool seen_picture(UiMetal *m, uint32_t slot, IOSurfaceRef picture);
#define ui_metal_draw_again counted_draw
#define ui_metal_show_surface seen_picture
#include "shell_mac.m"
#undef ui_metal_draw_again
#undef ui_metal_show_surface
#include "panes.h"

static int g_drawn;     // Frames that the window drew again for its panes.
static bool counted_draw(UiMetal *m) {
    bool ok = ui_metal_draw_again(m);
    g_drawn += ok;
    return ok;
}

static uint32_t g_middle;   // The pixel in the middle of the last picture, as 0xAARRGGBB.
static bool seen_picture(UiMetal *m, uint32_t slot, IOSurfaceRef picture) {
    if (IOSurfaceGetBytesPerElement(picture) == 4u && IOSurfaceLock(picture, kIOSurfaceLockReadOnly, NULL) == 0) {
        const uint8_t *all = IOSurfaceGetBaseAddress(picture);
        size_t y = IOSurfaceGetHeight(picture) / 2u, x = IOSurfaceGetWidth(picture) / 2u;
        memcpy(&g_middle, all + y * IOSurfaceGetBytesPerRow(picture) + x * 4u, 4u);
        IOSurfaceUnlock(picture, kIOSurfaceLockReadOnly, NULL);
    }
    return ui_metal_show_surface(m, slot, picture);
}

// ---- The apps

static uint64_t draw_empty(uint64_t flags) {
    return blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, flags);
}

// Draws nothing of its own on its page, and again when the look changes. `mode` is the look that it wants.
static int bare_app(uint64_t mode) {
    g_host = open_window();
    if (mode) CHECK(blood_ui_set_appearance(g_host, mode) == 1u);
    for (;;) @autoreleasepool {
        float colors[LOOK_COLORS * 4u];
        CHECK(blood_ui_look(g_host, colors, LOOK_COLORS * 4u) != 0u);
        (void)draw_empty(0u);
        HostEvent some[64];
        uint64_t got = blood_ui_poll(g_host, 200u, some, 64u);
        for (uint64_t i = 0u; i < got; i++) if (some[i].kind == GOT_QUIT) { blood_ui_close(g_host); return 0; }
    }
}

// Draws with every refresh, for as many frames as it is told or for ever.
static int moving_app(int most) {
    g_host = open_window();
    int n = 0;
    (void)draw_empty(1u);
    for (;;) @autoreleasepool {
        HostEvent some[64];
        uint64_t got = blood_ui_poll(g_host, 1000u, some, 64u);
        bool draws = false;
        for (uint64_t i = 0u; i < got; i++) {
            if (some[i].kind == GOT_QUIT) { blood_ui_close(g_host); return 0; }
            draws |= some[i].kind == UI_INBOX_EV_TICK || some[i].kind == UI_INBOX_EV_RESIZE;
        }
        if (!draws || (most && n >= most)) continue;
        n++;
        bool drew = draw_empty(most && n >= most ? 0u : 1u) != 0u;
        // Without a surface to draw into the frame is still to come.
        if (!drew) n--;
        if (most ? n == most : n % 10 == 0) say(g_host, [NSString stringWithFormat:@"%d", n]);
    }
}

// Says what it was started with, and what the programs that it starts get.
static int heir_app(void) {
    blood_mac_pane_arrive();
    bool env = getenv("MISO_PANE") != NULL;
    mach_port_array_t ports = NULL;
    mach_msg_type_number_t n = 0, real = 0;
    CHECK(mach_ports_lookup(mach_task_self(), &ports, &n) == KERN_SUCCESS);
    for (mach_msg_type_number_t i = 0; i < n; i++) real += ports[i] != MACH_PORT_NULL;
    int open = 0;
    for (int fd = 3; fd < 256; fd++) open += fcntl(fd, F_GETFD) >= 0 && fcntl(fd, F_GETFD) != FD_CLOEXEC;
    sigset_t mask;
    sigprocmask(SIG_BLOCK, NULL, &mask);
    struct sigaction pipe;
    sigaction(SIGPIPE, NULL, &pipe);
    bool blocked = sigismember(&mask, SIGUSR1), ignored = pipe.sa_handler == SIG_IGN;
    const char *keeps = getenv("PANE_TEST");
    g_host = open_window();
    say(g_host, [NSString stringWithFormat:@"env %d ports %u files %d blocked %d ignored %d keeps %s", env, real, open, blocked, ignored, keeps ?: "-"]);
    for (;;) @autoreleasepool {
        HostEvent some[64];
        uint64_t got = blood_ui_poll(g_host, 1000u, some, 64u);
        for (uint64_t i = 0u; i < got; i++) if (some[i].kind == GOT_QUIT) { blood_ui_close(g_host); return 7; }
    }
}

// Ends in the middle of the third size that it gets, or of a drag.
static int crashing_app(uint32_t kind) {
    g_host = open_window();
    (void)draw_empty(0u);
    say(g_host, @"ready");
    for (int left = 3;;) @autoreleasepool {
        HostEvent some[64];
        uint64_t got = blood_ui_poll(g_host, 1000u, some, 64u);
        for (uint64_t i = 0u; i < got; i++) if (some[i].kind == kind && --left == 0) { (void)draw_empty(0u); kill(getpid(), SIGKILL); }
        (void)draw_empty(0u);
    }
}

// Asks before it closes, as an app with work that isn't saved does.
static int asking_app(void) {
    static const uint8_t alert[] = { 0, 1, 0, 0, 0, '?', 0, 0, 0, 0, 1, 2, 0, 0, 0, 'N', 'o', 6, 3, 0, 0, 0, 'Y', 'e', 's' };
    g_host = open_window();
    (void)draw_empty(0u);
    say(g_host, @"ready");
    for (;;) @autoreleasepool {
        HostEvent some[64];
        uint64_t got = blood_ui_poll(g_host, 1000u, some, 64u);
        for (uint64_t i = 0u; i < got; i++) {
            if (some[i].kind == GOT_QUIT) CHECK(blood_ui_ask(g_host, UI_ASK_ALERT, 7u, alert, sizeof alert) == 1u);
            // Its second button, and no other.
            if (some[i].kind == UI_INBOX_EV_MENU && some[i].b == 7 && some[i].a == 2) { blood_ui_close(g_host); return 0; }
        }
    }
}

// ---- The window

static double now(void) { return NSProcessInfo.processInfo.systemUptime; }
static pid_t pid_of(uint64_t pane) { return pane_of(pane)->pid; }
static bool gone(pid_t pid) { return kill(pid, 0) != 0 && errno == ESRCH; }

static uint64_t shown_pane(uint32_t slot, const char *role) {
    uint64_t pane = start_sized(g_host, slot, 200u, 200u, role);
    CHECK(pane != 0u);
    CHECK(blood_mac_pane_place(pane, (slot - 1) * 200, 0, 200u, 200u, 1u) == 1u);
    return pane;
}

static void has_picture(uint64_t pane) {
    CHECK(wait_for(^{ return (bool)(blood_mac_pane_picture(pane) != 0u); }, 10.0), "no picture");
}

static void inherits(void) {
    int file = open("/dev/null", O_RDONLY);
    CHECK(file >= 0);
    sigset_t usr, was;
    sigemptyset(&usr);
    sigaddset(&usr, SIGUSR1);
    sigprocmask(SIG_BLOCK, &usr, &was);
    signal(SIGPIPE, SIG_IGN);
    setenv("PANE_TEST", "yes", 1);
    uint64_t pane = shown_pane(1u, "heir");
    sigprocmask(SIG_SETMASK, &was, NULL);
    CHECK(getenv("MISO_PANE") == NULL);
    mach_port_array_t ports = NULL;
    mach_msg_type_number_t n = 0;
    CHECK(mach_ports_lookup(mach_task_self(), &ports, &n) == KERN_SUCCESS);
    for (mach_msg_type_number_t i = 0; i < n; i++) CHECK(ports[i] == MACH_PORT_NULL);
    expect_title(pane, @"env 0 ports 0 files 0 blocked 0 ignored 0 keeps yes");
    // It closes its window when it is asked to, and nothing of it stays.
    pid_t pid = pid_of(pane);
    CHECK(blood_mac_pane_over(pane) == 0u && blood_mac_pane_ask_close(pane) == 1u);
    CHECK(wait_for(^{ return (bool)(blood_mac_pane_over(pane) != 0u && gone(pid)); }, 5.0));
    CHECK(blood_mac_pane_drop(pane) == 1u);
    close(file);
}

// An app's empty page has the color of its look and hides what is under the pane. A blur over it reads that color too.
static void page_color(void) {
    CHECK(blood_ui_set_appearance(g_host, 1u) == 1u);
    g_middle = 0u;
    uint64_t pane = shown_pane(1u, "bare");
    CHECK(wait_for(^{ return (bool)(g_middle == 0xFFFFFFFFu); }, 5.0), "%08x in light", g_middle);
    CHECK(blood_ui_set_appearance(g_host, 2u) == 1u);
    CHECK(wait_for(^{ return (bool)(g_middle == 0xFF1E1E1Eu); }, 5.0), "%08x in dark", g_middle);
    CHECK(blood_mac_pane_drop(pane) == 1u);
    // One that wants to be light stays light.
    g_middle = 0u;
    pane = shown_pane(1u, "bare-light");
    CHECK(wait_for(^{ return (bool)(g_middle == 0xFFFFFFFFu); }, 5.0), "%08x in an app that is light", g_middle);
    CHECK(blood_mac_pane_drop(pane) == 1u);
    CHECK(blood_ui_set_appearance(g_host, 1u) == 1u);
}

// The last frame shows, though the app never draws again.
static void last_frame(void) {
    draw_panes(1u);
    uint64_t pane = shown_pane(1u, "burst");
    expect_title(pane, @"40");
    BORROW_SHELL(s, g_host);
    int64_t last = pane_of(pane)->shot_nth;
    CHECK(wait_for(^{ return (bool)(pane_of(pane)->shot_nth >= 40); }, 5.0), "%lld came", last);
    int before = g_drawn;
    // Nothing waits, and nobody draws any more.
    CHECK(wait_for(^{ return (bool)(!s->panes->waits && !s->panes->drew && !s->link_running); }, 5.0), "the display link goes on");
    int then = g_drawn;
    CHECK(then >= before && then > 0);
    (void)wait_for(^{ return false; }, 0.5);
    CHECK(g_drawn == then, "%d frames at rest", g_drawn - then);
    CHECK(blood_mac_pane_drop(pane) == 1u);
}

// An app that hangs doesn't hold up the window, and hears the end of it all when it goes on.
static void hangs(void) {
    uint64_t pane = shown_pane(1u, "echo");
    has_picture(pane);
    CHECK(blood_mac_pane_focus(g_host, pane) == 1u);
    expect_title(pane, @"- f");
    pid_t pid = pid_of(pane);
    CHECK(kill(pid, SIGSTOP) == 0);
    double longest = 0;
    for (uint32_t i = 0; i < 3000u; i++) {
        double began = now();
        HostEvent ev = { .kind = UI_INBOX_EV_MOVE, .a = (int32_t)(i % 100u) * 16, .b = 100 };
        (void)pane_event(pane_of(pane), ev, NULL, 0);
        if (i % 30u == 0u) (void)blood_mac_pane_place(pane, 0, 0, 100u + i / 30u, 200u, 1u);
        longest = MAX(longest, now() - began);
    }
    Pane *p = pane_of(pane);
    CHECK(longest < 0.05, "%.0f ms", longest * 1000);
    CHECK(p->later.count > 0u && p->later.count <= 2u * PANE_LATER_MAX, "%lu", (unsigned long)p->later.count);
    (void)wait_for(^{ return false; }, 1.0);
    BORROW_SHELL(s, g_host);
    CHECK(!s->link_running, "the display link goes on for an app that hangs");
    (void)pane_event(p, (HostEvent){ .kind = UI_EV_KEY_UP, .a = 0x41 }, NULL, 0);
    CHECK(kill(pid, SIGCONT) == 0);
    CHECK(wait_for(^{ return [title_of(pane) hasSuffix:@" u41"]; }, 10.0), "%s", title_of(pane).UTF8String);
    uint64_t scale = (uint64_t)(s->scale * s->ui_scale);
    CHECK(wait_for(^{ return (bool)(blood_mac_pane_picture(pane) == (199u * scale << 32 | 200u * scale)); }, 5.0), "%llx", blood_mac_pane_picture(pane));
    CHECK(pane_of(pane)->later.count == 0u && !pane_of(pane)->behind);
    // One that still hangs when its pane goes doesn't hold that up either.
    CHECK(kill(pid, SIGSTOP) == 0);
    CHECK(blood_mac_pane_ask_close(pane) == 1u);
    CHECK(blood_mac_pane_drop(pane) == 1u);
    kill(pid, SIGKILL);
    CHECK(wait_for(^{ return gone(pid); }, 5.0), "a zombie is left");
}

static void crashes(void) {
    uint64_t pane = shown_pane(1u, "crash-size");
    expect_title(pane, @"ready");
    pid_t pid = pid_of(pane);
    for (uint32_t i = 0; i < 400u && blood_mac_pane_over(pane) == 0u; i++) {
        CHECK(blood_mac_pane_place(pane, 0, 0, 100u + i, 200u, 1u) == 1u);
        draw_panes(1u);
        (void)wait_for(^{ return false; }, 0.01);
    }
    CHECK(blood_mac_pane_over(pane) == 2u);
    CHECK(blood_mac_pane_place(pane, 0, 0, 150u, 200u, 1u) <= 1u);
    CHECK(wait_for(^{ return gone(pid); }, 5.0));
    draw_panes(1u);
    CHECK(blood_mac_pane_drop(pane) == 1u);

    // Its pane keeps the drag that it had, so the window's app doesn't get the end of one that it never saw begin.
    pane = shown_pane(1u, "crash-drag");
    expect_title(pane, @"ready");
    NSView *view = (NSView *)g_window.firstResponder;
    NSEvent *(^mouse)(NSEventType, int) = ^(NSEventType type, int x) {
        return [NSEvent mouseEventWithType:type location:[view convertPoint:NSMakePoint(x, 60) toView:nil] modifierFlags:0 timestamp:now()
                              windowNumber:g_window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
    };
    [NSApp postEvent:mouse(NSEventTypeLeftMouseDown, 60) atStart:NO];
    for (int i = 0; i < 400 && blood_mac_pane_over(pane) == 0u; i++) {
        [NSApp postEvent:mouse(NSEventTypeLeftMouseDragged, 61 + i % 50) atStart:NO];
        (void)wait_for(^{ return false; }, 0.01);
    }
    CHECK(blood_mac_pane_over(pane) == 2u);
    CHECK(blood_mac_pane_drop(pane) == 1u);
    [NSApp postEvent:mouse(NSEventTypeLeftMouseUp, 80) atStart:NO];
    take(5u);
    CHECK(g_count == 0u);
    [NSApp postEvent:mouse(NSEventTypeLeftMouseDown, 60) atStart:NO];
    [NSApp postEvent:mouse(NSEventTypeLeftMouseUp, 60) atStart:NO];
    take(5u);
    CHECK(g_count == 1u);
}

// Panes go at any moment: before their app says a word, and with their picture on the GPU.
static void drops(void) {
    pid_t pids[24];
    for (int i = 0; i < 24; i++) {
        uint64_t pane = shown_pane(1u + (uint32_t)i % 2u, "moving");
        pids[i] = pid_of(pane);
        if (i % 3) {
            has_picture(pane);
            draw_panes(2u);
            if (i % 3 == 1) (void)wait_for(^{ return false; }, 0.02);
        }
        CHECK(blood_mac_pane_drop(pane) == 1u);
        draw_panes(2u);
    }
    // The apps close by themselves, as the window no longer listens.
    for (int i = 0; i < 24; i++) {
        pid_t pid = pids[i];
        CHECK(wait_for(^{ return gone(pid); }, 10.0), "app %d goes on without a pane", i);
    }
    CHECK(g_pane_processes.count == 0u);

    // A new pane takes the place of an old one before that goes, and keeps its picture.
    uint64_t old = shown_pane(1u, "echo"), next = shown_pane(1u, "echo");
    has_picture(old);
    has_picture(next);
    CHECK(blood_mac_pane_drop(old) == 1u);
    CHECK(blood_mac_pane_picture(next) != 0u);
    draw_panes(1u);
    CHECK(blood_mac_pane_drop(next) == 1u);
}

// Nobody draws for a window that is covered or for a pane that is hidden.
static void covered(void) {
    uint64_t pane = shown_pane(1u, "moving");
    draw_panes(1u);
    BORROW_SHELL(s, g_host);
    int64_t (^frames)(double) = ^(double seconds) {
        int64_t from = pane_of(pane)->shot_nth;
        (void)wait_for(^{ return false; }, seconds);
        return pane_of(pane)->shot_nth - from;
    };
    has_picture(pane);
    CHECK(frames(0.5) > 5);
    for (int i = 0; i < 2; i++) {
        bool hides = i == 1;
        if (hides) (void)blood_mac_pane_place(pane, 0, 0, 200u, 200u, 0u); else shell_set_covered(s, true);
        (void)frames(0.3);
        int drawn = g_drawn;
        int64_t made = frames(1.0);
        CHECK(made == 0 && g_drawn == drawn, "%lld frames of the app and %d of the window", made, g_drawn - drawn);
        CHECK(!s->link_running);
        if (hides) (void)blood_mac_pane_place(pane, 0, 0, 200u, 200u, 1u); else { shell_set_covered(s, false); draw_panes(1u); }
        (void)frames(0.3);
        CHECK(frames(0.5) > 5, "it stands still after %s", hides ? "hiding" : "covering");
    }
    CHECK(blood_mac_pane_drop(pane) == 1u);
}

// While the window's edge is dragged its frame has the new size of the pane in it, and an app that hangs costs that once.
static void sizes(void) {
    uint64_t pane = shown_pane(1u, "echo");
    has_picture(pane);
    BORROW_SHELL(s, g_host);
    uint64_t scale = (uint64_t)(s->scale * s->ui_scale);
    s->in_live_resize = true;
    int fits = 0;
    for (uint64_t i = 1; i <= 60u; i++) {
        // A one-pixel difference already fits. Move farther even on a 1x display.
        uint64_t width = 200u + 2u * i;
        (void)blood_mac_pane_place(pane, 0, 0, width, 200u, 1u);
        fits += blood_mac_pane_picture(pane) >> 32 == width * scale;
        draw_panes(1u);
        (void)wait_for(^{ return false; }, 0.03);
    }
    CHECK(fits > 20, "%d of 60 in time", fits);
    CHECK(kill(pid_of(pane), SIGSTOP) == 0);
    double began = now();
    for (uint64_t i = 1; i <= 100u; i++) (void)blood_mac_pane_place(pane, 0, 0, 300u + i, 200u, 1u);
    double took = now() - began;
    CHECK(took < 0.2, "%.0f ms", took * 1000);
    CHECK(kill(pid_of(pane), SIGCONT) == 0);
    CHECK(wait_for(^{ return (bool)(blood_mac_pane_picture(pane) >> 32 == 400u * scale); }, 5.0));
    s->in_live_resize = false;
    // The window came to a display with other pixels, and the pane has as many points as before.
    float was = s->scale;
    s->scale = was == 1.0f ? 2.0f : 1.0f;
    uint64_t wide = (uint64_t)(400.0f * s->scale * s->ui_scale);
    CHECK(blood_mac_pane_place(pane, 0, 0, 400u, 200u, 1u) == 1u);
    CHECK(wait_for(^{ return (bool)(blood_mac_pane_picture(pane) >> 32 == wide); }, 5.0));
    s->scale = was;
    CHECK(blood_mac_pane_drop(pane) == 1u);
}

// Two windows with a pane each. The first closes with its app at work, and the other goes on.
static void windows(void) {
    uint64_t second = open_window(), first = g_host;
    uint64_t a = shown_pane(1u, "moving");
    pid_t pid = pid_of(a), hung;
    g_host = second;
    uint64_t b = shown_pane(1u, "echo"), c = shown_pane(2u, "moving");
    has_picture(a);
    has_picture(b);
    CHECK(blood_mac_pane_focus(first, b) == 0u);
    CHECK(blood_mac_pane_focus(second, b) == 1u && blood_mac_pane_focused(second) == b);
    hung = pid_of(c);
    CHECK(kill(hung, SIGSTOP) == 0);
    (void)blood_ui_close(first);
    CHECK(blood_mac_pane_over(a) == 1u && blood_mac_pane_drop(a) == 0u);
    CHECK(wait_for(^{ return gone(pid); }, 10.0), "the app of the closed window goes on");
    (void)pane_event(pane_of(b), (HostEvent){ .kind = UI_EV_KEY_UP, .a = 0x42 }, NULL, 0);
    CHECK(wait_for(^{ return [title_of(b) hasSuffix:@" u42"]; }, 5.0));
    pid = pid_of(b);
    double began = now();
    (void)blood_ui_close(second);
    CHECK(now() - began < 1.0, "an app that hangs holds up the window: %.0f ms", (now() - began) * 1000);
    kill(hung, SIGKILL);
    for (double end = now() + 10.0; now() < end && !(gone(pid) && gone(hung));) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    CHECK(gone(pid) && gone(hung), "a zombie is left");
}

// An app that would ask has nobody to ask once its pane is gone, and doesn't stay behind unseen.
static void asks_nobody(void) {
    uint64_t pane = shown_pane(1u, "asking");
    SAYS(pane, @"ready");
    pid_t pid = pid_of(pane);
    CHECK(blood_mac_pane_drop(pane) == 1u);
    CHECK(wait_for(^{ return gone(pid); }, 5.0), "the app waits for an answer");
    // Without its cancel button an alert still answers with the numbers that the app gave.
    static const uint8_t two[] = { 0, 1, 0, 0, 0, '?', 0, 0, 0, 0, 1, 2, 0, 0, 0, 'N', 'o', 2, 3, 0, 0, 0, 'Y', 'e', 's' };
    uint32_t alone = 0u;
    NSAlert *alert = read_alert([NSData dataWithBytes:two length:sizeof two], &alone);
    CHECK(alone == 0u && alert.buttons.count == 1u && alert.buttons[0].tag == NSAlertFirstButtonReturn + 1);
    CHECK(read_alert([NSData dataWithBytes:two length:sizeof two], NULL).buttons.count == 2u);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc > 1) {
            const char *role = argv[1];
            if (strcmp(role, "echo") == 0) return echo_app();
            if (strcmp(role, "bare") == 0) return bare_app(0u);
            if (strcmp(role, "bare-light") == 0) return bare_app(1u);
            if (strcmp(role, "burst") == 0) return moving_app(40);
            if (strcmp(role, "moving") == 0) return moving_app(0);
            if (strcmp(role, "heir") == 0) return heir_app();
            if (strcmp(role, "asking") == 0) return asking_app();
            return crashing_app(strcmp(role, "crash-size") == 0 ? 2u : 3u);
        }
        start();
        { BORROW_SHELL(s, g_host); shell_set_covered(s, false); }
        inherits();
        page_color();
        last_frame();
        hangs();
        crashes();
        drops();
        covered();
        sizes();
        asks_nobody();
        windows();
        puts("ok");
    }
    return 0;
}

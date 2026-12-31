// The window grows and shrinks in steps, while a person drags its edge, after a double click on its title and from the
// green button. The app draws each step before the next one, so no edge of the window stays empty.
#include "harness.h"
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>

enum { GOT_DOWN = UI_INBOX_EV_DOWN, MAX_DRAWN = 512 };

static NSSize g_drawn[MAX_DRAWN], g_step;
static int g_draws, g_steps, g_late;
static IMP g_next_drawable;

// What the window shows next has the size of the picture that its frame is drawn into.
static id next_drawable(id self, SEL cmd) {
    id<CAMetalDrawable> drawable = ((id (*)(id, SEL))g_next_drawable)(self, cmd);
    double scale = g_window.backingScaleFactor;
    if (drawable && g_draws < MAX_DRAWN) {
        g_drawn[g_draws++] = NSMakeSize((double)drawable.texture.width / scale,
                                         (double)drawable.texture.height / scale);
    }
    return drawable;
}

static bool is_drawn(NSSize size) {
    for (int i = 0; i < g_draws; i++) {
        if (fabs(size.width - g_drawn[i].width) < 1.0 && fabs(size.height - g_drawn[i].height) < 1.0) return true;
    }
    return false;
}

// A step is late when the next one comes and none of the frames had its size.
static void count_step(void) {
    if (g_steps > 0 && !is_drawn(g_step)) g_late++;
    g_steps++;
    g_step = g_window.contentView.bounds.size;
}

// The app's own loop: a frame for every new size.
static void run(double seconds) {
    HostEvent some[64];
    for (double end = NSProcessInfo.processInfo.systemUptime + seconds; NSProcessInfo.processInfo.systemUptime < end;) {
        uint64_t n = blood_ui_poll(g_host, 20u, some, 64u);
        bool resized = false;
        for (uint64_t i = 0u; i < n; i++) resized = resized || some[i].kind == UI_INBOX_EV_RESIZE;
        if (!resized) continue;
        (void)blood_ui_present_frame(g_host, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
                                     NULL, 0u, 4u);
    }
}

static void check_steps(const char *what, int least) {
    fprintf(stderr, "%s: %d steps, %d of them not drawn in time\n", what, g_steps, g_late);
    CHECK(g_steps >= least, "%s: %d", what, g_steps);
    CHECK(g_late == 0 && is_drawn(g_window.contentView.bounds.size), "%s: %d of %d", what, g_late, g_steps);
    g_draws = g_steps = g_late = 0;
}

static void post(NSEventType type, NSPoint at, NSInteger clicks) {
    [NSApp postEvent:[NSEvent mouseEventWithType:type location:at modifierFlags:0
                                       timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:g_window.windowNumber context:nil eventNumber:1 clickCount:clicks
                                        pressure:1.0f] atStart:NO];
}

static void double_click_title(void) {
    NSPoint at = NSMakePoint(200.0, g_window.frame.size.height - 20.0);
    post(NSEventTypeLeftMouseDown, at, 2);
    post(NSEventTypeLeftMouseUp, at, 2);
    take(GOT_DOWN);
    CHECK(g_count == 1u, "%llu", g_count);
    CHECK(blood_ui_move_window(g_host) == 1u);
    run(1.5);
}

// The green button and Zoom in the menu begin in AppKit's own loop.
static void zoom_from_menu(void) {
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{ [g_window performZoom:nil]; });
    run(1.5);
}

static void drag_edge(void) {
    __block int moves = 0;
    post(NSEventTypeLeftMouseDown, NSMakePoint(g_window.frame.size.width - 2.0, 2.0), 1);
    NSTimer *hand = [NSTimer timerWithTimeInterval:0.02 repeats:YES block:^(NSTimer *t) {
        if (++moves > 40) {
            post(NSEventTypeLeftMouseUp, NSMakePoint(g_window.frame.size.width - 2.0, 2.0), 1);
            [t invalidate];
            return;
        }
        // Smaller first, and then larger than it was.
        double x = moves <= 15 ? 600.0 - 10.0 * moves : 450.0 + 10.0 * (moves - 15);
        post(NSEventTypeLeftMouseDragged, NSMakePoint(x, 2.0), 1);
    }];
    [NSRunLoop.mainRunLoop addTimer:hand forMode:NSRunLoopCommonModes];
    run(1.8);
}

int main(void) {
    @autoreleasepool {
        // Whatever the person chose for a double click. It is only for this process.
        [NSUserDefaults.standardUserDefaults setVolatileDomain:@{ @"AppleActionOnDoubleClick": @"Maximize" }
                                                       forName:NSArgumentDomain];
        Method next = class_getInstanceMethod(CAMetalLayer.class, @selector(nextDrawable));
        g_next_drawable = method_setImplementation(next, (IMP)next_drawable);
        start();
        [g_window setFrame:NSMakeRect(80.0, 200.0, 600.0, 400.0) display:NO];
        run(0.3);
        [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidResizeNotification object:g_window queue:nil
            usingBlock:^(NSNotification *n) { (void)n; count_step(); }];
        double_click_title();
        check_steps("zoomed", 5);
        double_click_title();
        check_steps("zoomed back", 5);
        zoom_from_menu();
        check_steps("zoomed from the menu", 5);
        zoom_from_menu();
        check_steps("zoomed back from the menu", 5);
        drag_edge();
        check_steps("dragged", 20);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

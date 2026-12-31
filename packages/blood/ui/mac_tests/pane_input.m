// Where the pointer, the keys and an input method's text go in a window with two panes, and what stays of it when a
// pane lets go.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#include "shell_mac.m"
#include "panes.h"

static uint64_t g_a, g_b;
static UiMetalView *g_view;

static NSEvent *mouse(NSEventType type, int x, int y) {
    NSPoint at = [g_view convertPoint:NSMakePoint(x, y) toView:nil];
    return [NSEvent mouseEventWithType:type location:at modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                          windowNumber:g_window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
}

// Sends events at once, and returns how many of the kind the window's app heard.
static uint64_t heard(uint32_t kind, NSArray<NSEvent *> *events) {
    for (NSEvent *e in events) [NSApp postEvent:e atStart:NO];
    take(kind);
    return g_count;
}

// Moves in a row count as the last of them: an app that is slower than the pointer hears only that.
static NSString *last_moves(NSString *all) {
    return [all stringByReplacingOccurrencesOfString:@"( m-?[0-9]+,-?[0-9]+)+(?= m)" withString:@"" options:NSRegularExpressionSearch
                                               range:NSMakeRange(0, all.length)];
}

static void expect_heard(uint64_t pane, NSString *all) {
    NSString *want = last_moves([@"-" stringByAppendingString:all]);
    CHECK(wait_for(^{ return [last_moves(title_of(pane)) isEqualToString:want]; }, 10.0), "\"%s\" and not \"%s\"", title_of(pane).UTF8String, want.UTF8String);
}

// What the panes have heard since the last time.
static void expect_panes(NSString *a, NSString *b) {
    expect_heard(g_a, a);
    expect_heard(g_b, b);
    uint64_t was = blood_mac_pane_focused(g_host);
    for (int i = 0; i < 2; i++) {
        HostEvent forget = { .kind = UI_INBOX_EV_TEXT, .b = '0' };
        (void)pane_event(pane_of(i ? g_b : g_a), forget, NULL, 0);
    }
    expect_title(g_a, @"-");
    expect_title(g_b, @"-");
    CHECK(blood_mac_pane_focused(g_host) == was);
}

static void scroll(uint32_t phase, uint32_t momentum) {
    BORROW_SHELL(s, g_host);
    inbox_push(s, (HostEvent){ .kind = UI_INBOX_EV_SCROLL, .mods = phase << UI_WHEEL_PHASE_SHIFT | momentum << UI_WHEEL_MOMENTUM_SHIFT, .b = 16 });
}

static uint32_t cursor_now(void) { BORROW_SHELL(s, g_host); return s->cursor_kind; }
static UiImeCursor caret_now(void) { BORROW_SHELL(s, g_host); return s->ime_cursor; }

static void pointer(void) {
    // The window's app hears that the pointer went over a pane, and nothing of what it does there.
    CHECK(heard(3u, @[ mouse(NSEventTypeMouseMoved, 10, 20) ]) == 1u && g_got[0].a == -16);
    CHECK(heard(3u, @[ mouse(NSEventTypeMouseMoved, 210, 20) ]) == 0u);
    expect_panes(@" m10,20 m-1,-1", @" m10,20");

    // A drag stays with its pane, over the other one and outside of the window too.
    CHECK(heard(5u, @[ mouse(NSEventTypeLeftMouseDown, 220, 30), mouse(NSEventTypeLeftMouseDragged, 50, 30) ]) == 0u);
    CHECK(heard(5u, @[ mouse(NSEventTypeLeftMouseDragged, 50, 900) ]) == 0u);
    CHECK(heard(5u, @[ mouse(NSEventTypeLeftMouseUp, 60, 40), mouse(NSEventTypeMouseMoved, 61, 40) ]) == 0u);
    CHECK(blood_mac_pane_focused(g_host) == g_b);
    expect_heard(g_a, @" m61,40");
    expect_heard(g_b, @" f d20,30 m-150,30 m-150,900 l-140,40 m-1,-1");
    CHECK(heard(4u, @[ mouse(NSEventTypeLeftMouseDown, 60, 60), mouse(NSEventTypeLeftMouseUp, 60, 60) ]) == 0u);
    expect_panes(@" m61,40 f d60,60 l60,60", @" f d20,30 m-150,30 m-150,900 l-140,40 m-1,-1 b");

    // A press on the window's own part, whose release a menu or the title bar keeps. The panes don't lose the pointer.
    CHECK(heard(4u, @[ mouse(NSEventTypeLeftMouseDown, 50, 250) ]) == 1u);
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 30, 30) ]);
    expect_panes(@" m-1,-1 m30,30", @"");

    // What still rolls stays where the hand began.
    scroll(UI_WHEEL_PHASE_BEGAN, 0u);
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 230, 30) ]);
    scroll(0u, UI_WHEEL_PHASE_CHANGED);
    CHECK(heard(6u, @[]) == 0u);
    scroll(UI_WHEEL_PHASE_BEGAN, 0u);
    CHECK(heard(6u, @[]) == 0u);
    expect_panes(@" s1 m-1,-1 s1", @" m30,30 s1");
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 230, 250) ]);
    scroll(0u, UI_WHEEL_PHASE_CHANGED);
    CHECK(heard(6u, @[]) == 0u);
    scroll(0u, 0u);
    CHECK(heard(6u, @[]) == 1u);
    expect_panes(@"", @" m-1,-1 s1");

    // The window's app keeps the pointer that it asked for.
    (void)blood_ui_set_cursor(g_host, UI_CURSOR_RESIZE_NS);
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 30, 30) ]);
    CHECK(cursor_now() == UI_CURSOR_DEFAULT);
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 30, 250) ]);
    CHECK(cursor_now() == UI_CURSOR_RESIZE_NS);
    expect_panes(@" m30,30 m-1,-1", @"");
}

// What the window's app has over its panes gets the pointer, also when it opens under one that rests.
static void own_places(void) {
    const PaneArea areas[] = { { 190, 0, 20, 200 }, { 20, 20, 30, 30 } };
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 40, 40) ]);
    expect_panes(@" m40,40", @"");
    CHECK(blood_mac_pane_own(g_host, areas, 2u) == 1u);
    take(3u);
    CHECK(g_count == 1u && g_got[0].a == 40 * 16 && g_got[0].b == 40 * 16);
    CHECK(heard(3u, @[ mouse(NSEventTypeMouseMoved, 205, 100) ]) == 1u && g_got[0].a == 205 * 16);
    // It has the whole drag, and a drag that began in a pane goes on over it.
    CHECK(heard(3u, @[ mouse(NSEventTypeLeftMouseDown, 195, 100), mouse(NSEventTypeLeftMouseDragged, 100, 100) ]) == 1u);
    CHECK(heard(5u, @[ mouse(NSEventTypeLeftMouseUp, 100, 100) ]) == 1u);
    expect_panes(@" m-1,-1", @"");
    CHECK(heard(3u, @[ mouse(NSEventTypeMouseMoved, 100, 100), mouse(NSEventTypeLeftMouseDown, 100, 100), mouse(NSEventTypeLeftMouseDragged, 200, 100),
                       mouse(NSEventTypeLeftMouseUp, 200, 100) ]) <= 1u);
    expect_panes(@" m100,100 d100,100 m200,100 l200,100", @"");
    CHECK(blood_mac_pane_own(g_host, NULL, 0u) == 1u);
    CHECK(blood_mac_pane_own(g_host, areas, 1u << 20) == 0u);
    (void)heard(3u, @[ mouse(NSEventTypeMouseMoved, 30, 250) ]);
    CHECK(blood_mac_pane_focus(g_host, 0u) == 1u);
    // The other pane had the pointer in between, as it lies where that came to rest.
    expect_panes(@" m-1,-1 b", @" m-1,-1");
}

static void words(void) {
    // Its own caret comes back when a pane lets go of the keyboard.
    CHECK(blood_mac_pane_focus(g_host, 0u) == 1u);
    UiImeCursor own = { .x = 5, .y = 7, .w = 1, .h = 16, .active = 1u };
    (void)blood_ui_set_ime_cursor(g_host, &own, 1u);
    [g_view setMarkedText:@"か" selectedRange:NSMakeRange(1, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    (void)heard(0u, @[]);

    // The pane's app shows a caret at 30,40, which is 230,40 in the window.
    UiImeCursor caret = { .x = 30, .y = 40, .w = 1, .h = 16, .active = 1u };
    Pane *b = pane_of(g_b);
    b->caret = caret;
    CHECK(blood_mac_pane_focus(g_host, g_b) == 1u);
    CHECK(caret_now().active && caret_now().x == 230 && caret_now().y == 40);
    CHECK(heard(UI_EV_COMMIT, @[]) == 1u, "the window's app loses what was being composed");
    uint8_t text[64];
    CHECK(blood_ui_ime_commit(g_host, text, sizeof text) == 3u);
    CHECK(blood_mac_pane_place(g_b, 210, 10, 180u, 180u, 1u) == 1u);
    CHECK(caret_now().x == 240 && caret_now().y == 50);
    CHECK(blood_mac_pane_place(g_b, 200, 0, 200u, 200u, 1u) == 1u);

    // Composed text reaches the pane as it changes, and the finished text whole, however long it is.
    [g_view setMarkedText:@"に" selectedRange:NSMakeRange(1, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    CHECK(heard(UI_EV_PREEDIT, @[]) == 0u);
    expect_title(g_b, @"- f pに");
    [g_view insertText:@"日" replacementRange:NSMakeRange(NSNotFound, 0)];
    CHECK(heard(UI_EV_COMMIT, @[]) == 0u);
    expect_title(g_b, @"- f pに p c日");
    NSString *lots = [@"" stringByPaddingToLength:100000 withString:@"é" startingAtIndex:0];
    [g_view insertText:lots replacementRange:NSMakeRange(NSNotFound, 0)];
    CHECK(heard(UI_EV_COMMIT, @[]) == 0u);
    [g_view insertText:@"x" replacementRange:NSMakeRange(NSNotFound, 0)];
    CHECK(heard(UI_EV_COMMIT, @[]) == 0u);
    expect_title(g_b, @"- f pに p c日 c#61440 c#61440 c#61440 c#15680 cx");

    // Another pane gets the keyboard in the middle of a word. The word stays in the first.
    [g_view setMarkedText:@"ほ" selectedRange:NSMakeRange(1, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    CHECK(wait_for(^{ return [title_of(g_b) hasSuffix:@" pほ"]; }, 5.0));
    CHECK(blood_mac_pane_focus(g_host, g_a) == 1u);
    CHECK(!g_view.hasMarkedText && caret_now().active == 0u);
    expect_panes(@" f", @" f pに p c日 c#61440 c#61440 c#61440 c#15680 cx pほ p cほ b");
    own.y = 99;
    (void)blood_ui_set_ime_cursor(g_host, &own, 1u);
    CHECK(caret_now().active == 0u);
    CHECK(blood_mac_pane_focus(g_host, 0u) == 1u);
    CHECK(caret_now().active && caret_now().y == 99);
    expect_panes(@" b", @"");
}

// Whether the pane's app was told about the look, by what is noted for it.
static void looks(void) {
    CHECK(blood_mac_pane_focus(g_host, g_a) == 1u);
    CHECK((pane_of(g_a)->look & PANE_LOOK_KEY) && !(pane_of(g_b)->look & PANE_LOOK_KEY));
    CHECK(blood_ui_set_appearance(g_host, 2u) == 1u);
    take(0u);
    CHECK((pane_of(g_a)->look & PANE_LOOK_DARK) && (pane_of(g_b)->look & PANE_LOOK_DARK));
    CHECK(blood_ui_set_appearance(g_host, 1u) == 1u);
    take(0u);
    CHECK(!(pane_of(g_a)->look & PANE_LOOK_DARK) && !(pane_of(g_b)->look & PANE_LOOK_DARK));
    expect_panes(@" f", @"");

    // The keyboard comes back to the window's app when the pane's crashes, with its caret.
    kill(pane_of(g_a)->pid, SIGKILL);
    CHECK(wait_for(^{ return (bool)(blood_mac_pane_over(g_a) == 2u); }, 5.0));
    CHECK(wait_for(^{ return (bool)(caret_now().active && caret_now().y == 99); }, 1.0));
    press(@"\r", kVK_Return, 0u);
    CHECK(g_count == 1u);
    CHECK(heard(4u, @[ mouse(NSEventTypeLeftMouseDown, 60, 60), mouse(NSEventTypeLeftMouseUp, 60, 60) ]) == 1u);
}

int main(int argc, char **argv) {
    (void)argv;
    @autoreleasepool {
        if (argc > 1) return echo_app();
        start();
        g_view = (UiMetalView *)g_window.firstResponder;
        g_a = start_sized(g_host, 1u, 200u, 200u, "echo");
        g_b = start_sized(g_host, 2u, 200u, 200u, "echo");
        blood_mac_pane_place(g_a, 0, 0, 200u, 200u, 1u);
        blood_mac_pane_place(g_b, 200, 0, 200u, 200u, 1u);
        expect_panes(@"", @"");
        pointer();
        own_places();
        words();
        looks();
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}

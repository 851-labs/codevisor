// An assistive app reads and uses the apps in the panes of a window. Nobody turns VoiceOver on: the program asks the view
// what VoiceOver would, and keeps what it is told.
#include "panes.h"

// Letters would go into the field.
enum { CHANGE = NSF5FunctionKey, RESTART, LONG, NESTED };
enum { FIELD = 3u, BUTTON = 4u, VOLUME = 5u, MANY = 3000u, DEEP = 40000u };

static NSMutableArray *g_heard;  // Pairs of an element and what was said of it.
static NSMutableArray<NSString *> *g_spoken;

// In place of AppKit's own, which nobody would hear.
void NSAccessibilityPostNotification(id element, NSAccessibilityNotificationName name) {
    [g_heard addObject:@[ element, name ]];
}
void NSAccessibilityPostNotificationWithUserInfo(id element, NSAccessibilityNotificationName name, NSDictionary *info) {
    (void)element; (void)name;
    [g_spoken addObject:info[NSAccessibilityAnnouncementKey]];
}
static bool heard(id element, NSAccessibilityNotificationName name) {
    for (NSArray *each in g_heard) if (each[0] == element && [each[1] isEqualToString:name]) return true;
    return false;
}

// ---- The app

static uint8_t g_text[4096];
static uint32_t g_used;

static UiA11yNode node(uint64_t id, uint8_t role, float y, const char *label, const char *value) {
    UiA11yNode n = { .id = id, .x = 20.0f, .y = y, .w = 80.0f, .h = 24.0f, .role = role, .acts = UI_A11Y_CAN_PRESS };
    n.label_at = g_used; n.label_len = (uint32_t)strlen(label);
    memcpy(g_text + g_used, label, n.label_len); g_used += n.label_len;
    n.value_at = g_used; n.value_len = (uint32_t)strlen(value);
    memcpy(g_text + g_used, value, n.value_len); g_used += n.value_len;
    return n;
}

static void show(uint64_t host, const UiA11yNode *nodes, uint64_t n, uint64_t focus) {
    CHECK(blood_ui_a11y_update(host, nodes, n, NULL, 0u, g_text, g_used, focus, focus != 0u) == 1u);
    g_used = 0u;
}

static void show_all(uint64_t host, const char *button) {
    UiA11yNode all[3] = { node(FIELD, UI_A11Y_ROLE_TEXT_FIELD, 40.0f, "Fruit", "plum") };
    all[1] = node(BUTTON, UI_A11Y_ROLE_BUTTON, 100.0f, button, "");
    all[2] = node(VOLUME, UI_A11Y_ROLE_SLIDER, 160.0f, "Volume", "60");
    show(host, all, 3u, FIELD);
}

static int run_app(const char *name) {
    uint64_t host = open_window();
    show_all(host, "Send");
    UiImeCursor caret = { .x = 60.0f, .y = 44.0f, .w = 1.5f, .h = 16.0f, .sel_start = 4u, .sel_end = 4u, .active = 1u };
    CHECK(blood_ui_set_ime_cursor(host, &caret, 1u) == 1u);
    say(host, @(name));
    int looks = 0;
    for (;;) {
        @autoreleasepool {
            HostEvent some[64];
            uint64_t n = blood_ui_poll(host, 1000u, some, 64u);
            for (uint64_t i = 0u; i < n; i++) {
                HostEvent e = some[i];
                if (e.kind == GOT_QUIT) { blood_ui_close(host); return 0; }
                if (e.kind == UI_EV_A11Y_ACTION) say(host, [NSString stringWithFormat:@"action %u of %d", e.mods, e.a]);
                if (e.kind == UI_EV_SELECT) say(host, [NSString stringWithFormat:@"select %d %d", e.a, e.b]);
                if (e.kind == UI_EV_LOOK) {
                    // Both apps speak whenever the keyboard goes from one to the other.
                    (void)blood_ui_a11y_announce(host, (const uint8_t *)name, strlen(name), 1u);
                    say(host, [NSString stringWithFormat:@"look %d", ++looks]);
                }
                if (e.kind != GOT_KEY) continue;
                if (e.a == NSUpArrowFunctionKey) say(host, @"up");
                if (e.a == CHANGE) { UiA11yNode b = node(BUTTON, UI_A11Y_ROLE_BUTTON, 100.0f, "Stop", ""); show(host, &b, 1u, 0u); }
                if (e.a == RESTART) { CHECK(blood_ui_adopt(host) == host); UiA11yNode b = node(BUTTON, UI_A11Y_ROLE_BUTTON, 100.0f, "Again", ""); show(host, &b, 1u, 0u); }
                if (e.a == LONG || e.a == NESTED) {
                    uint64_t count = e.a == LONG ? MANY : DEEP;
                    UiA11yNode *all = calloc(count, sizeof *all);
                    for (uint64_t k = 0u; k < count; k++) {
                        g_used = 0u;
                        all[k] = node(100u + k, UI_A11Y_ROLE_BUTTON, 0.0f, "Row", "");
                        if (e.a == NESTED && k) all[k].parent = 99u + k;
                    }
                    show(host, all, count, 0u);
                    free(all);
                }
            }
        }
    }
}

// ---- The window

static NSView *g_view;

static NSArray *groups(void) {
    NSMutableArray *all = [NSMutableArray array];
    for (id each in g_view.accessibilityChildren) if ([[each accessibilityRole] isEqualToString:NSAccessibilityGroupRole]) [all addObject:each];
    return all;
}

static id child(id of, NSString *name) {
    for (id each in [of accessibilityChildren]) if ([[each accessibilityLabel] ?: [each accessibilityTitle] isEqualToString:name]) return each;
    return nil;
}

static NSRect in_view(id element) {
    return [g_view convertRect:[g_window convertRectFromScreen:[element accessibilityFrame]] fromView:nil];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc > 1) return run_app(argv[1]);
        g_heard = [NSMutableArray array];
        g_spoken = [NSMutableArray array];
        start_with_board();
        g_view = (NSView *)g_window.firstResponder;
        UiA11yNode mine = node(7u, UI_A11Y_ROLE_TEXT_FIELD, 260.0f, "Find", "");
        show(g_host, &mine, 1u, 7u);
        static uint64_t one, two;
        one = start_pane(1u, "one", 0);
        two = start_pane(2u, "two", 200);
        CHECK(until(^bool { return groups().count == 2u && child(groups()[0], @"Send") && child(groups()[1], @"Send"); }));
        // A window is "Test" as soon as it opens. An app says more only after its caret.
        bool (^ready)(uint64_t) = ^bool(uint64_t pane) { return title_of(pane).length > 0u && ![title_of(pane) isEqualToString:@"Test"]; };
        CHECK(until(^bool { return ready(one) && ready(two); }));

        // Each app is an element with its name, its place and what it shows.
        id first = groups()[0], second = groups()[1], send = child(second, @"Send"), fruit = child(second, @"Fruit"), find = child(g_view, @"Find");
        CHECK([[second accessibilityLabel] isEqualToString:title_of(two)]);
        CHECK([second accessibilityParent] == g_view && [send accessibilityParent] == second);
        CHECK(NSEqualRects(in_view(second), NSMakeRect(200, 0, 200, 300)));
        CHECK(NSEqualRects(in_view(send), NSMakeRect(220, 100, 80, 24)), "%s", NSStringFromRect(in_view(send)).UTF8String);
        NSRect r = [send accessibilityFrame];
        CHECK([g_view accessibilityHitTest:NSMakePoint(NSMidX(r), NSMidY(r))] == send);
        r = [second accessibilityFrame];
        CHECK([g_view accessibilityHitTest:NSMakePoint(NSMaxX(r) - 5, NSMidY(r))] == second);

        // The focus is where the keyboard is.
        CHECK(g_view.accessibilityFocusedUIElement == find && [find isAccessibilityFocused] && ![fruit isAccessibilityFocused]);
        CHECK(!heard(fruit, NSAccessibilityFocusedUIElementChangedNotification));
        CHECK(blood_mac_pane_focus(g_host, two) == 1u);
        CHECK(g_view.accessibilityFocusedUIElement == fruit && ![find isAccessibilityFocused] && [fruit isAccessibilityFocused]);
        CHECK(heard(fruit, NSAccessibilityFocusedUIElementChangedNotification));

        // Text of the field with the keyboard can be read and selected.
        NSRange caret = [fruit accessibilitySelectedTextRange];
        CHECK(NSEqualRanges(caret, NSMakeRange(4, 0)), "%s", NSStringFromRange(caret).UTF8String);
        [fruit setAccessibilitySelectedTextRange:NSMakeRange(1, 2)];
        SAYS(two, @"select 1 3");

        // An action goes to its app, and the keyboard with it.
        id its_send = child(first, @"Send"), volume = child(first, @"Volume");
        CHECK([its_send accessibilityPerformPress]);
        CHECK(blood_mac_pane_focused(g_host) == one);
        CHECK(g_view.accessibilityFocusedUIElement == child(first, @"Fruit"));
        NSString *pressed = [NSString stringWithFormat:@"action %u of %u", UI_A11Y_ACT_PRESS, BUTTON];
        CHECK(until(^bool { return [title_of(one) isEqualToString:pressed]; }), "%s", title_of(one).UTF8String);
        CHECK([volume accessibilityPerformIncrement]);
        SAYS(one, @"up");

        // Only the app with the keyboard is heard.
        for (int i = 0; i < 20; i++) turn();
        [g_spoken removeAllObjects];
        CHECK(blood_mac_pane_focus(g_host, two) == 1u);
        CHECK(until(^bool { return g_spoken.count > 0u && [title_of(one) hasPrefix:@"look"]; }));
        for (int i = 0; i < 20; i++) turn();
        for (NSString *said in g_spoken) CHECK([said isEqualToString:@"two"], "%s", said.UTF8String);

        // A change, a new tree after a restart, one that no message holds, and one that no app means.
        press([NSString stringWithFormat:@"%C", (unichar)CHANGE], 96u, FN);
        CHECK(until(^bool { return child(second, @"Stop") == send && heard(send, NSAccessibilityTitleChangedNotification); }));
        press([NSString stringWithFormat:@"%C", (unichar)RESTART], 97u, FN);
        CHECK(until(^bool { return child(second, @"Again") != nil; }));
        CHECK([second accessibilityChildren].count == 1u && [send accessibilityParent] == nil);
        press([NSString stringWithFormat:@"%C", (unichar)LONG], 98u, FN);
        CHECK(until(^bool { return [second accessibilityChildren].count == MANY + 1u; }));
        press([NSString stringWithFormat:@"%C", (unichar)RESTART], 97u, FN);
        CHECK(until(^bool { return [second accessibilityChildren].count == 1u; }));
        press([NSString stringWithFormat:@"%C", (unichar)NESTED], 100u, FN);
        CHECK(until(^bool { return [second accessibilityChildren].count > 1u; }));
        (void)[g_view accessibilityHitTest:NSMakePoint(NSMidX(r), NSMidY(r))];

        // Without a pane that shows there is no element, and the focus is the window's again.
        CHECK(blood_mac_pane_place(one, 0, 0, 200u, 300u, 0u) == 1u);
        CHECK(groups().count == 1u && groups()[0] == second);
        CHECK(blood_mac_pane_drop(two) == 1u);
        CHECK(groups().count == 0u && [second accessibilityChildren].count == 0u);
        turn();
        CHECK(g_view.accessibilityFocusedUIElement == find && [find isAccessibilityFocused]);
        (void)blood_mac_pane_drop(one);
        end_with_board();
    }
    return 0;
}

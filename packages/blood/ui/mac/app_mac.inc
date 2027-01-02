// The app itself, beside its windows (host/app.blood). Included at the end of shell_mac.m.
//
// It is a shell without a window and without Metal, so everything that a window's inbox can do works for it too. One
// with a screen exists at most once.

#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>

static uint64_t push_to_app(HostEvent ev) {
    {
        BORROW_SHELL(s, g_app_host);
        if (!s) return 0uLL;
        ev.t_ns = shell_now_ns(s);
        (void)inbox_push(s, ev);
    }
    post_wakeup_event();
    return 1uLL;
}

static bool window_can_be_seen(void *shell, void *ctx) {
    (void)ctx;
    MacShell *s = shell;
    return !s->headless && !s->is_panel && s->window.isVisible && !s->window.isMiniaturized;
}

// Somebody asks for the app again. False when it has no host of its own, so that a window has to hear of it.
static bool app_reopens(bool *seen) {
    *seen = ui_host_table_for_each(&g_shells, window_can_be_seen, NULL);
    return push_to_app((HostEvent){ .kind = UI_EV_REOPEN, .mods = *seen, .a = *seen }) != 0uLL;
}

static void watch_active(void) {
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserverForName:NSWindowDidResignKeyNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
        NSWindow *left = n.object;
        dispatch_async(dispatch_get_main_queue(), ^{ hand_on_keyboard(left); });
    }];
    [center addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil
                    usingBlock:^(NSNotification *n) { (void)n; (void)push_to_app((HostEvent){ .kind = UI_EV_ACTIVE, .a = 1 }); }];
    [center addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:nil
                    usingBlock:^(NSNotification *n) { (void)n; (void)push_to_app((HostEvent){ .kind = UI_EV_ACTIVE, .a = 0 }); }];
}

static bool g_reopen_waits;  // A second copy started before this one had its host.

uint64_t blood_ui_app_open(uint64_t how) {
    const bool headless = (how & UI_APP_HEADLESS) != 0uLL;
    if (!headless && ![NSThread isMainThread]) return 0uLL;
    if (!headless && g_app_host) return g_app_host;
    MacShell *s = calloc(1, sizeof *s);
    if (!s) return 0uLL;
    bool made = pthread_mutex_init(&s->mu, NULL) == 0;
    made = pthread_mutex_init(&s->a11y_mu, NULL) == 0 && made;
    made = pthread_cond_init(&s->cv, NULL) == 0 && made;
    ui_shell_core_init(&s->core, false);
    s->is_app = true;
    s->headless = s->custom_headless = headless;
    s->scale = s->ui_scale = 1.0f;
    atomic_init(&s->hotkey_sig, (uint32_t)mac_next_hotkey_signature());
    uint64_t handle = made ? alloc_shell_slot(s) : 0uLL;
    if (handle == 0uLL) {
        pthread_cond_destroy(&s->cv);
        pthread_mutex_destroy(&s->a11y_mu);
        pthread_mutex_destroy(&s->mu);
        free(s);
        return 0uLL;
    }
    if (headless) return handle;
    g_app_host = handle;
    @autoreleasepool {
        g_starts_outside_dock = (how & UI_APP_OUTSIDE_DOCK) != 0uLL;
        ensure_app_initialized();
        watch_menu_tracking();
        static bool watching;
        if (!watching) watch_active();
        watching = true;
        if (g_reopen_waits) { bool seen; (void)app_reopens(&seen); }
        g_reopen_waits = false;
    }
    return handle;
}

uint64_t blood_ui_app_show_in_dock(uint64_t app, uint64_t on) {
    BORROW_SHELL(s, app);
    if (!s || !s->is_app || on > 1uLL) return 0uLL;
    // An app in a pane of another one, and one that is only looked at, stay out of it.
    if (s->headless || getenv("MISO_BACKGROUND") || guest_waits()) return 1uLL;
    if (![NSThread isMainThread]) return 0uLL;
    @autoreleasepool {
        NSApplicationActivationPolicy policy = on ? NSApplicationActivationPolicyRegular : NSApplicationActivationPolicyAccessory;
        return NSApp.activationPolicy == policy || [NSApp setActivationPolicy:policy];
    }
}

// ---- The item in the menu bar

static const CGFloat kItemIcon = 18.0;

static NSImage *item_icon(NSString *name, NSString *label) {
    NSImage *image = ui_outline_image(name, kItemIcon, nil, false) ?: [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil];
    image = [image copy];
    image.template = YES;
    image.accessibilityDescription = label;
    return image;
}

static void take_item_away(void) {
    if (g_item.item) [NSStatusBar.systemStatusBar removeStatusItem:g_item.item];
    g_item.item = nil;
    g_item.menu = nil;
}

static void put_item(uint64_t app, uint32_t token, NSData *wire) {
    if (wire.length == 0u) { take_item_away(); return; }
    Wire w = { .at = wire.bytes, .end = (const uint8_t *)wire.bytes + wire.length };
    NSString *icon = wire_text(&w, 4), *label = wire_text(&w, 4);
    if (w.bad) return;
    NSMenu *menu = menu_from_wire([NSData dataWithBytes:w.at length:(NSUInteger)(w.end - w.at)], app, UI_ANSWER_ITEM, token);
    if (!menu) return;
    g_item.menu = menu;
    // The menu bar is the person's, also while tests run.
    if (getenv("MISO_BACKGROUND")) return;
    if (!g_item.item) g_item.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
    g_item.item.button.image = item_icon(icon, label);
    g_item.item.button.accessibilityLabel = label;
    g_item.item.menu = menu;
}

uint64_t blood_ui_app_set_item(uint64_t app, uint64_t token, const uint8_t *bytes, uint64_t len) {
    {
        BORROW_SHELL(s, app);
        if (!s || !s->is_app || (len > 0uLL && !bytes)) return 0uLL;
        if (s->headless) return 1uLL;
        if (![NSThread isMainThread]) return 0uLL;
    }
    @autoreleasepool {
        NSData *wire = [NSData dataWithBytes:bytes length:(NSUInteger)len];
        // Not while its menu is open.
        add_errand(0uLL, ^{ put_item(app, (uint32_t)token, wire); });
    }
    return 1uLL;
}

static void close_app_host(uint64_t app) {
    if (app == 0uLL || app != g_app_host) return;
    g_app_host = 0uLL;
    @autoreleasepool { take_item_away(); }
}

// ---- One copy at a time

// The kernel lets go of the file when the process ends, also when it crashes. AppInstanceLease.swift takes the same file
// in the same way, so the two apps keep each other out as well.
static int g_claim = -1;

// Not the path itself: every program of this person could hear it.
static NSString *claim_name(const uint8_t *path, uint64_t len) {
    uint64_t hash = 14695981039346656037uLL;
    for (uint64_t i = 0uLL; i < len; i++) hash = (hash ^ path[i]) * 1099511628211uLL;
    return [NSString stringWithFormat:@"blood.app.reopen.%llx", hash];
}

@interface UiOtherCopies : NSObject
@end
static UiOtherCopies *g_other_copies;

static void hear_other_copies(NSString *name) {
    // Without this the news waits until the app is in front, and that is what it asks for.
    [NSDistributedNotificationCenter.defaultCenter addObserver:g_other_copies selector:@selector(reopen:) name:name object:nil
                                            suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
}

@implementation UiOtherCopies
- (void)reopen:(NSNotification *)n {
    (void)n;
    bool seen;
    if (!app_reopens(&seen)) g_reopen_waits = true;
    if (seen && !getenv("MISO_BACKGROUND")) [NSApp activate];
}
@end

// Lets the copy that runs come to the front. An older one that doesn't hear the notification at least does that.
static void call_other_copy(NSString *name) {
    [NSDistributedNotificationCenter.defaultCenter postNotificationName:name object:nil userInfo:nil deliverImmediately:YES];
    NSString *bundle = NSBundle.mainBundle.bundleIdentifier;
    if (!bundle || getenv("MISO_BACKGROUND")) return;
    [NSApplication sharedApplication];
    NSRunningApplication *other = nil;
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle]) {
        if (app.processIdentifier == getpid() || app.terminated) continue;
        const bool same = [app.bundleURL isEqual:NSBundle.mainBundle.bundleURL];
        if (!other || same) other = app;
        if (same) break;
    }
    bring_forward(other);
}

static bool is_own_file(int file) {
    struct stat is;
    return fstat(file, &is) == 0 && S_ISREG(is.st_mode) && is.st_uid == geteuid() && fchmod(file, S_IRUSR | S_IWUSR) == 0;
}

// macOS gives a link to the copy that runs, and starts no other one for it.
uint64_t blood_ui_app_claim(const uint8_t *path, uint64_t len, const uint8_t *link, uint64_t link_len, uint64_t wait_ms) {
    (void)link;
    (void)link_len;
    char file[PATH_MAX];
    if (!path || len == 0uLL || len >= sizeof file || memchr(path, 0, (size_t)len)) return 0uLL;
    memcpy(file, path, (size_t)len);
    file[len] = '\0';
    int held = open(file, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR);
    if (held < 0) return 0uLL;
    if (!is_own_file(held)) { close(held); return 0uLL; }
    const uint64_t until = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + wait_ms * 1000000uLL;
    bool called = false;
    while (flock(held, LOCK_EX | LOCK_NB) != 0) {
        const bool taken = errno == EWOULDBLOCK;
        // The person shouldn't wait to see it. If that copy is about to end instead, this one goes on.
        if (taken && !called) @autoreleasepool { call_other_copy(claim_name(path, len)); }
        called = true;
        if (!taken || clock_gettime_nsec_np(CLOCK_UPTIME_RAW) >= until) {
            close(held);
            return taken ? UI_CLAIM_TAKEN : 0uLL;
        }
        usleep(50000);
    }
    if (g_claim >= 0) close(g_claim);
    g_claim = held;
    @autoreleasepool {
        if (!g_other_copies) g_other_copies = [[UiOtherCopies alloc] init];
        else [NSDistributedNotificationCenter.defaultCenter removeObserver:g_other_copies];
        hear_other_copies(claim_name(path, len));
    }
    return UI_CLAIM_ALONE;
}

#ifdef UI_METAL_TEST
NSMenu *ui_shell_test_item(void) { return g_item.menu; }
#endif

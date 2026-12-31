// The first window of an app that was started for a pane: no window at all. Included by shell_mac.m.
//
// The app runs the loop of a windowed one. Its frames go to the window of the process that started it, and events,
// size and looks come from there (pane_wire_mac.h). Windows that the app opens beside the first are its own.

typedef struct Guest {
    mach_port_t to_window, inbox;
    dispatch_source_t heard, gone;
    uint64_t shell;
    uint32_t w, h, look;
    uint32_t own_look; // What the app asked for: 0 for that of the window, 1 for light, 2 for dark.
    double scale, hz, shows_at;
    bool taken;    // Its pane has been given to a window.
    bool missed;   // No surface was free for a frame.
    bool closing;
    bool lost;     // The window went, and not because the app closed it.
    bool wants_ticks, ticks_stale;
    char *board;            // The clipboard that a test shares with its panes.
    NSMutableData *answer;  // Files that were chosen, until the last of them is here.
} Guest;

static Guest g_guest;
static NSPasteboard *g_private_board;  // drag_mac.inc

static bool guest_say(PaneSays says, const void *bytes, size_t len) {
    return pane_send(g_guest.to_window, says, bytes, len, MACH_PORT_NULL, 1000u);
}

// MISO_PANE holds the size, the scale and the look, so that the first frame is right. The program may start others
// before it opens a window, so this comes first in its `main`: neither the variable nor the port reaches them.
static void guest_arrive(void) {
    static bool arrived;
    if (arrived) return;
    arrived = true;
    const char *given = getenv("MISO_PANE");
    if (!given) return;
    unsigned w = 0, h = 0, look = 0;
    double scale = 0;
    bool read = sscanf(given, "%u %u %lf %u", &w, &h, &scale, &look) == 4 && w > 0 && h > 0 && w <= 16384 && h <= 16384
        && isfinite(scale) && scale >= 1.0 && scale <= 4.0;
    unsetenv("MISO_PANE");
    const char *board = getenv("MISO_PANE_BOARD");
    if (read && board) g_guest.board = strdup(board);
    unsetenv("MISO_PANE_BOARD");
    if (!read) return;
    mach_port_array_t ports = NULL;
    mach_msg_type_number_t count = 0;
    if (mach_ports_lookup(mach_task_self(), &ports, &count) != KERN_SUCCESS) return;
    // The pane went before its app began. Without one the app would open a window of its own.
    if (count > 0 && ports[0] == MACH_PORT_DEAD) _exit(0);
    if (count > 0) g_guest.to_window = ports[0];
    for (mach_msg_type_number_t i = 1; i < count; i++) pane_forget(ports[i]);
    (void)vm_deallocate(mach_task_self(), (vm_address_t)ports, count * sizeof *ports);
    (void)mach_ports_register(mach_task_self(), NULL, 0);
    g_guest.w = w; g_guest.h = h; g_guest.scale = scale; g_guest.look = look; g_guest.hz = 60.0;
}

// Says whether this process was started for a pane.
uint64_t blood_mac_pane_arrive(void) {
    guest_arrive();
    return g_guest.to_window != MACH_PORT_NULL;
}

// Whether this process was started for a pane that no window of it has.
static bool guest_waits(void) {
    guest_arrive();
    if (g_guest.board && !g_private_board) g_private_board = [NSPasteboard pasteboardWithName:@(g_guest.board)];
    return g_guest.to_window != MACH_PORT_NULL && !g_guest.taken;
}

// The window is gone, so nobody can see the app. It gets the chance to save.
static void guest_lost(void) {
    if (g_guest.closing) return;
    g_guest.closing = true;
    g_guest.lost = true;
    BORROW_SHELL(s, g_guest.shell);
    if (s) {
        inbox_push_quit(s);
        shell_set_covered(s, true);
    }
    post_wakeup_event();
}

static bool guest_is_lost(void) { return g_guest.lost; }

// Such as whether to save. It is a window of its own, because the one it would slide out of is gone. An app that still
// runs after the answer, because it couldn't save, is asked to quit again: nobody could see or end it otherwise.
static void guest_asks_alone(uint64_t host, uint32_t token, NSData *wire) {
    uint32_t alone = 0u;
    NSAlert *alert = read_alert(wire, &alone);
    if (alert && !alone && !getenv("MISO_BACKGROUND")) {
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp activateIgnoringOtherApps:YES];
        alone = (uint32_t)([alert runModal] - NSAlertFirstButtonReturn + 1);
    }
    push_answer(host, UI_ANSWER_DIALOG, alone, token);
    if (getenv("MISO_BACKGROUND")) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        BORROW_SHELL(s, host);
        if (!s) return;
        inbox_push_quit(s);
        post_wakeup_event();
    });
}

static void guest_text(MacShell *s, HostEvent ev, const uint8_t *bytes, size_t len) {
    pthread_mutex_lock(&s->mu);
    if (ev.kind == UI_EV_COMMIT) {
        ev.a = (int32_t)ui_ime_commit_queue_push(&s->ime_commits, bytes, len);
        if (ev.a > 0 && !inbox_push_locked(s, ev)) ui_ime_commit_queue_unpush(&s->ime_commits);
    } else {
        ui_ime_buf_set(&s->ime_preedit, bytes, len);
        s->ime_preedit_sel_start = (uint32_t)MAX(ev.a, 0);
        s->ime_preedit_sel_end = (uint32_t)MAX(ev.b, 0);
        ev.mods = s->ime_preedit.len;
        inbox_drop_stale_preedit_locked(s);
        (void)inbox_push_locked(s, ev);
    }
    pthread_mutex_unlock(&s->mu);
}

static void guest_resize(MacShell *s, uint32_t w, uint32_t h, double scale) {
    if (w == 0u || h == 0u || w > 16384u || h > 16384u || !(scale >= 1.0 && scale <= 4.0)) return;
    s->w_pt = w;
    s->h_pt = h;
    s->scale = (float)scale;
    ui_metal_resize(s->metal, w, h, s->scale * s->ui_scale);
    shell_record_ev_size(s, (int32_t)(w * 16u), (int32_t)(h * 16u));
    // The window waits for this one, so it doesn't wait for the display.
    s->paced = false;
    (void)inbox_push(s, (HostEvent){ .kind = UI_INBOX_EV_RESIZE, .a = (int32_t)(w * 16u), .b = (int32_t)(h * 16u), .t_ns = shell_now_ns(s) });
}

static void guest_repaint(MacShell *s) {
    pthread_mutex_lock(&s->mu);
    s->repaint_pending = true;
    (void)inbox_flush_repaint_locked(s);
    pthread_mutex_unlock(&s->mu);
}

static void guest_hear_drag(MacShell *s, uint64_t host, const PaneMessage *m);  // pane_drops_mac.inc
static void guest_access_flush(MacShell *s);  // pane_access_mac.inc
static void guest_panel_news(const PaneSays *says);  // panels_mac.inc

static void guest_hear(const PaneMessage *m) {
    const PaneSays *says = &m->head.says;
    BORROW_SHELL(s, g_guest.shell);
    if (!s) return;
    switch ((PaneKind)says->kind) {
        case PANE_EVENT:
            if (says->event.kind == UI_EV_COMMIT || says->event.kind == UI_EV_PREEDIT) guest_text(s, says->event, m->bytes, says->len);
            else (void)inbox_push(s, says->event);
            break;
        case PANE_SIZE: guest_resize(s, (uint32_t)says->a, (uint32_t)says->b, says->f); break;
        case PANE_LOOK:
            g_guest.look = (uint32_t)says->a;
            if (s->lost_key != ((g_guest.look & PANE_LOOK_KEY) == 0u)) {
                s->lost_key = !s->lost_key;
                (void)inbox_push(s, (HostEvent){ .kind = s->lost_key ? UI_EV_BLUR : UI_EV_FOCUS, .t_ns = shell_now_ns(s) });
            }
            shell_sync_caret(s);
            (void)inbox_push(s, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = shell_now_ns(s) });
            break;
        case PANE_TICK:
            if (says->a > 0) g_guest.hz = (double)says->a;
            g_guest.shows_at = says->f;
            [s->delegate onDisplayLink:nil];
            break;
        case PANE_TOOK:
            ui_metal_share_took(s->metal, (uint32_t)says->a);
            if (g_guest.missed) { g_guest.missed = false; guest_repaint(s); }
            break;
        case PANE_COVERED:
            shell_set_covered(s, says->a != 0 || g_guest.closing);
            break;
        case PANE_ANSWER:
            if (!g_guest.answer) g_guest.answer = [NSMutableData data];
            [g_guest.answer appendBytes:m->bytes length:says->len];
            if (says->b) break;
            keep_answer(g_guest.shell, (uint32_t)says->a, g_guest.answer);
            g_guest.answer = nil;
            break;
        case PANE_CLOSE: inbox_push_quit(s); break;
        case PANE_FRONT:
            (void)[NSRunningApplication.currentApplication
                activateFromApplication:[NSRunningApplication runningApplicationWithProcessIdentifier:getppid()] options:0];
            break;
        case PANE_DRAG: case PANE_ARRIVAL: case PANE_LENT_END: guest_hear_drag(s, g_guest.shell, m); break;
        case PANE_PANEL_NEWS: guest_panel_news(says); break;
        default: break;
    }
    guest_access_flush(s);
    post_wakeup_event();
}

// On any thread, once the GPU has finished the picture. One that didn't get done or to the window is drawn again.
static void guest_frame(void *ctx, uint32_t ix, uint64_t nth, void *surface) {
    (void)ctx;
    PaneSays says = { .kind = PANE_FRAME, .a = ix, .b = (int64_t)nth };
    if (surface && pane_send(g_guest.to_window, says, NULL, 0, IOSurfaceCreateMachPort((IOSurfaceRef)surface), 100u)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        BORROW_SHELL(s, g_guest.shell);
        if (!s || g_guest.closing) return;
        ui_metal_share_took(s->metal, ix);
        guest_missed();
    });
}

// Without this one the app would wait for refreshes that never come, so it is said until it is heard.
static void guest_want_ticks(bool active) {
    g_guest.wants_ticks = active;
    if (g_guest.closing || g_guest.ticks_stale || guest_say((PaneSays){ .kind = PANE_WANTS_TICKS, .a = active }, NULL, 0)) return;
    g_guest.ticks_stale = true;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        g_guest.ticks_stale = false;
        guest_want_ticks(g_guest.wants_ticks);
    });
}

// Where the letters are, when that is news. Of more than a message holds, the first.
static void guest_spots(MacShell *s, const UiTextSpot *spots, size_t count) {
    count = MIN(count, (size_t)PANE_BYTES / sizeof *spots);
    if (count == s->text_spot_n && (count == 0 || memcmp(spots, s->text_spots, count * sizeof *spots) == 0)) return;
    (void)guest_say((PaneSays){ .kind = PANE_SPOTS }, spots, count * sizeof *spots);
}

// Makes `s` the pane, once the app is set up. The caller frees it when this fails.
static bool guest_open(MacShell *s, uint64_t handle) {
    g_guest.taken = true;
    g_guest.shell = handle;
    s->in_pane = true;
    s->w_pt = g_guest.w;
    s->h_pt = g_guest.h;
    s->scale = (float)g_guest.scale;
    s->ev_w_16 = (int32_t)(s->w_pt * 16u);
    s->ev_h_16 = (int32_t)(s->h_pt * 16u);
    s->theme_light = (g_guest.look & PANE_LOOK_DARK) == 0u;
    s->lost_key = (g_guest.look & PANE_LOOK_KEY) == 0u;
    s->metal = ui_metal_create(NULL, s->w_pt, s->h_pt, s->scale, true);
    if (!s->metal || !ui_metal_share_frames(s->metal, guest_frame, NULL)) return false;
    UiWinDelegate *del = [[UiWinDelegate alloc] init];
    del.shellHandle = handle;
    s->delegate = del;
    s->metal_trace = ui_metal_trace_enabled(s->metal);
    s->a11y = ui_mac_a11y_create(NULL, on_a11y_action, s);
    ui_metal_set_icon_ready_cb(s->metal, on_icon_ready, s);
    ui_metal_set_shader_ready_cb(s->metal, on_shader_ready, s);
    ui_metal_set_glass_cb(s->metal, on_glass_turned, handle);

    g_guest.inbox = pane_inbox(PANE_APP_QUEUE);
    if (g_guest.inbox == MACH_PORT_NULL) return false;
    mach_port_t inbox = g_guest.inbox;
    g_guest.heard = dispatch_source_create(DISPATCH_SOURCE_TYPE_MACH_RECV, inbox, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(g_guest.heard, ^{
        static PaneMessage m;
        for (PaneGot got; (got = pane_receive(inbox, &m)) != PANE_GOT_NONE;) {
            if (got == PANE_GOT_JUNK) continue;
            @autoreleasepool { guest_hear(&m); }
            pane_forget(m.head.port.name);
        }
    });
    dispatch_source_set_cancel_handler(g_guest.heard, ^{ pane_close_inbox(inbox); });
    dispatch_activate(g_guest.heard);
    g_guest.gone = dispatch_source_create(DISPATCH_SOURCE_TYPE_MACH_SEND, g_guest.to_window, DISPATCH_MACH_SEND_DEAD, dispatch_get_main_queue());
    dispatch_source_set_event_handler(g_guest.gone, ^{ guest_lost(); });
    dispatch_activate(g_guest.gone);

    mach_port_t mine = MACH_PORT_NULL;
    mach_msg_type_name_t type = 0;
    if (mach_port_extract_right(mach_task_self(), inbox, MACH_MSG_TYPE_MAKE_SEND, &mine, &type) != KERN_SUCCESS) return false;
    // A window that went meanwhile hears nothing, and the app closes as it does when the window goes later.
    if (!pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_HELLO, .a = getpid() }, NULL, 0, mine, 1000u)) {
        dispatch_async(dispatch_get_main_queue(), ^{ guest_lost(); });
    }
    return true;
}

// The window hears that the app closed it, and nothing after that.
static void guest_close(MacShell *s) {
    if (!s->in_pane) return;
    g_guest.closing = true;
    g_guest.shell = 0uLL;
    (void)guest_say((PaneSays){ .kind = PANE_BYE }, NULL, 0);
    if (g_guest.heard) dispatch_source_cancel(g_guest.heard);
    if (g_guest.gone) dispatch_source_cancel(g_guest.gone);
}

// ---- The windows that the app opens beside its pane, such as its settings

static bool guest_is_one(void) { return g_guest.to_window != MACH_PORT_NULL && g_guest.taken && !getenv("MISO_BACKGROUND"); }

// While it only draws into a pane macOS would never let it to the front. As an accessory it may, without a Dock icon.
static void guest_shows_window(void) {
    if (guest_is_one()) [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
}
// The window with the pane has the front and has to let go of it. False when nobody has to be asked.
static bool guest_asks_front(void) {
    return guest_is_one() && !g_guest.closing && !NSApp.isActive && guest_say((PaneSays){ .kind = PANE_FRONT }, NULL, 0);
}
// With its last window closed the keyboard goes back to the pane.
static void guest_window_gone(void) {
    if (!guest_is_one() || !NSApp.isActive) return;
    for (NSWindow *each in NSApp.windows) if (each.isVisible && each.canBecomeKeyWindow) return;
    bring_forward([NSRunningApplication runningApplicationWithProcessIdentifier:getppid()]);
}

static bool guest_has_board(void) { return (g_guest.look & PANE_LOOK_BOARD) != 0u; }
static double guest_shows_at(void) { return g_guest.shows_at; }
// The look of the window around it, unless the app wants one of its own (blood_ui_set_appearance).
static NSAppearanceName guest_appearance(void) {
    bool dark = g_guest.own_look ? g_guest.own_look == 2u : (g_guest.look & PANE_LOOK_DARK) != 0u;
    return dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
}
static void guest_wants_look(uint64_t mode) { g_guest.own_look = (uint32_t)mode; }
static double guest_hz(void) { return g_guest.hz; }

// The next surface that the window lets go of brings another try. When it holds them for its GPU alone it says no more,
// so there is one by the clock as well.
static void guest_missed(void) {
    if (g_guest.missed || g_guest.closing) return;
    g_guest.missed = true;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        BORROW_SHELL(s, g_guest.shell);
        if (!s || !g_guest.missed) return;
        g_guest.missed = false;
        guest_repaint(s);
        post_wakeup_event();
    });
}

static UiLookObserver *g_guest_looks;

// The app has read the look, and hears of the next change of the system's colors and options.
static void guest_look_asked(uint64_t host) {
    if (!g_guest_looks) g_guest_looks = [[UiLookObserver alloc] initWithShell:host window:nil];
    g_guest_looks.pending = false;
}

// The window around the pane has the buttons that a window has.
static uint32_t guest_look_flags(void) {
    return LOOK_NO_BUTTONS | ((g_guest.look & PANE_LOOK_KEY) ? LOOK_KEY : 0u) | ((g_guest.look & PANE_LOOK_ACTIVE) ? LOOK_ACTIVE : 0u);
}

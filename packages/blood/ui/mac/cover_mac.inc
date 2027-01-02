// A window that nobody can see draws nothing. Included by shell_mac.m.
//
// The app goes on as before, so its state is right at any time. Only its frames are left out, and the
// clock behind its motion slows down. When some part of the window shows again, it draws before the next
// refresh.

// How often motion goes on while the window is covered, in milliseconds. Most is over within the quick ticks.
// What still moves then may never end, as a spinner, so the ticks slow down. They don't stop, because the app's
// timers wait for them as long as something moves.
enum { UI_COVERED_TICK_MS = 100, UI_COVERED_TICK_MAX_MS = 1000, UI_COVERED_QUICK_TICKS = 10 };

static uint32_t covered_tick_ms(uint32_t ticks) {
    uint32_t ms = UI_COVERED_TICK_MS;
    for (uint32_t i = UI_COVERED_QUICK_TICKS; i <= ticks && ms < UI_COVERED_TICK_MAX_MS; i++) ms *= 2u;
    return MIN(ms, (uint32_t)UI_COVERED_TICK_MAX_MS);
}

// Captures look at a window behind all others. MISO_BACKGROUND=rest is for watching it rest there.
static bool covered_windows_draw(void) {
    const char *v = getenv("MISO_BACKGROUND");
    return v && strcmp(v, "rest") != 0;
}

static void covered_tick_later(MacShell *s) {
    if (s->cover_ticks) return;
    s->cover_ticks = true;
    uint64_t host = s->handle;
    dispatch_time_t at = dispatch_time(DISPATCH_TIME_NOW, covered_tick_ms(s->cover_ticked) * (int64_t)NSEC_PER_MSEC);
    if (s->cover_ticked < UINT32_MAX) s->cover_ticked++;
    dispatch_after(at, dispatch_get_main_queue(), ^{
        BORROW_SHELL(t, host);
        if (!t) return;
        t->cover_ticks = false;
        if (!t->covered) return;
        inbox_push(t, (HostEvent){ .kind = 1u, .t_ns = shell_now_ns(t) });
        post_wakeup_event();
    });
}

// Whether to leave this frame out. `active` says that something still moves.
static bool shell_leaves_out_frame(MacShell *s, bool active) {
    if (!s->covered || !ui_shell_core_is_visible(&s->core)) return false;
    s->cover_missed = true;
    s->paced = false;
    s->link_lingers = false;
    set_display_link_active(s, false);
    if (active) covered_tick_later(s);
    else s->cover_ticked = 0u;
    return true;
}

// A caret blinks only where typing goes and where someone can see it.
static void shell_sync_caret(MacShell *s) {
    bool held = s->covered || s->lost_key;
    ui_metal_hold_caret(s->metal, held, s->covered);
    if (s->covered) s->cover_missed = true;
    // The blurs were kept for the blink.
    if (held) trim_later(s);
}

static void shell_set_covered(MacShell *s, bool covered) {
    if (covered == s->covered) return;
    s->covered = covered;
    s->cover_ticked = 0u;
    // So that no spinner wakes the app for a step that nobody sees.
    (void)inbox_push(s, (HostEvent){ .kind = UI_EV_SEEN, .a = !covered, .t_ns = shell_now_ns(s) });
    shell_sync_caret(s);
    panes_sync_covered(s);
    if (covered) {
        // The display link may have stopped with the display, before a frame could ask for the slow ticks.
        if (s->link_running && !s->link_lingers) covered_tick_later(s);
        return;
    }
    if (!s->cover_missed) return;
    s->cover_missed = false;
    pthread_mutex_lock(&s->mu);
    bool queued = shell_queue_repaint_locked(s);
    pthread_mutex_unlock(&s->mu);
    if (queued) post_wakeup_event();
}

static void shell_sync_covered(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || s->headless || !s->window || covered_windows_draw()) return;
    // The display link is silent for a window on no display, so its motion needs the slow ticks too.
    shell_set_covered(s, (s->window.occlusionState & NSWindowOcclusionStateVisible) == 0 || !s->window.screen);
}

// After the displays woke, came, went or changed. The display link follows its window to another display by itself,
// and viewDidChangeBackingProperties brings a new scale. This is for what may be missed meanwhile: whether the window
// shows, and one frame made for the display as it is now.
static void shell_sync_display(uint64_t host) {
    shell_sync_covered(host);
    BORROW_SHELL(s, host);
    if (!s || s->headless) return;
    if (s->covered) { s->cover_missed = true; return; }
    pthread_mutex_lock(&s->mu);
    s->repaint_pending = true;
    bool queued = inbox_flush_repaint_locked(s);
    pthread_mutex_unlock(&s->mu);
    if (queued) post_wakeup_event();
}

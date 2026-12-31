// Apps of other processes in the panes of a window. Included by shell_mac.m. The apps' end is guest_mac.inc.
//
// The app that owns the window says where each pane is and draws the picture of it, an external texture, like any
// other image. Everything else happens here: events over a pane go to its app before the window's own app sees them,
// and a new picture draws the window's last frame again. So the window's app does nothing while someone scrolls or
// types in a pane.

enum { PANES_MAX = 32, PANE_KEYS_MAX = 128, PANE_OWN_MAX = 64, PANE_ASKS_MAX = 8, PANE_BAR_MS = 200 };

// Handles of panes where a window's could be. Those count up from one.
#define PANE_HANDLE (1uLL << 63)

typedef struct Pane {
    uint64_t handle, shell;
    uint32_t slot;
    pid_t pid;
    mach_port_t to_app, inbox;
    dispatch_source_t heard;
    int32_t x, y;               // Where it is in its window, in points.
    uint32_t w, h;
    float scale;                // The pixels of a point, as its app was told.
    uint32_t shot_w, shot_h;    // The size of its picture, in pixels.
    int64_t shot_nth;           // Which of the app's frames that is.
    bool late;                  // It took too long to draw a new size, so nobody waits for the next.
    uint32_t cursor, asks;      // `asks`: questions that nobody has answered.
    int64_t look;
    bool ticks, over, shown;    // `over`: the process has ended or closed its window.
    bool placed, covered;       // `covered`: its app was told that nobody can see it.
    bool caret_stale;
    // What an app that is behind has yet to be told, in order.
    NSMutableArray<NSData *> *later;
    bool behind, retries;
    uint32_t retry_ms;
    bool tired;                 // It said so much at once that nobody listens for a moment.
    NSData *marked;             // The text that an input method composes in it.
    int32_t status;
    UiImeCursor caret;
    UiTextSpot *spots;
    uint32_t spot_n;
    char title[256];
    NSData *bar;
    uint32_t bar_token;
    uint64_t bar_ns;            // When its menus were last put up.
    bool bar_waits;
    bool sheet;                 // It draws a sheet over its pane.
    uint32_t own_keys[OWN_KEYS_MAX], own_key_n;
    UiMacA11y *a11y;            // Its tree for VoiceOver, once it sent one, and the element around it.
    NSAccessibilityElement *group;
} Pane;

// What the window keeps while it has panes. On the main thread only, as all of this.
typedef struct ShellPanes {
    uint64_t hovered, grabbed, focused;
    uint64_t scrolled;          // Where the scroll gesture began, which goes on there.
    uint64_t was_focused;       // `focused` when its caret was last shown.
    uint32_t buttons;           // A bit for each that is down.
    PaneArea own_at[PANE_OWN_MAX];  // Places of the window's own app that lie over its panes.
    uint32_t own_at_n;
    int32_t at_x, at_y;         // Where the pointer was last, in sixteenths of a point.
    uint64_t size_wait_ns;      // When the window last began to wait for the new sizes of its panes.
    bool sizing;
    bool drew, waits;           // The window was drawn since the last refresh, and has to be again.
    bool cursor_stale, look_stale, focus_stale;
    PaneKey keys[PANE_KEYS_MAX];
    uint32_t key_n;
    uint64_t held[2];           // The keys, by their hardware code, that went down for the window's own app.
    uint64_t own_press_ns;      // When the last of them did.
    uint64_t own_commit_ns;     // The text that it was composing when a pane got the keyboard.
    // What the window's own app asked for last, for when a pane lets go of the pointer or the keyboard.
    uint32_t own_cursor;
    UiImeCursor own_caret;
    UiTextSpot *own_spots;
    uint32_t own_spot_n;
} ShellPanes;

static Pane *g_panes[PANES_MAX];
// pane_menus_mac.inc
static void panes_bar_stale(void);
static bool pane_took_choice(const HostEvent *ev);
static void pane_set_sheet(Pane *p, const PaneSays *says, const uint8_t *bytes);
static void pane_set_own_keys(Pane *p, const PaneSays *says, const uint8_t *bytes);
// pane_drops_mac.inc
static void pane_drag_ended(const Pane *p);
static void pane_hear_drag(MacShell *s, Pane *p, const PaneSays *says, mach_port_t right);
// panels_mac.inc
static void pane_panels_end(const Pane *p);
static void pane_hear_panel(MacShell *s, Pane *p, const PaneSays *says, mach_port_t right);
// pane_access_mac.inc
static void pane_hear_access(MacShell *s, Pane *p, const PaneSays *says, const uint8_t *bytes, mach_port_t right);
static void pane_access_moved(MacShell *s, Pane *p);
static void pane_access_end(Pane *p);
static void panes_access_focus(MacShell *s);

static bool g_pane_speaks;  // A call on behalf of a pane, which the window's own app could make too.

static Pane *pane_of(uint64_t handle) {
    if (!(handle & PANE_HANDLE)) return NULL;
    for (uint32_t i = 0; i < PANES_MAX; i++) if (g_panes[i] && g_panes[i]->handle == handle) return g_panes[i];
    return NULL;
}

// The window that a pane is in, for a handle that may be of either.
static uint64_t window_host(uint64_t host) {
    if (!(host & PANE_HANDLE)) return host;
    Pane *p = pane_of(host);
    return p ? p->shell : 0uLL;
}

// What waits for an app that is behind. A kind of message that only says how things are now takes the place of its
// last one, and so do moves of the pointer. When far too much waits, only what ends something is still kept.
enum { PANE_LATER_MAX = 512, PANE_RETRY_MS = 8, PANE_RETRY_MAX_MS = 500 };

static PaneSays later_says(NSData *d) { PaneSays s; memcpy(&s, d.bytes, sizeof s); return s; }

static bool pane_later(Pane *p, PaneSays says, const void *bytes, size_t len) {
    if (!p->later) p->later = [NSMutableArray array];
    NSMutableArray<NSData *> *all = p->later;
    HostEvent ev = says.event;
    if (says.kind == PANE_EVENT) {
        PaneSays last = all.count ? later_says(all.lastObject) : (PaneSays){ 0 };
        if (last.kind == PANE_EVENT && last.event.kind == ev.kind && last.event.mods == ev.mods && ev.kind == UI_INBOX_EV_MOVE) [all removeLastObject];
        bool ends = ev.kind == UI_INBOX_EV_UP || ev.kind == UI_EV_KEY_UP || ev.kind == UI_INBOX_EV_MENU || ev.kind == UI_EV_COMMIT;
        if (all.count >= (ends ? 2u : 1u) * PANE_LATER_MAX) return false;
    } else if (says.kind == PANE_SIZE || says.kind == PANE_LOOK || says.kind == PANE_COVERED || says.kind == PANE_CLOSE) {
        for (NSUInteger i = all.count; i-- > 0;) if (later_says(all[i]).kind == says.kind) [all removeObjectAtIndex:i];
    } else if (all.count >= 2u * PANE_LATER_MAX) {
        return false;
    }
    NSMutableData *d = [NSMutableData dataWithBytes:&says length:sizeof says];
    if (len) [d appendBytes:bytes length:len];
    [all addObject:d];
    return true;
}

static bool pane_send_now(Pane *p, PaneSays says, const void *bytes, size_t len) {
    return pane_send(p->to_app, says, bytes, len, MACH_PORT_NULL, 0u);
}

// Tries again what an app that was behind didn't hear.
static void pane_catch_up(Pane *p) {
    while (p->later.count) {
        NSData *d = p->later[0];
        if (!pane_send_now(p, later_says(d), (const uint8_t *)d.bytes + sizeof(PaneSays), d.length - sizeof(PaneSays))) return;
        [p->later removeObjectAtIndex:0];
        p->behind = false;
    }
}

static void pane_retry(Pane *p) {
    if (p->retries) return;
    p->retries = true;
    p->retry_ms = MIN(MAX(p->retry_ms * 2u, (uint32_t)PANE_RETRY_MS), (uint32_t)PANE_RETRY_MAX_MS);
    uint64_t handle = p->handle;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, p->retry_ms * (int64_t)NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        Pane *each = pane_of(handle);
        if (!each) return;
        each->retries = false;
        if (each->over) return;
        // Without anything to tell, a tick finds out whether it listens again.
        if (each->later.count) pane_catch_up(each);
        else if (pane_send_now(each, (PaneSays){ .kind = PANE_TICK }, NULL, 0)) each->behind = false;
        if (each->later.count || each->behind) { pane_retry(each); return; }
        each->retry_ms = 0u;
        BORROW_SHELL(s, each->shell);
        if (s) set_display_link_active(s, s->link_app);
    });
}

// Never waits: an app that hangs must not hold up the window. What it misses it hears later, but for ticks.
static bool pane_say(Pane *p, PaneSays says, const void *bytes, size_t len) {
    if (!p || p->over || p->to_app == MACH_PORT_NULL || len > PANE_BYTES) return false;
    if (p->later.count == 0 && pane_send_now(p, says, bytes, len)) return true;
    p->behind = true;
    pane_retry(p);
    return says.kind != PANE_TICK && pane_later(p, says, bytes, len);
}

static bool pane_event(Pane *p, HostEvent ev, const void *bytes, size_t len) {
    return pane_say(p, (PaneSays){ .kind = PANE_EVENT, .event = ev }, bytes, len);
}

// A text of any length, in as many commits as it takes.
static void pane_commit(Pane *p, HostEvent ev, const uint8_t *bytes, size_t len) {
    p->marked = nil;
    for (size_t at = 0; at < len;) {
        size_t n = ui_utf8_clamp(bytes + at, len - at, PANE_BYTES);
        if (n == 0) return;
        (void)pane_event(p, ev, bytes + at, n);
        ev.mods &= ~UI_COMMIT_COMPOSED;
        at += n;
    }
}

// What was asked for a pane goes to its app. False for the handle of a window.
static bool tell_pane(uint64_t host, HostEvent ev) {
    if (!(host & PANE_HANDLE)) return false;
    Pane *p = pane_of(host);
    if (p && p->asks && ev.kind == UI_INBOX_EV_MENU && ev.mods == UI_ANSWER_DIALOG) p->asks--;
    (void)pane_event(p, ev, NULL, 0);
    return true;
}
static bool give_pane(uint64_t host, uint32_t token, NSData *paths) {
    if (!(host & PANE_HANDLE)) return false;
    size_t at = 0;
    do {
        size_t n = MIN((size_t)PANE_BYTES, paths.length - at);
        bool more = at + n < paths.length;
        (void)pane_say(pane_of(host), (PaneSays){ .kind = PANE_ANSWER, .a = token, .b = more }, (const uint8_t *)paths.bytes + at, n);
        at += n;
    } while (at < paths.length);
    return true;
}

static bool panes_own_at(const MacShell *s, float x, float y) {
    for (uint32_t i = 0; s && s->panes && i < s->panes->own_at_n; i++) {
        PaneArea r = s->panes->own_at[i];
        if (x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h) return true;
    }
    return false;
}

static Pane *pane_at(uint64_t shell, int32_t x16, int32_t y16) {
    {
        BORROW_SHELL(s, shell);
        if (panes_own_at(s, (float)x16 / 16.0f, (float)y16 / 16.0f)) return NULL;
    }
    for (uint32_t i = 0; i < PANES_MAX; i++) {
        Pane *p = g_panes[i];
        if (!p || p->shell != shell || !p->shown || p->over) continue;
        if (x16 >= p->x * 16 && y16 >= p->y * 16 && x16 < (p->x + (int32_t)p->w) * 16 && y16 < (p->y + (int32_t)p->h) * 16) return p;
    }
    return NULL;
}

static int64_t pane_look(MacShell *s, const Pane *p) {
    NSWindow *win = s->window;
    NSAppearanceName name = [win.effectiveAppearance bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]];
    bool dark = win ? [name isEqualToString:NSAppearanceNameDarkAqua] : !s->theme_light;
    bool front = !win || getenv("MISO_BACKGROUND") != NULL;
    bool active = front || win.isKeyWindow || (win.isMainWindow && NSApp.isActive);
    bool key = (front || win.isKeyWindow) && s->panes->focused == p->handle;
    return (dark ? PANE_LOOK_DARK : 0) | (active ? PANE_LOOK_ACTIVE : 0) | (key ? PANE_LOOK_KEY : 0)
        // Only an app that a person can see gets the clipboard.
        | (s->window && !s->headless ? PANE_LOOK_BOARD : 0);
}

static void pane_say_look(MacShell *s, Pane *p) {
    int64_t look = pane_look(s, p);
    if (p->to_app != MACH_PORT_NULL && look != p->look && pane_say(p, (PaneSays){ .kind = PANE_LOOK, .a = look }, NULL, 0)) p->look = look;
}

// The pointer left a pane, so nothing there stays lit.
static void pane_unhover(uint64_t was, HostEvent ev) {
    if (was) (void)pane_event(pane_of(was), (HostEvent){ .kind = UI_INBOX_EV_MOVE, .mods = ev.mods, .a = -16, .b = -16, .t_ns = ev.t_ns }, NULL, 0);
}

static bool pointer_kind(uint32_t kind) {
    return kind == UI_INBOX_EV_MOVE || kind == UI_INBOX_EV_DOWN || kind == UI_INBOX_EV_UP || kind == UI_INBOX_EV_SCROLL || kind == UI_EV_PINCH;
}

static bool panes_leave_key(const MacShell *s, uint32_t key, uint32_t mods) {
    const ShellPanes *all = s->panes;
    if (!all) return false;
    mods &= UI_MOD_CMD | UI_MOD_SHIFT | UI_MOD_OPT | UI_MOD_CTRL;
    for (uint32_t i = 0; i < all->key_n; i++) if (all->keys[i].key == key && all->keys[i].mods == mods) return true;
    return false;
}

// Whether a key goes to the window's own app though a pane has the keyboard. The release goes where the press went,
// and so does what the press typed.
static bool pane_key_is_window(MacShell *s, const HostEvent *ev, bool in_pane) {
    ShellPanes *all = s->panes;
    uint64_t *held = &all->held[(uint32_t)ev->b / 64u % 2u], bit = 1uLL << ((uint32_t)ev->b % 64u);
    if (ev->kind == UI_INBOX_EV_KEY) {
        bool own = !in_pane || panes_leave_key(s, (uint32_t)ev->a, ev->mods);
        if (own) { *held |= bit; all->own_press_ns = ev->t_ns; }
        else *held &= ~bit;
        return own;
    }
    if (ev->kind == UI_EV_KEY_UP) {
        bool own = (*held & bit) != 0u;
        *held &= ~bit;
        return own;
    }
    return ev->kind == UI_INBOX_EV_TEXT && all->own_press_ns != 0uLL && ev->t_ns == all->own_press_ns;
}

// Whether a pane got the event, so that the window's app doesn't. The shell is locked. The event becomes the
// pointer's leaving when it has just gone over a pane.
static bool panes_take_locked(MacShell *s, HostEvent *ev) {
    ShellPanes *all = s->panes;
    if (!all) return false;
    if (pane_took_choice(ev)) return true;
    if (pointer_kind(ev->kind)) {
        // A pinch and a scroll come where the pointer is, and only the others say where that is.
        bool placed = ev->kind == UI_INBOX_EV_MOVE || ev->kind == UI_INBOX_EV_DOWN || ev->kind == UI_INBOX_EV_UP;
        if (ev->kind == UI_INBOX_EV_MOVE && (ev->mods & UI_MOVE_FREE)) all->buttons = 0u;
        if (placed) { all->at_x = ev->a; all->at_y = ev->b; }
        uint32_t button = 1u << (ev->mods >> 16u & 3u);
        Pane *p = all->buttons && placed ? pane_of(all->grabbed) : placed ? pane_at(s->handle, ev->a, ev->b) : pane_of(all->hovered);
        if (ev->kind == UI_INBOX_EV_SCROLL) {
            // What still rolls stays where the hand began, also when the pointer moves on.
            uint32_t phase = (ev->mods & UI_WHEEL_PHASE_MASK) >> UI_WHEEL_PHASE_SHIFT;
            bool begins = phase == UI_WHEEL_PHASE_BEGAN || phase == UI_WHEEL_PHASE_MAY_BEGIN || (phase | (ev->mods & UI_WHEEL_MOMENTUM_MASK)) == 0u;
            if (begins) all->scrolled = p ? p->handle : 0uLL;
            else p = pane_of(all->scrolled);
            if (p) (void)pane_event(p, *ev, NULL, 0);
            return all->scrolled != 0uLL;
        }
        uint64_t now = p ? p->handle : 0uLL, was = all->hovered;
        // Whoever has the pointer keeps it, though its app may be gone.
        bool taken = p || (placed && all->buttons && all->grabbed);
        if (ev->kind == UI_INBOX_EV_DOWN) {
            if (all->buttons == 0u) all->grabbed = now;
            all->buttons |= button;
            if (p && all->focused != now) {
                all->focused = now;
                all->focus_stale = true;
                // It has the keyboard before it hears of the press.
                pane_say_look(s, p);
            }
        } else if (ev->kind == UI_INBOX_EV_UP) {
            all->buttons &= ~button;
        }
        if (now != was) {
            all->hovered = now;
            all->cursor_stale = true;
            pane_unhover(was, *ev);
        }
        if (!p) return taken;
        HostEvent own = *ev;
        if (placed) { own.a -= p->x * 16; own.b -= p->y * 16; }
        (void)pane_event(p, own, NULL, 0);
        if (was || !placed) return true;
        *ev = (HostEvent){ .kind = UI_INBOX_EV_MOVE, .mods = ev->kind == UI_INBOX_EV_MOVE ? ev->mods : 0u, .a = -16, .b = -16, .t_ns = ev->t_ns };
        return false;
    }
    if (ev->kind == UI_EV_BLUR || ev->kind == UI_EV_FOCUS || ev->kind == UI_EV_LOOK) all->look_stale = true;
    Pane *p = pane_of(all->focused);
    if (pane_key_is_window(s, ev, p && !p->over) || !p || p->over) return false;
    if (ev->kind == UI_EV_COMMIT && all->own_commit_ns && ev->t_ns == all->own_commit_ns) return false;
    switch (ev->kind) {
        case UI_INBOX_EV_KEY: case UI_EV_KEY_UP: case UI_INBOX_EV_TEXT: case UI_EV_MODS: case UI_EV_SELECT:
            (void)pane_event(p, *ev, NULL, 0);
            return true;
        case UI_EV_COMMIT: {
            size_t n = ui_ime_commit_queue_pop(&s->ime_commits, NULL, 0); // Only says how long it is.
            uint8_t *bytes = n ? malloc(n) : NULL;
            if (!bytes) return true;
            n = ui_ime_commit_queue_pop(&s->ime_commits, bytes, n);
            pane_commit(p, *ev, bytes, n);
            free(bytes);
            return true;
        }
        case UI_EV_PREEDIT:
            p->marked = ev->mods && s->ime_preedit.len ? [NSData dataWithBytes:ui_ime_buf_data(&s->ime_preedit) length:s->ime_preedit.len] : nil;
            (void)pane_event(p, *ev, p->marked.bytes, p->marked.length);
            return true;
        default: return false;
    }
}

static void pane_repaint(MacShell *s) {
    pthread_mutex_lock(&s->mu);
    s->repaint_pending = true;
    (void)inbox_flush_repaint_locked(s);
    pthread_mutex_unlock(&s->mu);
    post_wakeup_event();
}

static void pane_caret(MacShell *s, Pane *p) {
    p->caret_stale = false;
    if (!s->panes || s->panes->focused != p->handle || p->over) return;
    UiImeCursor at = p->caret;
    at.x += (float)p->x;
    at.y += (float)p->y;
    g_pane_speaks = true;
    (void)blood_ui_set_ime_cursor(p->shell, &at, 1u);
    (void)blood_ui_set_text_spots(p->shell, p->spots, p->spot_n);
    g_pane_speaks = false;
}

// The keyboard moved to another pane, or to the window's own app or back. What was being composed stays where it was,
// as finished text, and the input method starts afresh.
static void panes_move_caret(MacShell *s) {
    ShellPanes *all = s->panes;
    Pane *was = pane_of(all->was_focused), *now = pane_of(all->focused);
    if (now && now->over) now = NULL;
    uint64_t has = now ? now->handle : 0uLL, t = shell_now_ns(s);
    if (all->was_focused == has) return;
    if (was && was->marked) {
        NSData *text = was->marked;
        (void)pane_event(was, (HostEvent){ .kind = UI_EV_PREEDIT, .t_ns = t }, NULL, 0);
        pane_commit(was, (HostEvent){ .kind = UI_EV_COMMIT, .mods = UI_COMMIT_COMPOSED, .t_ns = t }, text.bytes, text.length);
    }
    if (all->was_focused == 0uLL && s->ime_preedit.len > 0u) {
        pthread_mutex_lock(&s->mu);
        uint32_t n = ui_ime_commit_queue_push(&s->ime_commits, (const uint8_t *)ui_ime_buf_data(&s->ime_preedit), s->ime_preedit.len);
        all->own_commit_ns = t;
        if (n && !inbox_push_locked(s, (HostEvent){ .kind = UI_EV_COMMIT, .mods = UI_COMMIT_COMPOSED, .a = (int32_t)n, .t_ns = t })) ui_ime_commit_queue_unpush(&s->ime_commits);
        pthread_mutex_unlock(&s->mu);
        post_wakeup_event();
    }
    all->was_focused = has;
    g_pane_speaks = true;
    (void)blood_ui_set_ime_cursor(s->handle, &(UiImeCursor){ 0 }, 1u);
    if (!now) {
        (void)blood_ui_set_ime_cursor(s->handle, &all->own_caret, 1u);
        (void)blood_ui_set_text_spots(s->handle, all->own_spots, all->own_spot_n);
    }
    g_pane_speaks = false;
    if (now) pane_caret(s, now);
}

// What the events that were taken leave to do, with the shell unlocked.
static void panes_settle(MacShell *s) {
    ShellPanes *all = s->panes;
    if (!all || ![NSThread isMainThread]) return;
    if (all->cursor_stale) {
        all->cursor_stale = false;
        Pane *p = pane_of(all->hovered);
        g_pane_speaks = true;
        (void)blood_ui_set_cursor(s->handle, p ? p->cursor : all->own_cursor);
        g_pane_speaks = false;
    }
    if (all->focus_stale) {
        all->focus_stale = false;
        all->look_stale = true;
        panes_move_caret(s);
        panes_access_focus(s);
        // The window's app shows which pane has the keyboard.
        pane_repaint(s);
    }
    if (!all->look_stale) return;
    all->look_stale = false;
    panes_bar_stale();
    for (uint32_t i = 0; i < PANES_MAX; i++) {
        Pane *p = g_panes[i];
        if (!p || p->shell != s->handle) continue;
        pane_say_look(s, p);
    }
}

// ---- Pictures

// Draws the window's last frame again, at most once in a refresh.
static void panes_draw(MacShell *s) {
    ShellPanes *all = s->panes;
    if (s->covered) { all->waits = false; s->cover_missed = true; return; }
    // Without a frame to draw again the window's app has to make one, with the new pictures in it.
    // The window is about to draw, with this picture in it.
    if (all->sizing) { all->waits = true; return; }
    if (!ui_metal_can_draw_again(s->metal)) { all->waits = false; pane_repaint(s); return; }
    if (all->drew) { all->waits = true; return; }
    all->waits = !ui_metal_draw_again(s->metal);
    all->drew = !all->waits;
}

static void pane_picture(MacShell *s, Pane *p, const PaneSays *says, mach_port_t right) {
    // The GPU can finish two frames at once, and then they may come in any order.
    bool newer = says->b > p->shot_nth;
    IOSurfaceRef picture = newer && right != MACH_PORT_NULL ? IOSurfaceLookupFromMachPort(right) : NULL;
    if (picture) {
        uint32_t w = (uint32_t)IOSurfaceGetWidth(picture), h = (uint32_t)IOSurfaceGetHeight(picture);
        bool ok = s->metal && ui_metal_show_surface(s->metal, p->slot, picture);
        CFRelease(picture);
        if (ok) p->shot_nth = says->b;
        if (ok) p->late = false;
        if (ok && w == p->shot_w && h == p->shot_h) {
            if (p->shown) panes_draw(s);
            set_display_link_active(s, s->link_app);
        } else if (ok) {
            // The window's app gives it another place on screen.
            p->shot_w = w;
            p->shot_h = h;
            pane_repaint(s);
        }
    }
    (void)pane_say(p, (PaneSays){ .kind = PANE_TOOK, .a = says->a }, NULL, 0);
}

// Whether a pane gets the refreshes of the display. An app that hangs in the middle of a motion gets none.
static bool pane_ticks(const MacShell *s, const Pane *p) {
    return p && p->shell == s->handle && p->ticks && !p->over && !p->covered && !p->behind;
}

// With every refresh of the display, before the window's own app gets its tick.
static void panes_tick(MacShell *s, double shows_at) {
    ShellPanes *all = s->panes;
    if (!all) return;
    NSInteger hz = s->window.screen.maximumFramesPerSecond;
    PaneSays tick = { .kind = PANE_TICK, .a = hz > 0 ? hz : 60, .f = shows_at };
    for (uint32_t i = 0; i < PANES_MAX; i++) if (pane_ticks(s, g_panes[i])) (void)pane_say(g_panes[i], tick, NULL, 0);
    all->drew = false;
    if (all->waits) panes_draw(s);
    set_display_link_active(s, s->link_app);
}

// A menu or a drag of macOS had the pointer and kept the release of its button.
static void panes_let_go(MacShell *s) {
    if (!s->panes) return;
    s->panes->buttons = 0u;
    s->panes->grabbed = 0uLL;
}

// While the pointer or the keyboard is a pane's, what the window's app asks for waits until it has them again.
static bool panes_keep_cursor(MacShell *s, uint32_t kind) {
    if (!s->panes || g_pane_speaks) return false;
    s->panes->own_cursor = kind;
    return pane_of(s->panes->hovered) != NULL;
}
static bool panes_hold_keys(const MacShell *s) {
    Pane *p = pane_of(s->panes->focused);
    return p && !p->over;
}
static bool panes_keep_caret(MacShell *s, const UiImeCursor *cursor) {
    if (!s->panes || g_pane_speaks) return false;
    s->panes->own_caret = *cursor;
    return panes_hold_keys(s);
}
static bool panes_keep_spots(MacShell *s, const UiTextSpot *spots, uint64_t count) {
    if (!s->panes || g_pane_speaks) return false;
    ShellPanes *all = s->panes;
    UiTextSpot *own = count ? realloc(all->own_spots, (size_t)count * sizeof *own) : NULL;
    if (own) { memcpy(own, spots, (size_t)count * sizeof *own); all->own_spots = own; }
    all->own_spot_n = own ? (uint32_t)count : 0u;
    return panes_hold_keys(s);
}

static ShellPanes *panes_for(MacShell *s) {
    if (s->panes) return s->panes;
    ShellPanes *all = calloc(1, sizeof *all);
    if (!all) return NULL;
    all->own_cursor = atomic_load_explicit(&s->cursor_kind, memory_order_relaxed);
    all->own_caret = s->ime_cursor;
    if (s->holds_keys) all->own_caret.active |= UI_IME_HOLDS_KEYS;
    all->at_x = all->at_y = -16;
    s->panes = all;
    if (s->text_spot_n) (void)panes_keep_spots(s, s->text_spots, s->text_spot_n);
    return all;
}

// The window's own app drew, with the newest picture of every pane. What didn't reach the screen comes with the next
// refresh.
static void panes_drew(MacShell *s, bool shown) {
    s->panes->drew = true;
    s->panes->waits = !shown;
}

static bool panes_move(const MacShell *s) {
    if (!s->panes || s->covered) return false;
    if (s->panes->drew || s->panes->waits) return true;
    for (uint32_t i = 0; i < PANES_MAX; i++) if (pane_ticks(s, g_panes[i])) return true;
    return false;
}

// An app draws nothing while nobody can see its pane or the window. One that has no place yet makes its first picture.
static void panes_sync_covered(MacShell *s) {
    for (uint32_t i = 0; s->panes && i < PANES_MAX; i++) {
        Pane *p = g_panes[i];
        if (!p || p->shell != s->handle || p->to_app == MACH_PORT_NULL) continue;
        bool covered = s->covered || (p->placed && !p->shown);
        if (covered != p->covered && pane_say(p, (PaneSays){ .kind = PANE_COVERED, .a = covered }, NULL, 0)) p->covered = covered;
    }
}

static void pane_say_size(MacShell *s, Pane *p) {
    p->scale = s->scale * s->ui_scale;
    (void)pane_say(p, (PaneSays){ .kind = PANE_SIZE, .a = p->w, .b = p->h, .f = p->scale }, NULL, 0);
}

// ---- What the apps say

static void pane_wants_ticks(MacShell *s, Pane *p, bool wants) {
    if (p->ticks == wants) return;
    p->ticks = wants;
    if (s && s->panes) set_display_link_active(s, s->link_app);
}

static void pane_over(Pane *p, int32_t status) {
    if (p->over) return;
    BORROW_SHELL(s, p->shell);
    pane_wants_ticks(s, p, false);
    p->over = true;
    p->status = status;
    pane_access_end(p);
    pane_drag_ended(p);
    pane_panels_end(p);
    panes_bar_stale();
    p->later = nil;
    p->marked = nil;
    if (g_popup.menu && g_popup.host == p->handle) [g_popup.menu cancelTracking];
    if (!s || !s->panes) return;
    // Nobody is left to hear what a person answers.
    if (s->window && [g_sheets[@(s->handle)] isEqual:@(p->handle)] && s->window.attachedSheet) {
        [s->window endSheet:s->window.attachedSheet returnCode:NSModalResponseCancel];
    }
    if (s->panes->focused == p->handle) s->panes->focus_stale = true;
    if (s->panes->hovered == p->handle) { s->panes->hovered = 0uLL; s->panes->cursor_stale = true; }
    pane_repaint(s);
}

static void pane_popup(Pane *p, const PaneSays *says, const uint8_t *bytes) {
    float at[4];
    if (says->len < sizeof at) return;
    memcpy(at, bytes, sizeof at);
    bool ok = p->shown && isfinite(at[0]) && isfinite(at[1]) && isfinite(at[2]) && isfinite(at[3])
        && popup_menu_for(p->handle, (uint64_t)says->a, (uint64_t)says->b, at[0] + (float)p->x, at[1] + (float)p->y, at[2], at[3],
                          bytes + sizeof at, says->len - sizeof at);
    // The app waits for an answer in any case.
    if (!ok) push_answer(p->handle, UI_ANSWER_POPUP, 0u, (uint32_t)says->a);
}

// An app that changes its menus all the time is heard a few times a second.
static void pane_bar_changed(Pane *p) {
    if (p->bar_waits) return;
    uint64_t at = p->bar_ns + PANE_BAR_MS * NSEC_PER_MSEC, now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW), handle = p->handle;
    if (now >= at) { p->bar_ns = now; panes_bar_stale(); return; }
    p->bar_waits = true;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(at - now)), dispatch_get_main_queue(), ^{
        Pane *each = pane_of(handle);
        if (!each) return;
        each->bar_waits = false;
        pane_bar_changed(each);
    });
}

static void pane_ask(Pane *p, const PaneSays *says, const uint8_t *bytes) {
    if (says->a == UI_ASK_BAR) {
        p->bar = [NSData dataWithBytes:bytes length:says->len];
        p->bar_token = (uint32_t)says->b;
        pane_bar_changed(p);
        return;
    }
    if (says->a == UI_ASK_SHEET) { pane_set_sheet(p, says, bytes); return; }
    if (says->a == UI_ASK_FILL) { (void)ask_for(p->handle, UI_ASK_FILL, (uint64_t)says->b, bytes, says->len); return; }
    // A person can answer one after the other, but not hundreds.
    p->asks++;
    if (p->asks > PANE_ASKS_MAX || !ask_for(p->handle, (uint64_t)says->a, (uint64_t)says->b, bytes, says->len)) push_answer(p->handle, UI_ANSWER_DIALOG, 0u, (uint32_t)says->b);
}

// Anything may come from an app, so nothing here trusts it.
static void pane_hear(Pane *p, PaneMessage *m) {
    const PaneSays *says = &m->head.says;
    mach_port_t right = m->head.port.name;
    BORROW_SHELL(s, p->shell);
    if (!s || p->over) { pane_forget(right); return; }
    switch ((PaneKind)says->kind) {
        case PANE_HELLO:
            if (p->to_app == MACH_PORT_NULL && right != MACH_PORT_NULL) {
                p->to_app = right;
                right = MACH_PORT_NULL;
                pane_say_size(s, p);
                panes_sync_covered(s);
                p->look = -1;
                s->panes->look_stale = true;
                panes_settle(s);
            }
            break;
        case PANE_WANTS_TICKS: pane_wants_ticks(s, p, says->a != 0); break;
        case PANE_TITLE: {
            size_t n = ui_utf8_clamp(m->bytes, says->len, sizeof p->title - 1u);
            memcpy(p->title, m->bytes, n);
            p->title[n] = '\0';
            pane_repaint(s);
            break;
        }
        case PANE_CURSOR:
            if (says->a < 0 || says->a > UI_CURSOR_LAST) break;
            p->cursor = (uint32_t)says->a;
            if (s->panes->hovered == p->handle) { s->panes->cursor_stale = true; panes_settle(s); }
            break;
        case PANE_CARET:
            if (says->len != sizeof p->caret) break;
            memcpy(&p->caret, m->bytes, sizeof p->caret);
            if (!isfinite(p->caret.x) || !isfinite(p->caret.y) || !isfinite(p->caret.w) || !isfinite(p->caret.h)) p->caret = (UiImeCursor){ 0 };
            p->caret_stale = true;
            break;
        case PANE_SPOTS: {
            uint32_t n = (uint32_t)(says->len / sizeof(UiTextSpot));
            free(p->spots);
            p->spots = n ? malloc(n * sizeof *p->spots) : NULL;
            p->spot_n = p->spots ? n : 0u;
            if (p->spots) memcpy(p->spots, m->bytes, n * sizeof *p->spots);
            for (uint32_t i = 0; i < p->spot_n; i++) {
                UiTextSpot at = p->spots[i];
                if (!isfinite(at.x) || !isfinite(at.y) || (i && at.at < p->spots[i - 1u].at)) p->spot_n = 0u;
            }
            p->caret_stale = true;
            break;
        }
        case PANE_POPUP: pane_popup(p, says, m->bytes); break;
        case PANE_ASK: pane_ask(p, says, m->bytes); break;
        case PANE_BYE: pane_over(p, 0); break;
        // Only the app that has the keyboard may take it along to another window.
        case PANE_FRONT:
            if (NSApp.isActive && s->panes->focused == p->handle) {
                NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:p->pid];
                if (app) [NSApp yieldActivationToApplication:app];
                (void)pane_say(p, (PaneSays){ .kind = PANE_FRONT }, NULL, 0);
            }
            break;
        case PANE_TAKES: case PANE_LEND_FILES: case PANE_LEND_ONE: pane_hear_drag(s, p, says, right); break;
        case PANE_SHARE: case PANE_PREVIEW: pane_hear_panel(s, p, says, right); break;
        case PANE_ACCESS: case PANE_ANNOUNCE: pane_hear_access(s, p, says, m->bytes, right); break;
        case PANE_OWN_KEYS: pane_set_own_keys(p, says, m->bytes); break;
        default: break;
    }
    pane_forget(right);
}

// Hears what an app has said. Of its pictures only the newest counts, and the rest of a flood waits, so that the window
// goes on.
enum { PANE_HEARS = 64, PANE_TIRED_MS = 4 };

static void pane_listen(uint64_t handle) {
    static PaneMessage m;
    PaneSays shot = { 0 };
    mach_port_t shot_right = MACH_PORT_NULL;
    int n = 0;
    uint64_t began = clock_gettime_nsec_np(CLOCK_UPTIME_RAW), spent = 0;
    for (; n < PANE_HEARS && spent < PANE_TIRED_MS * NSEC_PER_MSEC; n++, spent = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - began) {
        Pane *p = pane_of(handle);
        PaneGot got = p ? pane_receive(p->inbox, &m) : PANE_GOT_NONE;
        if (got == PANE_GOT_NONE) break;
        if (got == PANE_GOT_JUNK) continue;
        if (m.head.says.kind != PANE_FRAME || p->over) { pane_hear(p, &m); continue; }
        PaneSays next = m.head.says;
        mach_port_t right = m.head.port.name;
        if (shot.kind && next.b < shot.b) {
            PaneSays older = next;
            mach_port_t old_right = right;
            next = shot; right = shot_right;
            shot = older; shot_right = old_right;
        }
        if (shot.kind) (void)pane_say(p, (PaneSays){ .kind = PANE_TOOK, .a = shot.a }, NULL, 0);
        pane_forget(shot_right);
        shot = next;
        shot_right = right;
    }
    Pane *p = pane_of(handle);
    if (p && !p->over) {
        BORROW_SHELL(s, p->shell);
        if (s && s->panes) {
            if (shot.kind) pane_picture(s, p, &shot, shot_right);
            if (p->caret_stale) pane_caret(s, p);
            if (p->later.count) pane_catch_up(p);
        }
    }
    pane_forget(shot_right);
    if (!p || p->tired || (n < PANE_HEARS && spent < PANE_TIRED_MS * NSEC_PER_MSEC)) return;
    p->tired = true;
    dispatch_suspend(p->heard);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)MAX(spent, PANE_TIRED_MS * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
        Pane *each = pane_of(handle);
        if (!each || !each->tired) return;
        each->tired = false;
        dispatch_resume(each->heard);
    });
}

// While a person drags the edge of the window or a divider in it, its frame waits for the panes to draw their new size, so that they move
// as one. All of them together get less than a refresh of a fast display, and an app that misses it gets no more until
// it has caught up.
enum { PANE_SIZE_WAIT_NS = 8 * 1000 * 1000 };

static bool pane_fits(const MacShell *s, const Pane *p) {
    double scale = (double)s->scale * (double)s->ui_scale;
    return llabs(llround(p->w * scale) - (long long)p->shot_w) <= 1 && llabs(llround(p->h * scale) - (long long)p->shot_h) <= 1;
}

static void pane_await_size(MacShell *s, uint64_t handle) {
    ShellPanes *all = s->panes;
    uint64_t now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    if (now - all->size_wait_ns >= PANE_SIZE_WAIT_NS) all->size_wait_ns = now;
    uint64_t until = all->size_wait_ns + PANE_SIZE_WAIT_NS;
    all->sizing = true;
    for (;;) {
        Pane *p = pane_of(handle);
        if (!p || p->over || p->late || p->behind || p->tired || p->to_app == MACH_PORT_NULL || pane_fits(s, p)) break;
        now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
        // Says whether a message is there, and leaves it.
        mach_msg_header_t head;
        kern_return_t kr = now >= until ? MACH_RCV_TIMED_OUT
            : mach_msg(&head, MACH_RCV_MSG | MACH_RCV_LARGE | MACH_RCV_TIMEOUT, 0, sizeof head, p->inbox, (mach_msg_timeout_t)((until - now + 999999u) / 1000000u), MACH_PORT_NULL);
        if (kr != MACH_RCV_TOO_LARGE) { p->late = kr == MACH_RCV_TIMED_OUT; break; }
        pane_listen(handle);
    }
    all->sizing = false;
}

// Processes are watched until they have ended, also after their pane is gone, so none is left as a zombie.
static NSMutableDictionary<NSNumber *, dispatch_source_t> *g_pane_processes;

static void pane_reap(uint64_t handle, pid_t pid) {
    if (!g_pane_processes[@(pid)]) return;
    int status = 0;
    pid_t got = waitpid(pid, &status, WNOHANG);
    if (got == 0) return;
    if (got < 0 && errno == EINTR) { dispatch_async(dispatch_get_main_queue(), ^{ pane_reap(handle, pid); }); return; }
    dispatch_source_cancel(g_pane_processes[@(pid)]);
    [g_pane_processes removeObjectForKey:@(pid)];
    Pane *p = pane_of(handle);
    if (!p) return;
    // Its last words may still wait.
    pane_listen(handle);
    pane_over(p, got == pid ? status : 0);
}

static void pane_watch(uint64_t handle, pid_t pid) {
    if (!g_pane_processes) g_pane_processes = [NSMutableDictionary dictionary];
    dispatch_source_t ended = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, (uintptr_t)pid, DISPATCH_PROC_EXIT, dispatch_get_main_queue());
    g_pane_processes[@(pid)] = ended;
    dispatch_source_set_event_handler(ended, ^{
        pane_reap(handle, pid);
        // The kernel can say so just before there is anything to reap.
        if (g_pane_processes[@(pid)]) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ pane_reap(handle, pid); });
    });
    dispatch_activate(ended);
    // It may have ended before anyone watched.
    dispatch_async(dispatch_get_main_queue(), ^{ pane_reap(handle, pid); });
}

// ---- What the window's app does with them

// Starts `program` for a pane of `w` by `h` points that shows in the external slot `slot`. `args` are words that end
// with a zero byte each. Gives the pane, or 0.
uint64_t blood_mac_pane_start(uint64_t host, uint64_t slot, uint64_t w, uint64_t h, const uint8_t *program, uint64_t program_len,
                              const uint8_t *args, uint64_t args_len) {
    BORROW_SHELL(s, host);
    if (!s || ![NSThread isMainThread] || !program || program_len == 0 || program_len >= PATH_MAX || slot == 0 || slot > UI_MAX_EXTERNAL
        || w == 0 || h == 0 || w > 16384 || h > 16384 || args_len > 65536 || (args_len && (!args || args[args_len - 1] != 0))) return 0uLL;
    uint32_t ix = 0;
    while (ix < PANES_MAX && g_panes[ix]) ix++;
    if (ix == PANES_MAX) return 0uLL;
    Pane *p = panes_for(s) ? calloc(1, sizeof *p) : NULL;
    if (!p) return 0uLL;
    static uint64_t made;
    *p = (Pane){ .handle = PANE_HANDLE | ++made, .shell = host, .slot = (uint32_t)slot, .w = (uint32_t)w, .h = (uint32_t)h, .look = -1 };
    p->inbox = pane_inbox(PANE_WINDOW_QUEUE);

    char path[PATH_MAX], given[96];
    memcpy(path, program, program_len);
    path[program_len] = '\0';
    snprintf(given, sizeof given, "MISO_PANE=%u %u %.3f %u", p->w, p->h, (double)(s->scale * s->ui_scale), (unsigned)pane_look(s, p));
    char *argv[258] = { path };
    size_t argc = 1, words = 0;
    for (uint64_t i = 0; i < args_len; i++) words += args[i] == 0;
    for (uint64_t i = 0; i < args_len && words <= 256; i += strlen((const char *)args + i) + 1) argv[argc++] = (char *)(uintptr_t)(args + i);
    char **was = *_NSGetEnviron();
    size_t count = 0;
    while (was[count]) count++;
    char **env = calloc(count + 2, sizeof *env);
    int failed = words > 256 ? E2BIG : ENOMEM;
    if (env && words <= 256 && p->inbox != MACH_PORT_NULL) {
        size_t n = 0;
        for (size_t i = 0; i < count; i++) if (strncmp(was[i], "MISO_PANE=", 10) != 0) env[n++] = was[i];
        env[n] = given;
        posix_spawnattr_t attr;
        posix_spawn_file_actions_t files;
        posix_spawnattr_init(&attr);
        posix_spawn_file_actions_init(&files);
        posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
        // It starts with the signals of a new process, whatever this one blocks or ignores.
        sigset_t none, every;
        sigemptyset(&none);
        sigfillset(&every);
        posix_spawnattr_setsigmask(&attr, &none);
        posix_spawnattr_setsigdefault(&attr, &every);
        for (int fd = 0; fd < 3; fd++) posix_spawn_file_actions_addinherit_np(&files, fd);
        // The app inherits the port, and this process has it registered only meanwhile.
        (void)mach_ports_register(mach_task_self(), &p->inbox, 1);
        failed = posix_spawn(&p->pid, path, &files, &attr, argv, env);
        (void)mach_ports_register(mach_task_self(), NULL, 0);
        posix_spawn_file_actions_destroy(&files);
        posix_spawnattr_destroy(&attr);
    }
    free(env);
    if (failed) {
        fprintf(stderr, "ui: %s didn't start: %s\n", path, strerror(failed));
        pane_close_inbox(p->inbox);
        free(p);
        return 0uLL;
    }
    g_panes[ix] = p;
    uint64_t handle = p->handle;
    mach_port_t inbox = p->inbox;
    p->heard = dispatch_source_create(DISPATCH_SOURCE_TYPE_MACH_RECV, inbox, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(p->heard, ^{ @autoreleasepool { pane_listen(handle); } });
    dispatch_source_set_cancel_handler(p->heard, ^{ pane_close_inbox(inbox); });
    dispatch_activate(p->heard);
    pane_watch(handle, p->pid);
    return handle;
}

// Where the pane is now, in whole points, and whether it shows.
uint64_t blood_mac_pane_place(uint64_t pane, int64_t x, int64_t y, uint64_t w, uint64_t h, uint64_t shown) {
    Pane *p = pane_of(pane);
    if (!p || w == 0 || h == 0 || w > 16384 || h > 16384) return 0uLL;
    BORROW_SHELL(s, p->shell);
    if (!s) return 0uLL;
    if (x < -16384 || x > 16384 || y < -16384 || y > 16384) return 0uLL;
    bool sized = p->w != w || p->h != h || p->scale != s->scale * s->ui_scale, moved = p->x != x || p->y != y, turned = p->shown != (shown != 0);
    p->x = (int32_t)x; p->y = (int32_t)y; p->w = (uint32_t)w; p->h = (uint32_t)h; p->shown = shown != 0;
    p->placed = true;
    if (sized) pane_say_size(s, p);
    panes_sync_covered(s);
    if (turned && !p->shown) pane_panels_end(p);
    if (!p->shown && s->panes->hovered == pane) {
        s->panes->hovered = 0uLL;
        s->panes->cursor_stale = true;
        pane_unhover(pane, (HostEvent){ .t_ns = shell_now_ns(s) });
        panes_settle(s);
    }
    // A button that the window's own app has is on a divider, when a pane gets a new size.
    bool dragged = s->in_live_resize || (s->panes->buttons && !s->panes->grabbed);
    if (sized && p->shown && dragged && !s->headless) {
        pane_await_size(s, pane);
        p = pane_of(pane);
        if (!p) return 1uLL;
    }
    if (moved) pane_caret(s, p);
    if (sized || turned || moved) pane_access_moved(s, p);
    return 1uLL;
}

// Gives the keyboard to a pane, or with 0 back to the window's app.
uint64_t blood_mac_pane_focus(uint64_t host, uint64_t pane) {
    BORROW_SHELL(s, host);
    Pane *p = pane_of(pane);
    if (!s || !s->panes || (pane && (!p || p->shell != host))) return 0uLL;
    if (s->panes->focused == pane) return 1uLL;
    s->panes->focused = pane;
    s->panes->focus_stale = true;
    panes_settle(s);
    return 1uLL;
}

// The places of the window's own app that lie over its panes. The pointer, drags and VoiceOver find the window's app
// there. They replace those from before.
uint64_t blood_mac_pane_own(uint64_t host, const PaneArea *areas, uint64_t count) {
    BORROW_SHELL(s, host);
    if (!s || ![NSThread isMainThread] || count > PANE_OWN_MAX || (count && !areas) || !panes_for(s)) return 0uLL;
    ShellPanes *all = s->panes;
    uint32_t n = (uint32_t)count;
    size_t size = n * sizeof *areas;
    if (n == all->own_at_n && (!n || memcmp(areas, all->own_at, size) == 0)) return 1uLL;
    if (n) memcpy(all->own_at, areas, size);
    all->own_at_n = n;
    // What is under a pointer that rests may be another now.
    if (all->at_x < 0 || all->at_y < 0 || all->buttons) return 1uLL;
    Pane *p = pane_at(host, all->at_x, all->at_y);
    if ((p ? p->handle : 0uLL) == all->hovered) return 1uLL;
    (void)inbox_push(s, (HostEvent){ .kind = UI_INBOX_EV_MOVE, .a = all->at_x, .b = all->at_y, .t_ns = shell_now_ns(s) });
    post_wakeup_event();
    return 1uLL;
}

// The window's own shortcuts, which reach its app also while a pane has the keyboard. They replace those from before.
uint64_t blood_mac_pane_keys(uint64_t host, const PaneKey *keys, uint64_t count) {
    BORROW_SHELL(s, host);
    if (!s || ![NSThread isMainThread] || count > PANE_KEYS_MAX || (count && !keys)) return 0uLL;
    if (!panes_for(s)) return 0uLL;
    if (count) memcpy(s->panes->keys, keys, (size_t)count * sizeof *keys);
    s->panes->key_n = (uint32_t)count;
    return 1uLL;
}

uint64_t blood_mac_pane_focused(uint64_t host) {
    BORROW_SHELL(s, host);
    return s && s->panes ? s->panes->focused : 0uLL;
}

// The width of the picture in the upper half and its height in the lower, in pixels. 0 before the first.
uint64_t blood_mac_pane_picture(uint64_t pane) {
    Pane *p = pane_of(pane);
    return p ? (uint64_t)p->shot_w << 32 | p->shot_h : 0uLL;
}

// 0 while the app runs, 1 after it closed its window or ended well, and 2 after it crashed or failed.
uint64_t blood_mac_pane_over(uint64_t pane) {
    Pane *p = pane_of(pane);
    return !p ? 1uLL : !p->over ? 0uLL : p->status == 0 ? 1uLL : 2uLL;
}

uint64_t blood_mac_pane_title(uint64_t pane, uint8_t *out, uint64_t cap) {
    Pane *p = pane_of(pane);
    if (!p || !out) return 0uLL;
    size_t n = ui_utf8_clamp((const uint8_t *)p->title, strlen(p->title), (size_t)cap);
    memcpy(out, p->title, n);
    return n;
}

// Asks the app to close its window, as ⌘Q would. It may ask the person first, or take its time to save.
uint64_t blood_mac_pane_ask_close(uint64_t pane) { return pane_say(pane_of(pane), (PaneSays){ .kind = PANE_CLOSE }, NULL, 0); }

// Lets go of the pane. An app that still runs sees its window gone, and ends once it has saved.
uint64_t blood_mac_pane_drop(uint64_t pane) {
    Pane *p = pane_of(pane);
    if (!p || ![NSThread isMainThread]) return 0uLL;
    BORROW_SHELL(s, p->shell);
    if (!p->over) pane_over(p, 0);
    if (s && s->panes) {
        if (s->panes->focused == pane) { s->panes->focused = 0uLL; s->panes->focus_stale = true; }
        // Another pane may have its place by now.
        bool reused = false;
        for (uint32_t i = 0; i < PANES_MAX; i++) reused |= g_panes[i] && g_panes[i] != p && g_panes[i]->shell == p->shell && g_panes[i]->slot == p->slot;
        if (s->metal && !reused) (void)ui_metal_clear_external(s->metal, p->slot);
    }
    for (uint32_t i = 0; i < PANES_MAX; i++) if (g_panes[i] == p) g_panes[i] = NULL;
    // A source that rests can't be let go of.
    if (p->tired) dispatch_resume(p->heard);
    dispatch_source_cancel(p->heard);
    pane_forget(p->to_app);
    p->heard = nil;
    free(p->spots);
    p->bar = nil;
    p->later = nil;
    p->marked = nil;
    free(p);
    if (s && s->panes) panes_settle(s);
    return 1uLL;
}

static void panes_close(MacShell *s) {
    if (!s->panes) return;
    for (uint32_t i = 0; i < PANES_MAX; i++) if (g_panes[i] && g_panes[i]->shell == s->handle) (void)blood_mac_pane_drop(g_panes[i]->handle);
    free(s->panes->own_spots);
    free(s->panes);
    s->panes = NULL;
}

// View.look keeps the shared palette except where Windows supplies an override.
enum {
    LOOK_DARK = 1,
    LOOK_CONTRAST = 2,
    LOOK_REDUCE_MOTION = 4,
    LOOK_OPAQUE = 8,
    LOOK_OVERLAY = 16,
    LOOK_KEY = 64,
    LOOK_ACTIVE = 128,
    LOOK_NAV = 256,
    LOOK_DIFFERENTIATE = 512,
    LOOK_NO_BUTTONS = 1024,
    LOOK_STANDARD_COLORS = 2048
};
#define LOOK_READ (1ull << 31)

static void system_ink(float *out, int slot, COLORREF rgb) {
    float *c = out + slot * 4;
    c[0] = ui_win_srgb_to_lin(GetRValue(rgb));
    c[1] = ui_win_srgb_to_lin(GetGValue(rgb));
    c[2] = ui_win_srgb_to_lin(GetBValue(rgb));
    c[3] = 1;
}

static void look_changed(WinShell *s) {
    if (!s->self_handle)
        return;
    push_event_shell(s, (HostEvent){.kind = UI_EV_LOOK, .t_ns = mono_ns()});
    signal_wake(s);
}

static bool system_light(void) {
    uint32_t prefs[BLOOD_WIN_APPEARANCE_WORDS] = {0};
    blood_win_system_appearance(prefs, ARRAYSIZE(prefs));
    if (prefs[0] & BLOOD_WIN_APPEARANCE_HIGH_CONTRAST) {
        COLORREF bg = GetSysColor(COLOR_WINDOW);
        return GetRValue(bg) + GetGValue(bg) + GetBValue(bg) > 382;
    }
    return (prefs[0] & BLOOD_WIN_APPEARANCE_APPS_LIGHT) != 0;
}

static void refresh_appearance(WinShell *s) {
    if (!s->self_handle || !s->gpu || s->headless)
        return;
    if (s->appearance == FOLLOW_SYSTEM && !s->hidden) {
        bool light = system_light();
        if (light != s->theme_light)
            blood_ui_set_theme(s->self_handle, light);
    }
    look_changed(s);
}

uint64_t blood_ui_set_appearance(uint64_t host, uint64_t mode) {
    BORROW_SHELL(s, host);
    if (!s || mode > FORCE_DARK)
        return 0;
    s->appearance = mode;
    bool light =
        mode == FOLLOW_SYSTEM ? (s->headless || s->hidden ? s->theme_light : system_light()) : mode == FORCE_LIGHT;
    if (light == s->theme_light)
        return 1;
    uint64_t result = blood_ui_set_theme(host, light);
    look_changed(s);
    return result;
}

uint64_t blood_ui_look(uint64_t host, float *out, uint64_t count) {
    BORROW_SHELL(s, host);
    if (!s || !out || count < 128)
        return 0;
    memset(out, 0, 128 * sizeof(float));
    uint64_t flags = LOOK_READ | LOOK_STANDARD_COLORS | LOOK_NAV | LOOK_OVERLAY;
    if (!s->theme_light)
        flags |= LOOK_DARK;
    // No native caption is drawn into an offscreen frame.
    if (s->headless)
        flags |= LOOK_NO_BUTTONS;
    if (s->headless || s->hidden)
        return flags | LOOK_ACTIVE | LOOK_KEY | (500ull << 32);
    if (s->win_active)
        flags |= LOOK_ACTIVE | LOOK_KEY;
    if (s->fullscreen || !s->unified_toolbar)
        flags |= LOOK_NO_BUTTONS;
    uint32_t prefs[BLOOD_WIN_APPEARANCE_WORDS] = {0};
    blood_win_system_appearance(prefs, ARRAYSIZE(prefs));
    if (prefs[0] & BLOOD_WIN_APPEARANCE_REDUCE_MOTION)
        flags |= LOOK_REDUCE_MOTION;
    if (!(prefs[0] & BLOOD_WIN_APPEARANCE_TRANSPARENCY))
        flags |= LOOK_OPAQUE;
    if (prefs[0] & BLOOD_WIN_APPEARANCE_HIGH_CONTRAST) {
        flags |= LOOK_CONTRAST | LOOK_OPAQUE | LOOK_DIFFERENTIATE;
        static const int roles[] = {COLOR_WINDOWTEXT, COLOR_WINDOWTEXT, COLOR_WINDOWTEXT,    COLOR_WINDOWTEXT,
                                    COLOR_WINDOWTEXT, COLOR_GRAYTEXT,   COLOR_GRAYTEXT,      COLOR_HOTLIGHT,
                                    COLOR_WINDOWTEXT, COLOR_WINDOW,     COLOR_WINDOW,        COLOR_WINDOW,
                                    COLOR_WINDOW,     COLOR_BTNFACE,    COLOR_BTNFACE,       COLOR_BTNFACE,
                                    COLOR_BTNFACE,    COLOR_BTNFACE,    COLOR_BTNFACE,       COLOR_HIGHLIGHT,
                                    COLOR_HIGHLIGHT,  COLOR_HIGHLIGHT,  COLOR_HIGHLIGHTTEXT, COLOR_HIGHLIGHT,
                                    COLOR_HIGHLIGHT,  COLOR_WINDOWTEXT, COLOR_HIGHLIGHT};
        for (unsigned i = 0; i < ARRAYSIZE(roles); i++)
            system_ink(out, i, GetSysColor(roles[i]));
    } else if (prefs[0] & BLOOD_WIN_APPEARANCE_HAS_ACCENT) {
        system_ink(out, 19, prefs[1]);
        system_ink(out, 25, prefs[1]);
    }
    return flags | ((uint64_t)GetDoubleClickTime() << 32);
}

// The app itself, beside its windows (host/app.blood): a shell without a window and without a surface, whose inbox
// works like that of a window.
//
// Still open here: an icon in the notification area (blood_ui_app_set_item), one copy at a time
// (blood_ui_app_claim), and UI_EV_ACTIVE. Each answers 0 until then, and an app that nobody could reach any more ends
// with its last window.

uint64_t blood_ui_app_open(uint64_t how) {
    const bool headless = (how & UI_APP_HEADLESS) != 0;
    if (!headless && app_host)
        return app_host;
    ensure_win_init();
    WinShell *s = calloc(1, sizeof(WinShell));
    if (!s)
        return 0;
    s->owner_tid = GetCurrentThreadId();
    InitializeSRWLock(&s->mu);
    InitializeSRWLock(&s->a11y_mu);
    ui_shell_core_init(&s->core, false);
    s->headless = s->custom_headless = headless;
    s->hidden = true;
    s->scale = s->ui_scale = s->opacity = 1.f;
    s->wake_event = CreateEventW(NULL, FALSE, FALSE, NULL);
    const uint64_t handle = s->wake_event ? ui_host_table_alloc(&g_shells, s) : 0;
    if (!handle) {
        destroy_shell(s, false);
        return 0;
    }
    s->self_handle = handle;
    if (!headless)
        app_host = handle;
    return handle;
}
// Windows has no Dock. A window has its button in the taskbar by itself.
uint64_t blood_ui_app_show_in_dock(uint64_t app, uint64_t on) { return 0; }
uint64_t blood_ui_app_set_item(uint64_t app, uint64_t token, const uint8_t *wire_ptr, uint64_t wire_len) {
    BORROW_SHELL(s, app);
    return s && s->headless;
}
uint64_t blood_ui_app_claim(const uint8_t *path_ptr, uint64_t path_len, uint64_t wait_ms) { return 0; }

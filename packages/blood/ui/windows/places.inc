// Where windows were, by their name, in the registry of the person. A floating panel is as large as its content, so only
// its corner counts. Every other window comes back with its size, and maximized if it was.
static const WCHAR panel_places[] = L"Software\\Codevisor\\Panels";
static const WCHAR window_places[] = L"Software\\Codevisor\\Windows";
typedef struct {
    WINDOWPLACEMENT at;
    UINT dpi;
} KeptPlace;

static RECT in_reach(RECT r) {
    MONITORINFO info = {.cbSize = sizeof info};
    if (!GetMonitorInfoW(MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST), &info)) return r;
    const RECT room = info.rcWork;
    const LONG w = min(r.right - r.left, room.right - room.left), h = min(r.bottom - r.top, room.bottom - room.top);
    const LONG x = max(room.left, min(r.left, room.right - w)), y = max(room.top, min(r.top, room.bottom - h));
    return (RECT){x, y, x + w, y + h};
}
static bool is_floating(const WinShell *s) { return s->is_panel && !s->is_overlay; }
// A display that goes away takes the panels on it along, and nothing else would bring them back.
static void keep_panel_in_reach(WinShell *s) {
    RECT r;
    if (!is_floating(s) || !GetWindowRect(s->hwnd, &r)) return;
    const RECT to = in_reach(r);
    if (to.left != r.left || to.top != r.top)
        SetWindowPos(s->hwnd, NULL, to.left, to.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
}
// When somebody changed the scale of the only display, Windows told the window of the app and not its panel. So a panel
// looks itself, with each frame.
static void fit_panel_to_display(WinShell *s) {
    RECT r;
    if (!is_floating(s) || s->headless || !s->hwnd || !GetWindowRect(s->hwnd, &r)) return;
    const float scale = monitor_dpi_scale(MonitorFromWindow(s->hwnd, MONITOR_DEFAULTTONEAREST), s->hwnd);
    if (fabsf(scale - s->scale) < 0.001f) return;
    const long dpi = lroundf(scale * 96.0f);
    // The app hears of it as an event, and isn't asked for another frame within this one.
    s->resizing_programmatic_depth++;
    SendMessageW(s->hwnd, WM_DPICHANGED, MAKEWPARAM(dpi, dpi), (LPARAM)&r);
    if (s->resizing_programmatic_depth > 0u) s->resizing_programmatic_depth--;
    if (win_shell_alive(s)) keep_panel_in_reach(s);
}
static void keep_place(WinShell *s) {
    if (!s->hwnd || !s->place_name[0] || !g_reg_set_key_value_w) return;
    KeptPlace kept = {.at.length = sizeof kept.at, .dpi = GetDpiForWindow(s->hwnd)};
    if (!is_floating(s)) {
        if (s->fullscreen) kept.at = s->saved_placement;
        else if (!GetWindowPlacement(s->hwnd, &kept.at)) return;
        g_reg_set_key_value_w(HKEY_CURRENT_USER, window_places, s->place_name, REG_BINARY, &kept, sizeof kept);
        return;
    }
    RECT r;
    if (IsIconic(s->hwnd) || !GetWindowRect(s->hwnd, &r)) return;
    const POINT corner = {r.left, r.top};
    g_reg_set_key_value_w(HKEY_CURRENT_USER, panel_places, s->place_name, REG_BINARY, &corner, sizeof corner);
}
static bool read_place(const WCHAR *places, const WCHAR *name, void *out, DWORD size) {
    DWORD bytes = size;
    PFN_RegGetValueW read = win_reg_get_value_w();
    return read && read(HKEY_CURRENT_USER, places, name, RRF_RT_REG_BINARY, NULL, out, &bytes) == ERROR_SUCCESS && bytes == size;
}
static uint64_t restore_window(WinShell *s) {
    KeptPlace kept;
    if (!read_place(window_places, s->place_name, &kept, sizeof kept) || kept.at.length != sizeof kept.at || !kept.dpi) return 0;
    RECT *r = &kept.at.rcNormalPosition;
    const int dpi = lroundf(monitor_dpi_scale(MonitorFromRect(r, MONITOR_DEFAULTTONEAREST), s->hwnd) * 96.f);
    r->right = r->left + MulDiv(r->right - r->left, dpi, (int)kept.dpi);
    r->bottom = r->top + MulDiv(r->bottom - r->top, dpi, (int)kept.dpi);
    *r = in_reach(*r);
    const bool was_minimized = kept.at.showCmd == SW_SHOWMINIMIZED;
    s->first_show = kept.at.showCmd == SW_SHOWMAXIMIZED || (was_minimized && (kept.at.flags & WPF_RESTORETOMAXIMIZED))
                        ? SW_SHOWMAXIMIZED : SW_SHOW;
    kept.at.showCmd = SW_HIDE;
    kept.at.flags = 0;
    RECT inside;
    if (!SetWindowPlacement(s->hwnd, &kept.at) || !GetClientRect(s->hwnd, &inside)) return 0;
    const float scale = effective_scale(s);
    return (uint64_t)lroundf(inside.right / scale) << 32 | (uint32_t)lroundf(inside.bottom / scale);
}
static void restore_panel(WinShell *s) {
    POINT corner;
    RECT r;
    if (!read_place(panel_places, s->place_name, &corner, sizeof corner) || !GetWindowRect(s->hwnd, &r)) return;
    r = in_reach((RECT){corner.x, corner.y, corner.x + r.right - r.left, corner.y + r.bottom - r.top});
    SetWindowPos(s->hwnd, NULL, r.left, r.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
}
uint64_t blood_ui_remember_place(uint64_t host, const uint8_t *name, uint64_t n, const uint8_t *former, uint64_t former_n) {
    (void)former;
    (void)former_n;
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd || s->is_overlay || !name || !n || n >= ARRAYSIZE(s->place_name)) return 0;
    const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (LPCCH)name, (int)n, s->place_name, ARRAYSIZE(s->place_name) - 1);
    s->place_name[count] = 0;
    if (!count) return 0;
    if (!is_floating(s)) return restore_window(s);
    restore_panel(s);
    return 0;
}

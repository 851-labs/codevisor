// Which presses a panel that is made of parts takes: those on its parts, and the window below gets the others. Included in
// shell_win.c.
//
// HTTRANSPARENT alone passes a press on only to windows of this thread, and a region would cut off the soft shadows. So the
// panel lets everything through from the moment that the pointer is beside its parts until it isn't any more. No window
// hears of the pointer meanwhile, so a timer looks. It runs only then. A finger has no way there, and is always taken.

enum { TIMER_PARTS = 0x5041, PART_NUMBERS = 5, LOOK_FOR_POINTER_MS = 15 };

static bool is_on_part(const WinShell *s, POINT on_screen) {
    POINT p = on_screen;
    if (!ScreenToClient(s->hwnd, &p)) return true;
    const float scale = (s->scale > 0.0f ? s->scale : 1.0f) * ui_scale_of(s);
    const float x = ((float)p.x + 0.5f) / scale, y = ((float)p.y + 0.5f) / scale;
    for (uint32_t i = 0u; i < s->part_n; i++) {
        const float *part = s->parts + i * PART_NUMBERS;
        const float half_w = part[2] / 2.0f, half_h = part[3] / 2.0f;
        const float r = fminf(part[4], fminf(half_w, half_h));
        // How far outside of the straight sides it is, with the corners taken off.
        const float dx = fabsf(x - part[0] - half_w) - (half_w - r), dy = fabsf(y - part[1] - half_h) - (half_h - r);
        if (dx <= 0.0f ? dy <= r : dy <= 0.0f ? dx <= r : dx * dx + dy * dy <= r * r) return true;
    }
    return false;
}
// Whether the pointer is over the panel and beside its parts. While a button is held, what was pressed keeps the pointer.
static bool is_beside_parts(const WinShell *s, POINT on_screen) {
    RECT r;
    return s->in_parts && s->part_n > 0u && !s->buttons_down && GetCapture() != s->hwnd && IsWindowVisible(s->hwnd)
        && GetWindowRect(s->hwnd, &r) && PtInRect(&r, on_screen) && !is_on_part(s, on_screen);
}
static void let_presses_through(WinShell *s, bool lets) {
    const LONG_PTR now = GetWindowLongPtrW(s->hwnd, GWL_EXSTYLE);
    const LONG_PTR next = lets ? now | WS_EX_TRANSPARENT : now & ~(LONG_PTR)WS_EX_TRANSPARENT;
    if (next != now) (void)SetWindowLongPtrW(s->hwnd, GWL_EXSTYLE, next);
    if (!lets) (void)KillTimer(s->hwnd, TIMER_PARTS);
    // Without the timer nothing would take it back.
    else if (!SetTimer(s->hwnd, TIMER_PARTS, LOOK_FOR_POINTER_MS, NULL)) (void)SetWindowLongPtrW(s->hwnd, GWL_EXSTYLE, now & ~(LONG_PTR)WS_EX_TRANSPARENT);
}
static void look_for_pointer(WinShell *s) {
    POINT p;
    if (!GetCursorPos(&p) || !is_beside_parts(s, p)) let_presses_through(s, false);
}

uint64_t blood_ui_set_panel_parts(uint64_t host, const float *parts, uint64_t n) {
    BORROW_SHELL(s, host);
    if (!s || !s->in_parts || n % PART_NUMBERS != 0uLL || n > ARRAYSIZE(s->parts) || (n > 0uLL && !parts)) return 0uLL;
    for (uint64_t i = 0uLL; i < n; i++) {
        const bool is_side = i % PART_NUMBERS >= 2uLL;
        if (!isfinite(parts[i]) || fabsf(parts[i]) > 16384.0f || (is_side && parts[i] < 0.0f)) return 0uLL;
    }
    if (n > 0uLL) memcpy(s->parts, parts, (size_t)n * sizeof *parts);
    s->part_n = (uint32_t)(n / PART_NUMBERS);
    // A part may have come under a pointer that rests.
    if (s->hwnd) look_for_pointer(s);
    return 1uLL;
}

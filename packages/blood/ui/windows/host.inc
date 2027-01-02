uint64_t blood_ui_window_number(uint64_t host) { return (uintptr_t)ui_win_hwnd_for_host(host); }
uint64_t blood_ui_content_size(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || s->headless)
        return 0;
    return ((uint64_t)s->w_pt << 32) | s->h_pt;
}
uint64_t blood_ui_refresh_hz(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd)
        return 0;
    MONITORINFOEXW info = {.cbSize = sizeof(info)};
    DEVMODEW mode = {.dmSize = sizeof(mode)};
    if (!GetMonitorInfoW(MonitorFromWindow(s->hwnd, MONITOR_DEFAULTTONEAREST), (MONITORINFO *)&info))
        return 0;
    return EnumDisplaySettingsW(info.szDevice, ENUM_CURRENT_SETTINGS, &mode) ? mode.dmDisplayFrequency : 0;
}
uint64_t blood_ui_move_window(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd)
        return 0;
    if (s->fullscreen || !(GetKeyState(VK_LBUTTON) & 0x8000)) return 0;
    // A floating panel has no title bar. All of it that takes no press itself moves it.
    POINT at;
    if (!is_floating(s) && (!s->unified_toolbar || !GetCursorPos(&at) || !ScreenToClient(s->hwnd, &at) || at.y < 0 ||
                            at.y >= s->titlebar_h_pt * effective_scale(s)))
        return 0;
    ReleaseCapture();
    return PostMessageW(s->hwnd, WM_NCLBUTTONDOWN, HTCAPTION, GetMessagePos());
}
uint64_t blood_ui_drain(uint64_t host, HostEvent *events, uint64_t cap) {
    BORROW_SHELL(s, host);
    if (!s || !events || !cap) return 0;
    if (s->headless && s->gpu) ui_gpu_wait(s->gpu);
    collect_glass(s);
    return drain_inbox(s, events, cap);
}
uint64_t blood_ui_set_text_spots(uint64_t host, const TextSpot *spots, uint64_t count) {
    BORROW_SHELL(s, host);
    if (!s || count > UINT32_MAX / sizeof(TextSpot) || (count && !spots))
        return 0;
    TextSpot *copy = count ? malloc(count * sizeof(TextSpot)) : NULL;
    if (count && !copy)
        return 0;
    if (count)
        memcpy(copy, spots, count * sizeof(TextSpot));
    free(s->spots);
    s->spots = copy;
    s->spot_count = count;
    return 1;
}

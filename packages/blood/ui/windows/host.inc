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
    POINT at;
    if (!s->unified_toolbar || s->fullscreen || !(GetKeyState(VK_LBUTTON) & 0x8000) || !GetCursorPos(&at) ||
        !ScreenToClient(s->hwnd, &at) || at.y < 0 || at.y >= s->titlebar_h_pt * effective_scale(s))
        return 0;
    ReleaseCapture();
    return PostMessageW(s->hwnd, WM_NCLBUTTONDOWN, HTCAPTION, GetMessagePos());
}
uint64_t blood_ui_drain(uint64_t host, HostEvent *events, uint64_t cap) {
    BORROW_SHELL(s, host);
    return s && events && cap ? drain_inbox(s, events, cap) : 0;
}
uint64_t blood_ui_set_appearance(uint64_t host, uint64_t mode) {
    DWORD light = 1, size = sizeof(light);
    if (mode == 0)
        RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                     L"AppsUseLightTheme", RRF_RT_REG_DWORD, NULL, &light, &size);
    return mode <= 2 ? blood_ui_set_theme(host, mode ? mode == 1 : light != 0) : 0;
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

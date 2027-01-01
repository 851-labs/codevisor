#include <shellapi.h>

#define WM_TRAY (WM_APP + 2u)
enum { ASK_TRAY = 7, ASK_NOTICE = 8 };

static NOTIFYICONDATAW tray_data(WinShell *s) {
    NOTIFYICONDATAW data = {.cbSize = sizeof data, .hWnd = s->hwnd, .uID = 1};
    return data;
}

static bool tray_text(WCHAR *out, int cap, const uint8_t *text, uint64_t n) {
    if (!text || !n || n > INT_MAX || memchr(text, 0, n))
        return false;
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)n, out, cap - 1);
    out[size] = 0;
    return size > 0;
}

static bool tray_install(WinShell *s) {
    s->taskbar_created = RegisterWindowMessageW(L"TaskbarCreated");
    NOTIFYICONDATAW data = tray_data(s);
    data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
    data.uCallbackMessage = WM_TRAY;
    data.hIcon = s->icon_small;
    if (!data.hIcon)
        data.hIcon = (HICON)GetClassLongPtrW(s->hwnd, GCLP_HICONSM);
    if (!data.hIcon)
        data.hIcon = LoadIconW(NULL, IDI_APPLICATION);
    wcscpy_s(data.szTip, ARRAYSIZE(data.szTip), s->tray_title);
    if (!Shell_NotifyIconW(NIM_ADD, &data) && !Shell_NotifyIconW(NIM_MODIFY, &data))
        return false;
    data.uVersion = NOTIFYICON_VERSION_4;
    return Shell_NotifyIconW(NIM_SETVERSION, &data);
}

static bool tray_request(WinShell *s, unsigned kind, const uint8_t *text, uint64_t n) {
    if (!s->hwnd || s->headless)
        return false;
    if (kind == ASK_TRAY) {
        WCHAR title[64];
        if (!tray_text(title, ARRAYSIZE(title), text, n))
            return false;
        wcscpy_s(s->tray_title, ARRAYSIZE(s->tray_title), title);
        // The runner registers on its first turn and reveals the window after its second frame.
        return s->hidden || tray_install(s);
    }
    if (s->hidden || !*s->tray_title || GetForegroundWindow() == s->hwnd)
        return false;
    NOTIFYICONDATAW data = tray_data(s);
    data.uFlags = NIF_INFO | NIF_REALTIME;
    data.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
    wcscpy_s(data.szInfoTitle, ARRAYSIZE(data.szInfoTitle), s->tray_title);
    if (!tray_text(data.szInfo, ARRAYSIZE(data.szInfo), text, n))
        return false;
    return Shell_NotifyIconW(NIM_MODIFY, &data);
}

static void tray_event(WinShell *s, WPARAM wp, LPARAM lp) {
    if (!*s->tray_title || HIWORD(lp) != 1)
        return;
    switch (LOWORD(lp)) {
    case NIN_SELECT:
    case NIN_KEYSELECT:
    case NIN_BALLOONUSERCLICK:
        if (IsIconic(s->hwnd))
            ShowWindow(s->hwnd, SW_RESTORE);
        SetForegroundWindow(s->hwnd);
        break;
    case WM_CONTEXTMENU:
        if (s->bar) {
            SetForegroundWindow(s->hwnd);
            UINT picked = TrackPopupMenuEx(s->bar, TPM_RETURNCMD | TPM_RIGHTBUTTON, (short)LOWORD(wp),
                                           (short)HIWORD(wp), s->hwnd, NULL);
            choose_menu(s, picked, ANSWER_BAR, s->bar_token);
            PostMessageW(s->hwnd, WM_NULL, 0, 0);
        }
        break;
    }
}

#define WIN32_LEAN_AND_MEAN
#include <limits.h>
#include <windows.h>
#include "../mac/window.h"

extern void *ui_win_hwnd_for_host(uint64_t host);
extern uint64_t blood_ui_toggle_fullscreen(uint64_t host);

uint64_t cv_control_query(uint64_t host) { return host; }
void cv_control_cancel(uint64_t cookie) { (void)cookie; }

uint64_t cv_control_read(uint64_t host, uint64_t cookie, double *out, uint64_t count) {
    HWND w = ui_win_hwnd_for_host(host);
    RECT r;
    if (cookie != host || !w || count != FIELDS || !GetWindowRect(w, &r)) return UNAVAILABLE;
    out[LEFT] = r.left;
    out[TOP] = r.top;
    out[WIDTH] = r.right - r.left;
    out[HEIGHT] = r.bottom - r.top;
    out[ACTIVE] = GetForegroundWindow() == w;
    out[HIDDEN_WINDOW] = IsIconic(w);
    out[FULL] = (GetWindowLongPtrW(w, GWL_STYLE) & WS_OVERLAPPEDWINDOW) == 0;
    out[SHEET] = !IsWindowEnabled(w);
    return OK_WINDOW;
}

uint64_t cv_control_apply(uint64_t host, uint64_t action, double *f, uint64_t count) {
    HWND w = ui_win_hwnd_for_host(host);
    if (!w || count != 4 || !IsWindowEnabled(w)) return UNAVAILABLE;
    switch (action) {
        case FOCUS:
        case RESTORE:
            if (IsIconic(w)) ShowWindow(w, SW_RESTORE);
            if (action == FOCUS) SetForegroundWindow(w);
            break;
        case MINIMIZE: ShowWindow(w, SW_MINIMIZE); break;
        case ENTER_FULL:
        case EXIT_FULL: blood_ui_toggle_fullscreen(host); break;
        case FRAME: {
            MINMAXINFO limits = {0};
            SendMessageW(w, WM_GETMINMAXINFO, 0, (LPARAM)&limits);
            f[WIDTH] = fmax(f[WIDTH], limits.ptMinTrackSize.x);
            f[HEIGHT] = fmax(f[HEIGHT], limits.ptMinTrackSize.y);
            for (int i = 0; i < 4; i++) {
                if (fabs(f[i]) > INT_MAX / 2) return OUTSIDE;
                f[i] = round(f[i]);
            }
            RECT r = {(LONG)f[0], (LONG)f[1], (LONG)(f[0]+f[2]), (LONG)(f[1]+f[3])};
            MONITORINFO m = {.cbSize = sizeof m};
            HMONITOR display = MonitorFromRect(&r, MONITOR_DEFAULTTONULL);
            if (!display || !GetMonitorInfoW(display, &m) || r.left < m.rcWork.left || r.top < m.rcWork.top ||
                r.right > m.rcWork.right || r.bottom > m.rcWork.bottom) return OUTSIDE;
            if (!SetWindowPos(w, NULL, r.left, r.top, r.right-r.left, r.bottom-r.top, SWP_NOZORDER | SWP_NOACTIVATE))
                return UNAVAILABLE;
            break;
        }
        default: return UNAVAILABLE;
    }
    return OK_WINDOW;
}

// The app itself, beside its windows (host/app.blood): a shell without a surface, whose inbox works like that of a
// window. It has a window that nobody sees, for what Windows tells an app and no window of ours: clicks on its icon in
// the notification area, that it came to the front, that the session ends, and that a second copy of the app started.
enum { ANSWER_ITEM = 5 };
// Windows waits 5 s for an answer and then ends the process all the same.
enum { LONGEST_SESSION_END_MS = 4500 };
enum { SHOW_APP = 0x43564c31, LOOK_EVERY_MS = 50, LONGEST_ANSWER_MS = 2000 };
#define APP_WINDOW L"BloodUiApp"
// The icon in the notification area is there as long as it has a menu.
static struct { HWND hwnd; HMENU menu; uint32_t token; UINT taskbar_made; WCHAR label[128]; } app_item;

static void push_to_app(HostEvent event) {
    BORROW_SHELL(s, app_host);
    event.t_ns = mono_ns();
    if (s) (void)push_event_shell(s, event);
}
static bool show_app_item(void) {
    NOTIFYICONDATAW data = {.cbSize = sizeof data, .hWnd = app_item.hwnd, .uID = 1};
    const UINT dpi = GetDpiForWindow(app_item.hwnd);
    data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
    data.uCallbackMessage = WM_TRAY;
    data.hIcon = LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetricsForDpi(SM_CXSMICON, dpi),
                            GetSystemMetricsForDpi(SM_CYSMICON, dpi), 0);
    const HICON own = data.hIcon;
    if (!own) data.hIcon = LoadIconW(NULL, IDI_APPLICATION);
    wcscpy_s(data.szTip, ARRAYSIZE(data.szTip), app_item.label);
    const bool shows = Shell_NotifyIconW(NIM_MODIFY, &data) || Shell_NotifyIconW(NIM_ADD, &data);
    if (own) DestroyIcon(own);
    data.uVersion = NOTIFYICON_VERSION_4;
    return shows && Shell_NotifyIconW(NIM_SETVERSION, &data);
}
static void drop_app_item(void) {
    NOTIFYICONDATAW data = {.cbSize = sizeof data, .hWnd = app_item.hwnd, .uID = 1};
    if (!app_item.menu) return;
    Shell_NotifyIconW(NIM_DELETE, &data);
    DestroyMenu(app_item.menu);
    app_item.menu = NULL;
}
// The lock that this copy of the app holds. Its name is the title of the app's window, where the next copy finds it.
static struct { HANDLE lock; WCHAR name[24]; } app_copy;
static bool keep_link(const WCHAR *id, size_t n) {
    if (n >= ARRAYSIZE(app_link)) return false;
    for (size_t i = 0; i < n; i++)
        if (!(id[i] < 128 && (isalnum(id[i]) || id[i] == L'-' || id[i] == L'_'))) return false;
    for (size_t i = 0; i < n; i++) app_link[i] = (char)id[i];
    if (n) app_link[n] = 0;
    return true;
}
struct Raised { HWND hwnd; bool is_in_front; };
static BOOL CALLBACK raise_window(HWND hwnd, LPARAM found) {
    struct Raised *raised = (struct Raised *)found;
    WCHAR name[32];
    if (!IsWindowVisible(hwnd) || !GetClassNameW(hwnd, name, ARRAYSIZE(name)) || wcscmp(name, g_wndclass_name)) return TRUE;
    if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
    *raised = (struct Raised){hwnd, SetForegroundWindow(hwnd)};
    return FALSE;
}
// The app decides what to open when it has no window.
static void show_app(void) {
    struct Raised raised = {0};
    EnumThreadWindows(GetCurrentThreadId(), raise_window, (LPARAM)&raised);
    UiHostBorrow window __attribute__((cleanup(ui_host_borrow_end))) = {&g_shells, 0, NULL};
    if (raised.hwnd) window.ptr = borrow_shell_for_hwnd(raised.hwnd, &window.handle);
    if (window.ptr) (void)push_event_shell(window.ptr, (HostEvent){.kind = EV_TICK, .t_ns = mono_ns()});
    push_to_app((HostEvent){.kind = UI_EV_REOPEN, .mods = raised.is_in_front, .a = raised.is_in_front});
}
static void choose_app_item(int x, int y) {
    // Without a window in front the menu would stay when somebody clicks beside it.
    SetForegroundWindow(app_item.hwnd);
    const uint32_t token = app_item.token;
    const UINT picked = TrackPopupMenuEx(app_item.menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, app_item.hwnd, NULL);
    PostMessageW(app_item.hwnd, WM_NULL, 0, 0);
    if (picked) push_to_app((HostEvent){.kind = EV_MENU, .mods = ANSWER_ITEM, .a = (int32_t)picked, .b = (int32_t)token});
}
static LRESULT CALLBACK app_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_TRAY && app_item.menu) {
        const UINT what = LOWORD(lp);
        if (what == WM_CONTEXTMENU) choose_app_item((short)LOWORD(wp), (short)HIWORD(wp));
        if (what == NIN_SELECT || what == NIN_KEYSELECT) show_app();
        return 0;
    }
    if (msg == WM_COPYDATA) {
        const COPYDATASTRUCT *asked = (const COPYDATASTRUCT *)lp;
        if (!asked || asked->dwData != SHOW_APP || (asked->cbData && !asked->lpData)) return FALSE;
        if (!keep_link(asked->lpData, asked->cbData / sizeof(WCHAR))) return FALSE;
        show_app();
        return TRUE;
    }
    if (msg == WM_ACTIVATEAPP) push_to_app((HostEvent){.kind = UI_EV_ACTIVE, .a = wp != 0});
    if (msg == WM_ENDSESSION && wp) push_to_app((HostEvent){.kind = EV_QUIT, .mods = UI_QUIT_APP});
    // Explorer forgets every icon when it starts again.
    if (msg == app_item.taskbar_made && app_item.menu) show_app_item();
    return DefWindowProcW(hwnd, msg, wp, lp);
}
// Windows ends the process once every window has answered WM_ENDSESSION. Ours only note there that the app is to quit, and
// it saves in its next turns. This one answers late, so that the app has ended by itself before.
static LRESULT CALLBACK session_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_ENDSESSION && wp) Sleep(LONGEST_SESSION_END_MS);
    return DefWindowProcW(hwnd, msg, wp, lp);
}
static HWND unseen_window(const WCHAR *name, const WCHAR *title, WNDPROC proc) {
    const WNDCLASSW kind = {.lpfnWndProc = proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = name};
    RegisterClassW(&kind);
    return CreateWindowExW(0, name, title, 0, 0, 0, 0, 0, NULL, NULL, kind.hInstance, NULL);
}
static DWORD WINAPI hold_session_end(void *unused) {
    (void)unused;
    MSG msg;
    if (unseen_window(L"BloodUiSessionEnd", L"", session_proc))
        while (GetMessageW(&msg, NULL, 0, 0) > 0) DispatchMessageW(&msg);
    return 0;
}
static void open_app_window(void) {
    app_item.taskbar_made = RegisterWindowMessageW(L"TaskbarCreated");
    app_item.hwnd = unseen_window(APP_WINDOW, app_copy.name, app_proc);
    const HANDLE holder = CreateThread(NULL, 0, hold_session_end, NULL, 0, NULL);
    if (holder) CloseHandle(holder);
}
static void close_app_window(void) {
    drop_app_item();
    if (app_item.hwnd) DestroyWindow(app_item.hwnd);
    app_item.hwnd = NULL;
}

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
    if (!headless) {
        app_host = handle;
        open_app_window();
    }
    return handle;
}
// Windows has no Dock. A window has its button in the taskbar by itself.
uint64_t blood_ui_app_show_in_dock(uint64_t app, uint64_t on) { return 0; }
uint64_t blood_ui_app_set_item(uint64_t app, uint64_t token, const uint8_t *bytes, uint64_t n) {
    bool headless;
    {
        BORROW_SHELL(s, app);
        if (!s) return 0;
        headless = s->headless;
    }
    if (headless) return 1;
    drop_app_item();
    if (!n) return 1;
    Wire wire = {bytes, bytes + n};
    free(take_text(&wire, 4)); // The icon is that of the program, in its colors, as for every app there.
    WCHAR *label = take_text(&wire, 4);
    HMENU menu = label && wire.p ? decode_menu(wire.p, (uint64_t)(wire.end - wire.p)) : NULL;
    if (menu) wcsncpy_s(app_item.label, ARRAYSIZE(app_item.label), label, _TRUNCATE);
    free(label);
    app_item.menu = menu;
    app_item.token = (uint32_t)token;
    if (menu && show_app_item()) return 1;
    drop_app_item();
    return 0;
}

// ---- One copy at a time. The lock keeps the second one out, however the first one ends.

static bool call_other(const WCHAR *link, DWORD length) {
    const HWND other = FindWindowExW(NULL, NULL, APP_WINDOW, app_copy.name);
    if (!other) return false;
    DWORD process;
    DWORD_PTR shows = 0;
    COPYDATASTRUCT ask = {SHOW_APP, length * (DWORD)sizeof *link, (void *)link};
    GetWindowThreadProcessId(other, &process);
    // Only the copy that the person just started may let another one come to the front.
    AllowSetForegroundWindow(process);
    return SendMessageTimeoutW(other, WM_COPYDATA, 0, (LPARAM)&ask, SMTO_ABORTIFHUNG, LONGEST_ANSWER_MS, &shows) && shows;
}
// Nothing opens a link with the app here yet.
uint64_t blood_ui_app_take_link(uint8_t *out, uint64_t capacity) {
    (void)out;
    (void)capacity;
    return 0;
}
uint64_t blood_ui_app_claim(const uint8_t *path, uint64_t len, const uint8_t *opened, uint64_t opened_len, uint64_t wait_ms) {
    (void)opened;
    (void)opened_len;
    WCHAR file[2048], link[ARRAYSIZE(app_link)];
    const int n = path && len && len < ARRAYSIZE(file) && !memchr(path, 0, len)
        ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path, (int)len, file, ARRAYSIZE(file) - 1) : 0;
    if (!n) return 0;
    file[n] = 0;
    uint64_t hash = 14695981039346656037uLL;
    for (uint64_t i = 0; i < len; i++) hash = (hash ^ path[i]) * 1099511628211uLL;
    swprintf_s(app_copy.name, ARRAYSIZE(app_copy.name), L"At%016llx", hash);
    // The starter in apps/client/installed/windows leaves it there. What this app starts has nothing to do with the link.
    DWORD length = GetEnvironmentVariableW(L"CODEVISOR_OPEN", link, ARRAYSIZE(link));
    if (length >= ARRAYSIZE(link)) length = 0;
    SetEnvironmentVariableW(L"CODEVISOR_OPEN", NULL);
    const uint64_t until = GetTickCount64() + wait_ms;
    HANDLE held;
    while ((held = CreateFileW(file, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL)) == INVALID_HANDLE_VALUE) {
        if (GetLastError() != ERROR_SHARING_VIOLATION) return 0;
        // A copy that is about to end has no window any more, and then this one goes on in its place.
        if (call_other(link, length) || GetTickCount64() >= until) return UI_CLAIM_TAKEN;
        Sleep(LOOK_EVERY_MS);
    }
    if (app_copy.lock) CloseHandle(app_copy.lock);
    app_copy.lock = held;
    keep_link(link, length);
    return UI_CLAIM_ALONE;
}

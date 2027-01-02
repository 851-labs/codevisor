// Windows of others in the places of `View.surface`: a web page of Chromium, which belongs to another program
// (packages/blood/webview/windows). Included by shell_win.c.
//
// Each lies in a box of its own, a child of the window, over what the renderer draws. The box is cut to the part of the
// surface on screen and has its corners. A box over which the window draws something is hidden: what the app drew in its
// place shows then.
enum { SURFACE_GEOMETRY_LEN = 37, PAGE_KEY_MS = 300 };
typedef struct SurfaceBox {
    struct SurfaceBox *next;
    uint64_t host;
    uint32_t slot;
    HWND hwnd, content;
    bool shows;
    SIZE size;
    int radius;
} SurfaceBox;
static SurfaceBox *surface_boxes;

static SurfaceBox *surface_box_of(uint64_t host, uint64_t slot) {
    SurfaceBox *box = surface_boxes;
    while (box && (box->host != host || box->slot != slot)) box = box->next;
    return box;
}
static bool is_surface_focused(const SurfaceBox *box) {
    const HWND focus = GetFocus();
    return focus && (focus == box->hwnd || IsChild(box->hwnd, focus));
}
static SurfaceBox *focused_surface(WinShell *s) {
    SurfaceBox *box = surface_boxes;
    while (box && (GetParent(box->hwnd) != s->hwnd || !is_surface_focused(box))) box = box->next;
    return box;
}
// The window draws its own fields and buttons, so Windows can't know that one of them has the keyboard now.
static void take_keyboard_back(WinShell *s) {
    if (focused_surface(s)) SetFocus(s->hwnd);
}
// Windows gives the keyboard to the window itself when it becomes the active one again.
static void return_keyboard_to_page(WinShell *s) {
    const HWND to = s->page_focus;
    s->page_focus = NULL;
    if (to && IsWindowVisible(to) && IsChild(s->hwnd, to)) SetFocus(to);
}
static UINT page_key_message(void) {
    static UINT message;
    return message ? message : (message = RegisterWindowMessageW(L"BloodUiSurfaceKey"));
}
// A page hands over the shortcuts that it has no use for, as its protocol.h says. One of them can lead to a field of the
// app, such as Ctrl+L, and then that one gets the keyboard. After any other, as for the zoom, the page keeps it.
static LRESULT take_page_key(WinShell *s, WPARAM wp, LPARAM lp) {
    const UINT message = (UINT)(wp >> 16 & 0xFFFF), held = (UINT)(wp >> 32);
    const uint32_t mods = (held & 1 ? UI_MOD_SHIFT : 0) | (held & 2 ? UI_MOD_CMD : 0) | (held & 4 ? UI_MOD_OPT : 0);
    if (message < WM_KEYFIRST || message > WM_KEYLAST) return 0;
    if (focused_surface(s)) s->page_key_until = GetTickCount64() + PAGE_KEY_MS;
    page_key_mods = &mods;
    SendMessageW(s->hwnd, message, wp & 0xFFFF, lp);
    page_key_mods = NULL;
    if (win_shell_alive(s)) maybe_push_mods(s, win_current_mods(), mono_ns());
    return 0;
}
// Somebody clicked into a page. The app has to know, as after a click beside a field: that field lets go, and the pane of
// the page is the chosen one.
static void click_through_page(WinShell *s, HWND to) {
    const SurfaceBox *box = surface_boxes;
    while (box && (GetParent(box->hwnd) != s->hwnd || !to || !IsChild(box->hwnd, to))) box = box->next;
    POINT at;
    RECT place;
    if (!box || !GetCursorPos(&at) || !GetWindowRect(box->hwnd, &place) || !PtInRect(&place, at) || !ScreenToClient(s->hwnd, &at)) return;
    const float k = effective_scale(s);
    for (int i = 0; i < 2; i++)
        (void)push_event_shell(s, (HostEvent){.kind = i ? EV_UP : EV_DOWN, .mods = UI_BUTTON_LEFT << UI_BUTTON_SHIFT, .a = clamp_fp16(at.x / k),
                                              .b = clamp_fp16(at.y / k), .t_ns = mono_ns()});
}

static void round_surface_box(SurfaceBox *box, int radius) {
    RECT r;
    GetClientRect(box->hwnd, &r);
    if (box->radius == radius && box->size.cx == r.right && box->size.cy == r.bottom) return;
    box->radius = radius;
    box->size = (SIZE){r.right, r.bottom};
    SetWindowRgn(box->hwnd, radius > 0 ? CreateRoundRectRgn(0, 0, r.right + 1, r.bottom + 1, 2 * radius, 2 * radius) : NULL, FALSE);
}
// The last place that the app said, in points: see blood_ui_place_surfaces. NULL without one.
static const float *surface_place(const WinShell *s, uint32_t slot) {
    for (uint64_t i = 0; i < s->surface_count; i++)
        if (s->surface_slots[i] == slot) return s->surface_places + i * SURFACE_GEOMETRY_LEN;
    return NULL;
}
static void place_surface_box(WinShell *s, SurfaceBox *box) {
    const float *g = surface_place(s, box->slot), k = effective_scale(s);
    const bool shows = g && box->content && g[12] > 0.5f;
    if (!shows) {
        if (!box->shows) return;
        // A hidden window keeps the keyboard, and keys would go nowhere.
        if (is_surface_focused(box)) SetFocus(s->hwnd);
        ShowWindow(box->hwnd, SW_HIDE);
        box->shows = false;
        // Only the window around it was hidden, which nobody tells it otherwise. Its picture has to be a fresh one.
        PostMessageW(box->content, WM_SHOWWINDOW, FALSE, SW_PARENTCLOSING);
        return;
    }
    const int x = (int)lroundf(g[0] * k), y = (int)lroundf(g[1] * k);
    const int width = (int)lroundf((g[0] + g[2]) * k) - x, height = (int)lroundf((g[1] + g[3]) * k) - y;
    const int left = (int)lroundf(g[4] * k), top = (int)lroundf(g[5] * k);
    const int right = (int)lroundf((g[4] + g[6]) * k), bottom = (int)lroundf((g[5] + g[7]) * k);
    SetWindowPos(box->hwnd, HWND_TOP, left, top, right - left, bottom - top, SWP_NOACTIVATE);
    SetWindowPos(box->content, NULL, x - left, y - top, width, height, SWP_NOACTIVATE | SWP_NOZORDER);
    // A region has the same corners everywhere. They show only as long as the whole surface is on screen.
    const bool is_whole = x == left && y == top && x + width == right && y + height == bottom;
    const float radius = fmaxf(fmaxf(g[8], g[9]), fmaxf(g[10], g[11]));
    round_surface_box(box, is_whole ? (int)lroundf(radius * k) : 0);
    if (!box->shows) ShowWindow(box->hwnd, SW_SHOWNA);
    box->shows = true;
}

// Also after the scale changed, as the places are in points.
static void place_surface_boxes(WinShell *s) {
    for (SurfaceBox *box = surface_boxes; box; box = box->next)
        if (GetParent(box->hwnd) == s->hwnd) place_surface_box(s, box);
}
static void forget_surface_places(WinShell *s) {
    free(s->surface_slots);
    free(s->surface_places);
    s->surface_slots = NULL;
    s->surface_places = NULL;
    s->surface_count = 0;
}
// The app says it only when a place changes. The window keeps them for a page that comes later, such as from another
// window.
uint64_t blood_ui_place_surfaces(uint64_t host, const uint32_t *slots, uint64_t slot_count, const float *geometry, uint64_t geometry_len) {
    if (geometry_len < slot_count * SURFACE_GEOMETRY_LEN) return 0;
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd || s->owner_tid != GetCurrentThreadId()) return 0;
    forget_surface_places(s);
    if (slot_count) {
        s->surface_slots = malloc(slot_count * sizeof *slots);
        s->surface_places = malloc(slot_count * SURFACE_GEOMETRY_LEN * sizeof *geometry);
        if (!s->surface_slots || !s->surface_places) return 0;
        memcpy(s->surface_slots, slots, slot_count * sizeof *slots);
        memcpy(s->surface_places, geometry, slot_count * SURFACE_GEOMETRY_LEN * sizeof *geometry);
        s->surface_count = slot_count;
    }
    place_surface_boxes(s);
    return 1;
}

static LRESULT CALLBACK surface_box_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    return msg == WM_ERASEBKGND ? 1 : DefWindowProcW(hwnd, msg, wp, lp);
}
// `window` comes back to whoever gave it when the box goes, and is hidden then.
static void drop_surface_box(SurfaceBox *box) {
    for (SurfaceBox **at = &surface_boxes; *at; at = &(*at)->next) {
        if (*at != box) continue;
        *at = box->next;
        break;
    }
    if (is_surface_focused(box)) SetFocus(GetParent(box->hwnd));
    if (box->content && GetParent(box->content) == box->hwnd) SetParent(box->content, NULL);
    DestroyWindow(box->hwnd);
    free(box);
}
// Puts `window` in the place of surface `slot`, or takes away the one there for 0. 1 if it could.
uint64_t blood_win_surface_view(uint64_t host, uint64_t slot, uint64_t window) {
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd || s->owner_tid != GetCurrentThreadId() || !slot || slot > UINT32_MAX) return 0;
    SurfaceBox *box = surface_box_of(host, slot);
    const HWND content = (HWND)(uintptr_t)window;
    if (!content) {
        if (box) drop_surface_box(box);
        return 1;
    }
    if (!box) {
        static const WCHAR name[] = L"BloodUiSurface";
        const WNDCLASSW kind = {.lpfnWndProc = surface_box_proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = name};
        RegisterClassW(&kind);
        if (!(box = calloc(1, sizeof *box))) return 0;
        box->host = host;
        box->slot = (uint32_t)slot;
        box->radius = -1;
        box->hwnd = CreateWindowExW(0, name, L"", WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 1, 1, s->hwnd, NULL, kind.hInstance, NULL);
        if (!box->hwnd) { free(box); return 0; }
        box->next = surface_boxes;
        surface_boxes = box;
    }
    box->content = content;
    SetParent(content, box->hwnd);
    // It shows where the last frame had its surface.
    place_surface_box(s, box);
    return 1;
}
static void drop_surface_boxes(uint64_t host) {
    for (SurfaceBox *box = surface_boxes, *next; box; box = next) {
        next = box->next;
        if (box->host == host) drop_surface_box(box);
    }
}

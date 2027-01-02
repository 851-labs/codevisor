enum { ANSWER_POPUP = 1, ANSWER_BAR = 2, ANSWER_DIALOG = 3 };
enum { ASK_BAR = 1, ASK_ALERT = 2, ASK_FILES = 3, ASK_BEEP = 16 };

static bool answer(WinShell *s, unsigned kind, uint32_t id, uint32_t token) {
    return push_event_shell(
        s, (HostEvent){.kind = EV_MENU, .mods = kind, .a = (int32_t)id, .b = (int32_t)token, .t_ns = mono_ns()});
}

static const WCHAR *const standard_titles[] = {NULL,
                                               L"Undo\tCtrl+Z",
                                               L"Redo\tCtrl+Shift+Z",
                                               L"Cut\tCtrl+X",
                                               L"Copy\tCtrl+C",
                                               L"Paste\tCtrl+V",
                                               L"Select All\tCtrl+A",
                                               NULL,
                                               NULL,
                                               NULL,
                                               L"Exit",
                                               L"Close\tAlt+F4",
                                               L"Minimize",
                                               L"Maximize or Restore",
                                               L"Full Screen\tF11",
                                               NULL,
                                               NULL,
                                               NULL};

static bool add_row(HMENU menu, UINT flags, UINT_PTR id, const WCHAR *text, bool mnemonic, uint32_t key,
                    unsigned mods) {
    if (!text)
        return false;
    WCHAR *title = calloc(wcslen(text) * 2 + 64, sizeof(WCHAR));
    if (!title)
        return false;
    WCHAR *p = title;
    if (mnemonic)
        *p++ = L'&';
    while (*text) {
        if (*text == L'&')
            *p++ = L'&';
        *p++ = *text++;
    }
    if (key) {
        WCHAR name[16] = {0};
        if (key >= 32 && key < 127)
            name[0] = key >= 'a' && key <= 'z' ? key - 32 : key;
        else if (key >= 57364 && key < 57376)
            swprintf(name, 16, L"F%u", key - 57363);
        else if (key >= 57348 && key < 57358) {
            static const WCHAR *const moved[] = {L"Ins",  L"Del",  L"Left", L"Right", L"Up",
                                                 L"Down", L"PgUp", L"PgDn", L"Home",  L"End"};
            wcscpy_s(name, ARRAYSIZE(name), moved[key - 57348]);
        }
        if (name[0])
            swprintf(p, 62, L"\t%ls%ls%ls%ls%ls", mods & 4 ? L"Win+" : L"", mods & 8 ? L"Ctrl+" : L"",
                     mods & 2 ? L"Alt+" : L"", mods & 1 ? L"Shift+" : L"", name);
    }
    BOOL ok = AppendMenuW(menu, flags, id, title);
    free(title);
    return ok;
}

// Use the high bit for host commands. Blood numbers menu rows starting at one.
#define STANDARD 0x80000000u
static HMENU read_menu(Wire *w, unsigned depth) {
    if (depth >= 40)
        return NULL;
    HMENU m = CreatePopupMenu();
    if (!m)
        return NULL;
    while (w->p && w->p < w->end) {
        unsigned tag = take_number(w, 1);
        if (tag == 4 && depth)
            return m;
        if (tag == 2) {
            if (!AppendMenuW(m, MF_SEPARATOR, 0, NULL))
                goto failed;
            continue;
        }
        if (tag == 6) {
            unsigned cmd = take_number(w, 1);
            if (!cmd || cmd >= ARRAYSIZE(standard_titles))
                goto failed;
            if (standard_titles[cmd] && !AppendMenuW(m, MF_STRING, STANDARD | cmd, standard_titles[cmd]))
                goto failed;
            continue;
        }
        if (tag != 1 && tag != 3 && tag != 5 && tag != 7 && tag != 8)
            goto failed;
        unsigned flags = 0, id = 0, key = 0, mods = 0;
        if (tag == 1 || tag == 8) {
            flags = take_number(w, 1);
            id = take_number(w, 4);
            if (id & STANDARD)
                goto failed;
        }
        WCHAR *text = take_text(w, 2);
        if (tag == 1 && (flags & 4)) {
            key = take_number(w, 4);
            mods = take_number(w, 2);
        }
        if (tag == 3 || tag == 8 || (flags & 8))
            free(take_text(w, 2));
        if (flags & 64)
            take_number(w, 3);
        if (flags & 128)
            take_number(w, 3);
        bool ok = false;
        if (w->p && (tag == 1 || tag == 5)) {
            UINT state = (flags & 1 ? MF_ENABLED : MF_GRAYED) | (flags & 2 ? MF_CHECKED : 0);
            ok = add_row(m, state, id, text, false, key, mods);
        } else if (w->p) {
            HMENU sub = read_menu(w, depth + 1);
            if (sub) {
                ok = add_row(m, MF_POPUP, (UINT_PTR)sub, text, !depth, 0, 0);
                if (!ok)
                    DestroyMenu(sub);
            }
        }
        free(text);
        if (!ok)
            goto failed;
    }
    if (!depth && w->p == w->end)
        return m;
failed:
    DestroyMenu(m);
    return NULL;
}

static HMENU decode_menu(const uint8_t *bytes, uint64_t n) {
    if (!bytes || !n || n > INT_MAX || bytes[0] != 2)
        return NULL;
    Wire w = {bytes + 1, bytes + n};
    return read_menu(&w, 0);
}

static void choose_menu(WinShell *s, UINT cmd, uint32_t kind, uint32_t token) {
    if (!(cmd & STANDARD)) {
        if (cmd || kind == ANSWER_POPUP)
            answer(s, kind, cmd, token);
        return;
    }
    unsigned action = cmd & ~STANDARD;
    if (action >= 1 && action <= 6) {
        push_event_shell(s, (HostEvent){.kind = EV_KEY,
                                        .a = " zzxcva"[action],
                                        .mods = UI_MOD_CMD | (action == 2 ? UI_MOD_SHIFT : 0),
                                        .t_ns = mono_ns()});
    } else if (action == 10) {
        push_event_shell(s, (HostEvent){.kind = EV_QUIT, .mods = UI_QUIT_APP, .t_ns = mono_ns()});
    } else if (action == 14) {
        blood_ui_toggle_fullscreen(s->self_handle);
    } else {
        UINT sc = action == 11 ? SC_CLOSE : action == 12 ? SC_MINIMIZE : IsZoomed(s->hwnd) ? SC_RESTORE : SC_MAXIMIZE;
        PostMessageW(s->hwnd, WM_SYSCOMMAND, sc, 0);
    }
}

static HMENU bar_menu(WinShell *s, WCHAR key) {
    if (!key)
        return s->bar;
    for (int i = 0; i < GetMenuItemCount(s->bar); i++) {
        WCHAR title[4];
        if (GetMenuStringW(s->bar, i, title, 4, MF_BYPOSITION) >= 2 && title[0] == '&' &&
            CompareStringOrdinal(title + 1, 1, &key, 1, TRUE) == CSTR_EQUAL)
            return GetSubMenu(s->bar, i);
    }
    return NULL;
}

static void show_bar(WinShell *s, HMENU menu) {
    POINT pt = {0, MulDiv(32, GetDpiForWindow(s->hwnd), 96)};
    ClientToScreen(s->hwnd, &pt);
    uint32_t token = s->bar_token;
    UINT picked = TrackPopupMenuEx(menu, TPM_RETURNCMD, pt.x, pt.y, s->hwnd, NULL);
    choose_menu(s, picked, ANSWER_BAR, token);
}

uint64_t blood_ui_popup_menu(uint64_t host, uint64_t token, uint64_t style, float x, float y, float width, float height,
                             const uint8_t *bytes, uint64_t n) {
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd || !IsWindowVisible(s->hwnd))
        return 0;
    HMENU popup = decode_menu(bytes, n);
    if (!popup)
        return 0;
    // A menu that a button pulls down comes with its own corner, and with what is over it. Any other comes with its button.
    const float scale = effective_scale(s), top = (style & 255) == 1 ? y : y + height;
    POINT at = {lroundf(x * scale), lroundf(top * scale)};
    ClientToScreen(s->hwnd, &at);
    // Without room below the button it opens over it.
    TPMPARAMS button = {sizeof button, {at.x, at.y - lroundf(height * scale), at.x + 1, at.y}};
    UINT cmd = TrackPopupMenuEx(popup, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON | TPM_VERTICAL, at.x, at.y, s->hwnd,
                                height > 0 ? &button : NULL);
    DestroyMenu(popup);
    choose_menu(s, cmd, ANSWER_POPUP, token);
    return 1;
}

#include "alert.inc"
// The workspace of the link that the app was opened with, until the main window asks for it.
static char app_link[129];
#include "files.inc"
#include "tray.inc"
#include "toast.inc"

uint64_t blood_ui_ask(uint64_t host, uint64_t kind, uint64_t token, const uint8_t *bytes, uint64_t n) {
    BORROW_SHELL(s, host);
    if (!s)
        return 0;
    if (kind >= TOAST_SHOW && kind <= TOAST_SENT && !s->headless)
        return toast_request(s->hwnd, host, kind, token, bytes, n);
    if (kind == ASK_TRAY || kind == ASK_NOTICE)
        return tray_request(s, kind, bytes, n);
    if (kind == ASK_BEEP)
        return !s->headless && MessageBeep(MB_OK);
    if (kind == ASK_ALERT)
        return ask_alert(s, token, bytes, n);
    if (kind == ASK_FILES)
        return ask_files(s, token, bytes, n);
    if (kind == ASK_BAR) {
        HMENU next = decode_menu(bytes, n);
        if (!next)
            return 0;
        if (s->bar)
            DestroyMenu(s->bar);
        s->bar = next;
        s->bar_token = token;
        return 1;
    }
    return 0;
}

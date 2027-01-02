#define COBJMACROS
#include <windows.h>
#include <objbase.h>
#include <commctrl.h>
#include <shlobj.h>
#include <dwmapi.h>
#include <stdio.h>
#include <assert.h>
#include "ui_win.h"
extern uint64_t blood_ui_private_board(const uint8_t *, uint64_t, const uint8_t *, uint64_t, uint64_t);
extern void blood_windows_wake(void);
extern uint64_t blood_ui_content_size(uint64_t host);
extern uint64_t blood_win_surface_view(uint64_t host, uint64_t slot, uint64_t window);

#include "files_win.h"
#include "caret_win.h"

#include "touch_win.h"
// What ui.KeyLayout hears of a German keyboard, in this thread alone.
static void test_key_layout(uint64_t host) {
    HKL before = GetKeyboardLayout(0), german = LoadKeyboardLayoutW(L"00000407", KLF_NOTELLSHELL);
    if (!german || !ActivateKeyboardLayout(german, 0))
        return;
    uint32_t keys[51] = {0};
    assert(blood_ui_key_layout(host, keys, 50) == 0);
    if (blood_ui_key_layout(host, keys, 51)) {
        assert(keys[0] == '1' && keys[15] == 0xF6 && keys[16] == 0xE4 && keys[13] == '+' && keys[21] == 'q');
        assert(keys[50] == 0); // + is a key of its own there.
    }
    ActivateKeyboardLayout(before, 0);
}
static void test_layout_text(uint64_t host, HWND hwnd) {
    // Only the test thread's keyboard state changes. Windows delivers the
    // translated character separately from the physical key on both layouts.
    BYTE saved[256], keys[256] = {0};
    assert(GetKeyboardState(saved));
    assert(SetKeyboardState(keys));
    SendMessageW(hwnd, WM_DEADCHAR, 0xb4, 1);
    SendMessageW(hwnd, WM_KEYDOWN, 'E', 0x00120001);
    SendMessageW(hwnd, WM_CHAR, 0xe9, 0x00120001);
    SendMessageW(hwnd, WM_KEYUP, 'E', 0xc0120001);
    keys[VK_CONTROL] = keys[VK_LCONTROL] = keys[VK_MENU] = keys[VK_RMENU] = 0x80;
    assert(SetKeyboardState(keys));
    SendMessageW(hwnd, WM_KEYDOWN, 'Q', 0x00100001);
    SendMessageW(hwnd, WM_CHAR, '@', 0x00100001);
    SendMessageW(hwnd, WM_KEYUP, 'Q', 0xc0100001);
    assert(SetKeyboardState(saved));
    HostEvent events[32];
    int count = blood_ui_drain(host, events, ARRAYSIZE(events));
    int typed = 0, released = 0;
    for (int i = 0; i < count; ++i) {
        HostEvent ev = events[i];
        assert(ev.kind != UI_INBOX_EV_KEY);
        if (ev.kind == UI_INBOX_EV_TEXT) {
            assert(ev.a == (typed ? 'q' : 'e') && ev.b == (typed ? '@' : 0xe9));
            assert(!(ev.mods & (UI_MOD_CMD | UI_MOD_OPT)));
            ++typed;
        } else if (ev.kind == UI_EV_KEY_UP) {
            assert(ev.a == (released ? 'q' : 'e'));
            assert(!(ev.mods & (UI_MOD_CMD | UI_MOD_OPT)));
            ++released;
        }
    }
    assert(typed == 2 && released == 2);
}

static void test_touch(void) {
    WinTouch t = {0};
    Contact at = {1, 16, 32}, moved = {1, 16, 192};
    move_touch(&t, WM_POINTERDOWN, at, 0, 1);
    TouchEvents tap = move_touch(&t, WM_POINTERUP, at, 0, 2);
    assert(tap.count == 2 && tap.events[0].kind == UI_INBOX_EV_DOWN && tap.events[1].kind == UI_INBOX_EV_UP);
    move_touch(&t, WM_POINTERDOWN, at, 0, 1);
    TouchEvents pan = move_touch(&t, WM_POINTERUPDATE, moved, 0, 2);
    assert(pan.count == 1 && pan.events[0].kind == UI_INBOX_EV_SCROLL && pan.events[0].b == 160);
    move_touch(&t, WM_POINTERDOWN, (Contact){2, 16, 352}, 0, 3);
    TouchEvents zoom = move_touch(&t, WM_POINTERUPDATE, (Contact){2, 16, 432}, 0, 4);
    assert(zoom.count == 2 && zoom.events[1].kind == UI_EV_PINCH && zoom.events[1].a == 32768);
    move_touch(&t, WM_POINTERUP, moved, 0, 5);
    assert(!move_touch(&t, WM_POINTERUP, (Contact){2}, 0, 6).count && t.kind == NO_TOUCH);
    move_touch(&t, WM_POINTERDOWN, at, 0, 1);
    assert(move_touch(&t, WM_TIMER, at, 0, 2).events[0].kind == UI_INBOX_EV_DOWN);
    assert(move_touch(&t, WM_POINTERUPDATE, moved, 0, 3).events[0].kind == UI_INBOX_EV_MOVE);
    assert(move_touch(&t, WM_POINTERCAPTURECHANGED, moved, 0, 4).events[0].kind == UI_INBOX_EV_UP);
    assert(t.kind == NO_TOUCH);
    assert(!ui_win_mapvk_char_to_scalar(0x80000000u | '~'));
    assert(ui_win_should_accept_char(UI_MOD_CMD | UI_MOD_OPT, true));
    assert(!ui_win_should_accept_char(UI_MOD_CMD | UI_MOD_OPT, false));
    uint16_t high = 0;
    assert(!ui_win_decode_wm_char(&high, 0xd83d));
    assert(ui_win_decode_wm_char(&high, 0xde00) == 0x1f600 && !high);
}
static void test_caret(void) {
    QuadInst q[3] = {0};
    assert(last_caret(q, 3) == UINT32_MAX);
    q[0].flags = q[1].flags = 128;
    q[1].fill = ui_f16x4(1, 1, 1, 1);
    q[1].shadow = ui_f16x4(0, 0, 4, 0);
    assert(last_caret(q, 3) == 1);
    WinCaret c = next_caret((WinCaret){0}, q, 1);
    assert(c.phase == CARET_LIT);
    c.phase = CARET_DARK;
    paint_caret(c, q);
    blood_f16x4 blank = {0};
    assert(!memcmp(&q[1].fill, &blank, sizeof blank));
    paint_caret((WinCaret){.phase = CARET_LIT, .index = 1, .ink = c.ink}, q);
    assert(!memcmp(&q[1].fill, &c.ink, sizeof c.ink));
    q[1].shadow = ui_f16x4(0, 0, 5, 0);
    assert(next_caret(c, q, 1).phase == CARET_LIT);
}

static void test_panels(void) {
    uint8_t wire[] = {2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 'p', 'n', 'g'};
    for (unsigned i = 0; i < sizeof wire; i++) {
        if (i == 17)
            continue; // A complete request with no filter.
        Wire short_request = {wire, wire + i};
        assert(!file_panel(&short_request));
    }
    const unsigned modes[] = {2, 4, 10, 12, 1};
    for (size_t i = 0; i < ARRAYSIZE(modes); i++) {
        wire[0] = modes[i];
        Wire request = {wire, wire + ((wire[0] & 4) ? 17 : sizeof wire)};
        IFileDialog *panel = file_panel(&request);
        assert(panel);
        FILEOPENDIALOGOPTIONS flags;
        assert(SUCCEEDED(IFileDialog_GetOptions(panel, &flags)));
        assert(!!(flags & FOS_ALLOWMULTISELECT) == !!(wire[0] & 8));
        assert(!!(flags & FOS_PICKFOLDERS) == !!(wire[0] & 4));
        assert(flags & FOS_FORCEFILESYSTEM);
        IFileDialog_Release(panel);
    }
    FilePaths paths = {0};
    assert(add_path(&paths, L"\u00e9"));
    assert(add_path(&paths, L"\U0001f600"));
    const uint8_t expected[] = {2, 0, 0, 0, 0xc3, 0xa9, 4, 0, 0, 0, 0xf0, 0x9f, 0x98, 0x80};
    assert(paths.size == sizeof expected && !memcmp(paths.data, expected, sizeof expected));
    free(paths.data);
}

extern IDropTarget *ui_win_drop_target(uint64_t);
static void test_drop(uint64_t host) {
    IDropTarget *target = ui_win_drop_target(host);
    IDataObject *data = NULL;
    assert(target && SUCCEEDED(SHCreateDataObject(NULL, 0, NULL, NULL, &IID_IDataObject, (void **)&data)));
    const WCHAR value[] = L"hello";
    FORMATETC fmt = {CF_UNICODETEXT, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium = {.tymed = TYMED_HGLOBAL, .hGlobal = GlobalAlloc(GMEM_MOVEABLE, sizeof value)};
    memcpy(GlobalLock(medium.hGlobal), value, sizeof value);
    GlobalUnlock(medium.hGlobal);
    assert(SUCCEEDED(IDataObject_SetData(data, &fmt, &medium, TRUE)));
    POINTL at = {32, 64};
    DWORD effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
    assert(SUCCEEDED(IDropTarget_DragEnter(target, data, 0, at, &effect)) && effect == DROPEFFECT_COPY);
    assert(blood_ui_answer_drop(host, 0));
    assert(SUCCEEDED(IDropTarget_DragOver(target, 0, at, &effect)) && !effect);
    assert(blood_ui_answer_drop(host, 1));
    effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
    assert(SUCCEEDED(IDropTarget_Drop(target, data, 0, at, &effect)) && effect == DROPEFFECT_COPY);
    uint8_t bytes[64];
    assert(blood_ui_parcels(host, 2, bytes, sizeof bytes) == 28 && bytes[4] == 0);
    assert(blood_ui_parcels(host, 3, bytes, sizeof bytes) == 33 && bytes[4] == 1 && !memcmp(bytes + 24, "hello", 5));
    IDataObject_Release(data);
    IDropTarget_Release(target);
}

extern IDataObject *ui_win_file_data(const uint8_t *, uint64_t);
static void test_file_drop(uint64_t host) {
    WCHAR path[MAX_PATH];
    DWORD n = GetCurrentDirectoryW(ARRAYSIZE(path), path);
    assert(n && n < ARRAYSIZE(path));
    FilePaths wire = {0};
    const size_t prefix = 4 + offsetof(LentFile, path_bytes);
    wire.data = calloc(prefix, 1);
    wire.size = wire.capacity = prefix;
    wire.data[0] = 1;
    assert(add_path(&wire, path));
    assert(!ui_win_file_data(wire.data, wire.size - 1));
    IDataObject *data = ui_win_file_data(wire.data, wire.size);
    free(wire.data);
    assert(data);
    IDropTarget *target = ui_win_drop_target(host);
    POINTL at = {10, 20};
    DWORD effect = DROPEFFECT_COPY;
    assert(SUCCEEDED(IDropTarget_DragEnter(target, data, 0, at, &effect)) && effect == DROPEFFECT_COPY);
    assert(blood_ui_answer_drop(host, 1));
    assert(SUCCEEDED(IDropTarget_Drop(target, data, 0, at, &effect)) && effect == DROPEFFECT_COPY);
    uint8_t bytes[4096];
    size_t size = blood_ui_parcels(host, 3, NULL, 0);
    assert(size > 29 && size <= sizeof bytes && blood_ui_parcels(host, 3, bytes, sizeof bytes) == size);
    assert(bytes[0] == 2 && bytes[4] == 1 && !memcmp(bytes + 24, "file:", 5));
    IDataObject_Release(data);
    IDropTarget_Release(target);
}

#include "given_test.inc"

#define __UIA_OtherConstants_MODULE_DEFINED__
#include <uiautomationcore.h>
#include "uia_ids.h"

static void test_provider(uint64_t host) {
    const uint8_t text[] = "Toggle Sidebar\x1f"
                           "Ctrl+B";
    A11yNode node = {.id = 42,
                     .w = 100,
                     .h = 24,
                     .role = UI_A11Y_ROLE_BUTTON,
                     .acts = UI_A11Y_CAN_PRESS,
                     .label_len = sizeof text - 1};
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 1));
    IUnknown *root = ui_win_a11y_root_for_host(host);
    IRawElementProviderFragment *tree = NULL, *child = NULL;
    IRawElementProviderSimple *item = NULL;
    assert(root && SUCCEEDED(IUnknown_QueryInterface(root, &UIA_IID_Fragment, (void **)&tree)));
    assert(SUCCEEDED(IRawElementProviderFragment_Navigate(tree, NavigateDirection_FirstChild, &child)) && child);
    assert(SUCCEEDED(IRawElementProviderFragment_QueryInterface(child, &UIA_IID_Simple, (void **)&item)));
    VARIANT v;
    assert(SUCCEEDED(IRawElementProviderSimple_GetPropertyValue(item, 30005, &v)));
    assert(v.vt == VT_BSTR && !wcscmp(v.bstrVal, L"Toggle Sidebar"));
    VariantClear(&v);
    assert(SUCCEEDED(IRawElementProviderSimple_GetPropertyValue(item, 30013, &v)));
    assert(v.vt == VT_BSTR && !wcscmp(v.bstrVal, L"Ctrl+B"));
    VariantClear(&v);
    IUnknown *invoke = NULL;
    assert(SUCCEEDED(IRawElementProviderSimple_GetPatternProvider(item, 10000, &invoke)) && invoke);
    assert(SUCCEEDED(IInvokeProvider_Invoke((IInvokeProvider *)invoke)));
    IUnknown_Release(invoke);
    IUnknown *pattern = NULL;
    assert(SUCCEEDED(IRawElementProviderSimple_GetPatternProvider(item, 10010, &pattern)) && !pattern);
    node.role = UI_A11Y_ROLE_RADIO;
    node.flags = UI_A11Y_FLAG_CHECKED;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(SUCCEEDED(IRawElementProviderSimple_GetPatternProvider(item, 10010, &pattern)) && pattern);
    ISelectionItemProvider *selection = (ISelectionItemProvider *)pattern;
    BOOL selected = FALSE;
    assert(SUCCEEDED(ISelectionItemProvider_get_IsSelected(selection, &selected)) && selected);
    assert(SUCCEEDED(ISelectionItemProvider_Select(selection)));
    assert(FAILED(ISelectionItemProvider_RemoveFromSelection(selection)));
    node.role = UI_A11Y_ROLE_LIST_ITEM;
    node.flags = 0;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(SUCCEEDED(ISelectionItemProvider_get_IsSelected(selection, &selected)) && !selected);
    assert(SUCCEEDED(ISelectionItemProvider_Select(selection)));
    node.flags = UI_A11Y_FLAG_DISABLED;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(FAILED(ISelectionItemProvider_Select(selection)));
    node.flags = UI_A11Y_FLAG_SELECTED;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(SUCCEEDED(IRawElementProviderSimple_GetPropertyValue(item, 30079, &v)) && v.vt == VT_BOOL && v.boolVal);
    VariantClear(&v);
    node.flags = UI_A11Y_FLAG_COLLAPSED;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(FAILED(ISelectionItemProvider_Select(selection)));
    ISelectionItemProvider_Release(selection);
    assert(SUCCEEDED(IRawElementProviderSimple_GetPatternProvider(item, 10005, &pattern)) && pattern);
    IExpandCollapseProvider *group = (IExpandCollapseProvider *)pattern;
    enum ExpandCollapseState state;
    assert(SUCCEEDED(IExpandCollapseProvider_get_ExpandCollapseState(group, &state)) && state == ExpandCollapseState_Collapsed);
    assert(SUCCEEDED(IExpandCollapseProvider_Collapse(group)));
    assert(SUCCEEDED(IExpandCollapseProvider_Expand(group)));
    node.flags = UI_A11Y_FLAG_EXPANDED;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(SUCCEEDED(IRawElementProviderSimple_GetPropertyValue(item, 30070, &v)) && v.vt == VT_I4 &&
           v.lVal == ExpandCollapseState_Expanded);
    VariantClear(&v);
    assert(SUCCEEDED(IExpandCollapseProvider_Expand(group)));
    IExpandCollapseProvider_Release(group);
    node.flags = 0;
    node.role = UI_A11Y_ROLE_SECRET_FIELD;
    node.value_len = 6;
    assert(blood_ui_a11y_update(host, &node, 1, NULL, 0, text, sizeof text - 1, 42, 0));
    assert(SUCCEEDED(IRawElementProviderSimple_GetPropertyValue(item, 30019, &v)) && v.vt == VT_BOOL && v.boolVal);
    VariantClear(&v);
    assert(SUCCEEDED(IRawElementProviderSimple_GetPropertyValue(item, 30045, &v)) && v.vt == VT_EMPTY);
    VariantClear(&v);
    IRawElementProviderSimple_Release(item);
    IRawElementProviderFragment_Release(child);
    IRawElementProviderFragment_Release(tree);
    IUnknown_Release(root);
}

static unsigned opened;
static LRESULT CALLBACK menu_hook(int code, WPARAM wp, LPARAM lp) {
    if (code >= 0) {
        const CWPSTRUCT *msg = (const CWPSTRUCT *)lp;
        if (msg->message == WM_INITMENUPOPUP) {
            HMENU root = (HMENU)msg->wParam;
            HMENU file = GetSubMenu(root, 0);
            if (opened)
                file = root;
            assert(file && GetMenuItemID(file, 0) == 42);
            WCHAR label[32];
            assert(GetMenuStringW(file, 0, label, 32, MF_BYPOSITION));
            assert(!wcscmp(label, L"New\tCtrl+N"));
            opened++;
        }
    }
    return CallNextHookEx(NULL, code, wp, lp);
}

static HWND alert_owner;
static unsigned attempts;
static void CALLBACK confirm_alert(HWND hwnd, UINT msg, UINT_PTR timer, DWORD time) {
    assert(++attempts < 200);
    HWND dialog = GetLastActivePopup(alert_owner);
    if (!dialog || dialog == alert_owner || GetWindow(dialog, GW_OWNER) != alert_owner) return;
    WCHAR title[32];
    if (!GetWindowTextW(dialog, title, 32) || wcscmp(title, L"Trial")) return;
    KillTimer(NULL, timer);
    SendMessageW(dialog, TDM_CLICK_VERIFICATION, TRUE, FALSE);
    PostMessageW(dialog, TDM_CLICK_BUTTON, 100, 0);
}

static void test_alert(uint64_t host, HWND window) {
    const uint8_t wire[] = {0, 5,0,0,0,'T','r','i','a','l', 0,0,0,0, 8,1,0,0,0,'X',
                            0,2,0,0,0,'O','K', 1,2,0,0,0,'N','o'};
    assert(!blood_ui_ask(host, 2, 203, wire, sizeof wire - 1));
    alert_owner = window;
    UINT_PTR timer = SetTimer(NULL, 0, 20, confirm_alert);
    assert(timer);
    assert(blood_ui_ask(host, 2, 203, wire, sizeof wire));
    KillTimer(NULL, timer);
    HostEvent events[64];
    int n = blood_ui_poll(host, 0, events, 64);
    for (int i = 0; i < n; i++) {
        if (events[i].kind == UI_INBOX_EV_MENU && events[i].mods == 3 && events[i].b == 203) {
            assert(events[i].a == 0x10001);
            return;
        }
    }
    assert(!"Missing alert reply");
}

static void test_picture(uint64_t host, HWND window) {
    extern unsigned picture_uploads;
    static const uint8_t request[] =
        "picture 17 32 32 0 0 0 0 0 0 0 file:../../../../apps/www/public/codevisor-icon.png";
    IconRun icon = {.kind = UI_ICON_PREWARM, .byte_len = sizeof(request) - 1};
    picture_uploads = 0;
    for (int frame = 0; frame < 3; ++frame) {
        assert(blood_ui_present_frame(host, NULL, 0, NULL, 0, &icon, 1, NULL, 0, request, sizeof(request) - 1,
                                      NULL, 0, NULL, 0, NULL, 0, 0));
        if (window && !frame) {
            assert(!picture_uploads);
            MSG msg;
            ULONGLONG deadline = GetTickCount64() + 5000;
            while (!PeekMessageW(&msg, window, WM_UI_PICTURE, WM_UI_PICTURE, PM_REMOVE)) {
                assert(GetTickCount64() < deadline);
                Sleep(1);
            }
            DispatchMessageW(&msg);
        } else {
            assert(picture_uploads == 1);
        }
    }
}

extern uint64_t blood_ui_remember_place(uint64_t, const uint8_t *, uint64_t, const uint8_t *, uint64_t);
extern uint64_t blood_ui_set_visible(uint64_t, uint64_t);
static void forget_place(void) {
    RegDeleteKeyValueW(HKEY_CURRENT_USER, L"Software\\Codevisor\\Windows", L"host-test");
}
static uint64_t placed_window(uint64_t *size) {
    const uint64_t host = blood_ui_open(600, 400, (void *)"Place", 5, UI_WINDOW_START_HIDDEN | UI_WINDOW_UNIFIED_TOOLBAR);
    assert(host);
    *size = blood_ui_remember_place(host, (void *)"host-test", 9, NULL, 0);
    return host;
}
// A window comes back where it was, and maximized if it was. One that no display shows any more is moved into reach.
static void test_places(void) {
    uint64_t size;
    forget_place();
    uint64_t host = placed_window(&size);
    assert(!size);
    RECT room, r, now;
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &room, 0);
    const RECT where = {room.left + 40, room.top + 30, room.left + 740, room.top + 530};
    SetWindowPos(ui_win_hwnd_for_host(host), NULL, where.left, where.top, 700, 500, SWP_NOZORDER | SWP_NOACTIVATE);
    blood_ui_close(host);

    host = placed_window(&size);
    HWND hwnd = ui_win_hwnd_for_host(host);
    const float scale = GetDpiForWindow(hwnd) / 96.f;
    GetWindowRect(hwnd, &now);
    assert(EqualRect(&now, &where) && !IsWindowVisible(hwnd));
    assert(size >> 32 == (uint64_t)lroundf(700 / scale) && (uint32_t)size == (uint32_t)lroundf(500 / scale));
    SetWindowPos(hwnd, NULL, room.right + 9000, room.top, 700, 500, SWP_NOZORDER | SWP_NOACTIVATE);
    ShowWindow(hwnd, SW_SHOWMAXIMIZED);
    blood_ui_close(host);

    host = placed_window(&size);
    hwnd = ui_win_hwnd_for_host(host);
    GetWindowRect(hwnd, &r);
    assert(!IsWindowVisible(hwnd) && MonitorFromRect(&r, MONITOR_DEFAULTTONULL));
    blood_ui_set_visible(host, 1);
    assert(IsZoomed(hwnd));
    blood_ui_close(host);
    forget_place();

    // A floating panel stays where it is until its display goes away.
    host = blood_ui_open(200, 80, (void *)"Panel", 5, UI_WINDOW_START_HIDDEN | UI_WINDOW_FLOATING_PANEL);
    hwnd = ui_win_hwnd_for_host(host);
    SetWindowPos(hwnd, NULL, room.right + 9000, room.top + 50, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    SendMessageW(hwnd, WM_DISPLAYCHANGE, 32, MAKELPARAM(room.right, room.bottom));
    GetWindowRect(hwnd, &r);
    assert(r.right <= room.right && r.top == room.top + 50);
    blood_ui_close(host);
}

static bool lets_through(HWND hwnd) { return GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_TRANSPARENT; }
static LRESULT press_at(HWND hwnd, float x, float y) {
    const float scale = GetDpiForWindow(hwnd) / 96.f;
    POINT p = {lroundf(x * scale), lroundf(y * scale)};
    ClientToScreen(hwnd, &p);
    return SendMessageW(hwnd, WM_NCHITTEST, 0, MAKELPARAM(p.x, p.y));
}
// A panel of two parts takes presses on them, and lets through those beside them until the pointer is gone.
static void test_panel_parts(void) {
    static const float both[] = {20, 85, 160, 50, 25, 20, 20, 160, 50, 16};
    const uint64_t host = blood_ui_open(200, 150, (void *)"Parts", 5, UI_WINDOW_FLOATING_PANEL | UI_WINDOW_IN_PARTS);
    const HWND hwnd = ui_win_hwnd_for_host(host);
    SetWindowPos(hwnd, NULL, 100, 100, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    ShowWindow(hwnd, SW_SHOWNA);
    // All of it takes presses as long as nobody says what it is made of.
    assert(press_at(hwnd, 5, 5) == HTCLIENT && blood_ui_set_panel_parts(host, both, 10));
    assert(!blood_ui_set_panel_parts(host, both, 7) && !blood_ui_set_panel_parts(host, both, 1000));
    assert(press_at(hwnd, 100, 40) == HTCLIENT && press_at(hwnd, 100, 110) == HTCLIENT && !lets_through(hwnd));
    SetCursorPos(0, 0);
    static const float beside[][2] = {{100, 75}, {22, 87}, {5, 110}, {100, 145}}; // Between them, a corner and two shadows.
    for (int i = 0; i < 4; i++) {
        assert(press_at(hwnd, beside[i][0], beside[i][1]) == HTTRANSPARENT && lets_through(hwnd));
        // The pointer isn't there any more.
        for (int wait = 0; wait < 100 && lets_through(hwnd); wait++) {
            MSG m;
            while (PeekMessageW(&m, hwnd, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
            Sleep(5);
        }
        assert(!lets_through(hwnd) && press_at(hwnd, 100, 110) == HTCLIENT);
    }
    // A caption that goes leaves nothing behind.
    assert(blood_ui_set_panel_parts(host, both, 5) && press_at(hwnd, 100, 40) == HTTRANSPARENT);
    blood_ui_close(host);
}

// A press on a panel moves it, wherever it is, and it follows the pointer.
static void test_panel_drag(void) {
    const uint64_t host = blood_ui_open(200, 80, (void *)"Drag", 4, UI_WINDOW_FLOATING_PANEL | UI_WINDOW_IN_PARTS);
    const HWND hwnd = ui_win_hwnd_for_host(host);
    BYTE before[256], held[256];
    MSG m;
    GetKeyboardState(before);
    memcpy(held, before, sizeof held);
    held[VK_LBUTTON] = 0;
    SetKeyboardState(held);
    assert(!blood_ui_move_window(host) && !PeekMessageW(&m, hwnd, WM_NCLBUTTONDOWN, WM_NCLBUTTONDOWN, PM_REMOVE));
    held[VK_LBUTTON] = 0x80;
    SetKeyboardState(held);
    assert(blood_ui_move_window(host));
    SetKeyboardState(before);
    assert(PeekMessageW(&m, hwnd, WM_NCLBUTTONDOWN, WM_NCLBUTTONDOWN, PM_REMOVE) && m.wParam == HTCAPTION);
    RECT to = {140, 160, 340, 240}, r;
    SendMessageW(hwnd, WM_MOVING, 0, (LPARAM)&to);
    GetWindowRect(hwnd, &r);
    assert(r.left == 140 && r.top == 160);
    blood_ui_close(host);
}

// What is behind a panel shows through where it draws nothing, in both themes, also after it got larger.
static COLORREF shown_at(HWND hwnd, int x, int y) {
    POINT p = {x, y};
    ClientToScreen(hwnd, &p);
    const HDC screen = GetDC(NULL);
    const COLORREF color = GetPixel(screen, p.x, p.y);
    ReleaseDC(NULL, screen);
    return color;
}
static void test_clear_panel(void) {
    const HWND behind = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"Static", L"", WS_POPUP, 50, 50, 600, 500, NULL, NULL, NULL, NULL);
    ShowWindow(behind, SW_SHOWNA);
    const HDC dc = GetDC(behind);
    const HBRUSH red = CreateSolidBrush(RGB(255, 0, 0));
    for (int light = 0; light < 2; light++) {
        const uint64_t host = blood_ui_open(200, 150, (void *)"Clear", 5, UI_WINDOW_START_HIDDEN | UI_WINDOW_FLOATING_PANEL | UI_WINDOW_IN_PARTS | (light ? UI_WINDOW_LIGHT : 0));
        const HWND hwnd = ui_win_hwnd_for_host(host);
        SetWindowPos(hwnd, HWND_TOPMOST, 100, 100, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
        ShowWindow(hwnd, SW_SHOWNA);
        blood_ui_set_theme(host, light);
        for (int larger = 0; larger < 2; larger++) {
            RECT r;
            GetClientRect(hwnd, &r);
            if (larger) SetWindowPos(hwnd, NULL, 0, 0, r.right + 100, r.bottom + 50, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
            GetClientRect(hwnd, &r);
            COLORREF corner = 0, middle = 0, edge = 0;
            for (int wait = 0; wait < 100 && (corner != RGB(0, 255, 0) || middle != RGB(255, 0, 0) || edge != RGB(255, 0, 0)); wait++) {
                FillRect(dc, &(RECT){0, 0, 600, 500}, red);
                GdiFlush();
                assert(blood_ui_present_frame(host, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, 0));
                MSG m;
                while (PeekMessageW(&m, hwnd, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
                DwmFlush();
                corner = shown_at(hwnd, 4, 4), middle = shown_at(hwnd, r.right / 2, r.bottom / 2), edge = shown_at(hwnd, r.right - 1, r.bottom / 2);
            }
            printf("clear panel: corner %06lx, middle %06lx, edge %06lx\n", corner, middle, edge);
            assert(corner == RGB(0, 255, 0) && middle == RGB(255, 0, 0) && edge == RGB(255, 0, 0));
        }
        blood_ui_close(host);
    }
    DeleteObject(red);
    ReleaseDC(behind, dc);
    DestroyWindow(behind);
}

// On a display with another scale a panel has other pixels and the same points, whatever Windows suggests.
static void test_panel_scale(void) {
    const uint64_t host = blood_ui_open(200, 150, (void *)"Scale", 5, UI_WINDOW_FLOATING_PANEL | UI_WINDOW_IN_PARTS);
    const HWND hwnd = ui_win_hwnd_for_host(host);
    RECT at, r;
    GetWindowRect(hwnd, &at);
    static const int dpis[] = {192, 144, 96};
    for (int i = 0; i < 3; i++) {
        SendMessageW(hwnd, WM_DPICHANGED, MAKEWPARAM(dpis[i], dpis[i]), (LPARAM)&at);
        GetClientRect(hwnd, &r);
        assert(r.right == MulDiv(200, dpis[i], 96) && r.bottom == MulDiv(150, dpis[i], 96));
        assert(blood_ui_content_size(host) == (200ull << 32 | 150));
    }
    // It has the scale of another display, and nobody tells it. The next frame is right again.
    const int real = (int)GetDpiForWindow(hwnd);
    for (int i = 0; i < 2; i++) {
        const int wrong = i ? real * 2 : real * 3 / 2;
        SendMessageW(hwnd, WM_DPICHANGED, MAKEWPARAM(wrong, wrong), (LPARAM)&at);
        GetClientRect(hwnd, &r);
        assert(r.right == MulDiv(200, wrong, 96));
        assert(blood_ui_present_frame(host, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, 0));
        GetClientRect(hwnd, &r);
        assert(r.right == MulDiv(200, real, 96) && r.bottom == MulDiv(150, real, 96));
        assert(blood_ui_content_size(host) == (200ull << 32 | 150));
    }
    blood_ui_close(host);
}

// The app opens each window hidden and shows it with its first frame, which has to have the theme of Windows.
static void test_first_theme(void) {
    static const uint64_t kinds[2] = {UI_WINDOW_STANDARD | UI_WINDOW_START_HIDDEN, UI_WINDOW_STANDARD | UI_WINDOW_START_HIDDEN | UI_WINDOW_LIGHT};
    DWORD is_light = 1, size = sizeof is_light;
    RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"AppsUseLightTheme", RRF_RT_REG_DWORD, NULL, &is_light, &size);
    for (int i = 0; i < 2; i++) {
        float colors[128];
        const uint64_t host = blood_ui_open(300, 200, (void *)"Theme", 5, kinds[i]);
        assert(host && blood_ui_set_appearance(host, 0));
        assert((blood_ui_look(host, colors, 128) & 1) == !is_light);
        blood_ui_close(host);
    }
}

// A new picture gets a number of its own, and keeps it when it changes.
static void test_pictures(uint64_t host) {
    static const uint8_t dot[4] = {255, 0, 0, 255};
    const uint64_t first = blood_ui_image(host, 0, dot, 4, 1, 1), second = blood_ui_image(host, 0, dot, 4, 1, 1);
    assert(first && second && first != second && blood_ui_image(host, first, dot, 4, 1, 1) == first);
    assert(blood_ui_image_release(host, first) && blood_ui_image(host, 0, dot, 4, 1, 1) == first);
    assert(!blood_ui_image(host, 0, dot, 3, 1, 1) && !blood_ui_image(host, UI_MAX_IMAGES + 1, dot, 4, 1, 1));
    assert(blood_ui_image_release(host, first) && blood_ui_image_release(host, second));
}

// A window of somebody else in the place of a surface, as a web page is.
static void test_surfaces(void) {
    const uint64_t host = blood_ui_open(640, 400, (void *)"Surfaces", 8, UI_WINDOW_STANDARD);
    const HWND window = ui_win_hwnd_for_host(host);
    const HWND page = CreateWindowExW(0, L"Static", L"", WS_CHILD | WS_VISIBLE, 0, 0, 5, 5, window, NULL, NULL, NULL);
    const float scale = GetDpiForWindow(window) / 96.f;
    float place[37] = {10, 20, 200, 100, 10, 20, 200, 60, 0, 0, 0, 0, 1};
    const uint32_t slot = 7;
    assert(window && page && !blood_win_surface_view(host, 0, (uintptr_t)page));
    ShowWindow(window, SW_SHOWNA);
    assert(blood_win_surface_view(host, slot, (uintptr_t)page) && !IsWindowVisible(page));
    assert(!blood_ui_place_surfaces(host, &slot, 1, place, 36));
    assert(blood_ui_place_surfaces(host, &slot, 1, place, 37) && IsWindowVisible(page));
    RECT r, box;
    GetClientRect(page, &r);
    GetWindowRect(GetParent(page), &box);
    MapWindowPoints(NULL, window, (POINT *)&box, 2);
    assert(r.right == lroundf(200 * scale) && r.bottom == lroundf(100 * scale));
    assert(box.left == lroundf(10 * scale) && box.top == lroundf(20 * scale) && box.bottom == lroundf(80 * scale));
    // Something of the app is over it, or its surface isn't in the frame any more.
    place[12] = 0;
    assert(blood_ui_place_surfaces(host, &slot, 1, place, 37) && !IsWindowVisible(page));
    place[12] = 1;
    assert(blood_ui_place_surfaces(host, &slot, 1, place, 37) && IsWindowVisible(page));
    assert(blood_ui_place_surfaces(host, NULL, 0, NULL, 0) && !IsWindowVisible(page));
    // Whoever gave it still needs it afterwards.
    assert(blood_win_surface_view(host, slot, 0) && IsWindow(page));
    // A page that comes from another window after the frame that has its surface.
    assert(blood_ui_place_surfaces(host, &slot, 1, place, 37) && blood_win_surface_view(host, slot, (uintptr_t)page) && IsWindowVisible(page));
    // The page keeps the keyboard while somebody is in another window, unless a field of the app got it meanwhile.
    const HWND other = CreateWindowExW(0, L"Static", L"Other", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 0, 0, 90, 90, NULL, NULL, NULL, NULL);
    for (int i = 0; i < 2; i++) {
        SetFocus(page);
        SetActiveWindow(other);
        assert(GetFocus() != page);
        if (i) assert(blood_ui_set_ime_cursor(host, &(UiImeCursor){.w = 1, .h = 20, .active = 1}, 1));
        SetActiveWindow(window);
        assert(GetFocus() == (i ? window : page));
    }
    DestroyWindow(other);
    // A key of its page comes with the modifiers that it had, also when nobody holds them down any more.
    HostEvent events[32];
    (void)blood_ui_drain(host, events, ARRAYSIZE(events));
    SendMessageW(window, RegisterWindowMessageW(L"BloodUiSurfaceKey"), 'L' | WM_KEYDOWN << 16 | 2ull << 32, 0x00260001);
    bool is_chord = false;
    const int heard = blood_ui_drain(host, events, ARRAYSIZE(events));
    for (int i = 0; i < heard; i++) is_chord |= events[i].kind == UI_INBOX_EV_KEY && events[i].a == 'l' && events[i].mods == UI_MOD_CMD;
    assert(is_chord && events[heard - 1].kind == UI_EV_MODS && !events[heard - 1].mods);
    // The same place in points has other pixels on a display with another scale.
    GetWindowRect(window, &box);
    SendMessageW(window, WM_DPICHANGED, MAKEWPARAM(192, 192), (LPARAM)&box);
    GetClientRect(page, &r);
    assert(r.right == 400 && r.bottom == 200);
    blood_ui_set_ui_scale(host, 1500);
    GetClientRect(page, &r);
    assert(r.right == 600 && r.bottom == 300);
    blood_ui_close(host);
    assert(!IsWindow(window) && IsWindow(page));
    DestroyWindow(page);
}

// A menu is its own window while the host waits for the choice.
static RECT menu_at;
static void CALLBACK measure_menu(HWND hwnd, UINT msg, UINT_PTR timer, DWORD time) {
    (void)hwnd, (void)msg, (void)timer, (void)time;
    GUITHREADINFO info = {.cbSize = sizeof info};
    const HWND menu = FindWindowW(L"#32768", NULL);
    if (!menu || !IsWindowVisible(menu) || !GetGUIThreadInfo(GetCurrentThreadId(), &info) || !info.hwndMenuOwner) return;
    GetWindowRect(menu, &menu_at);
    PostMessageW(info.hwndMenuOwner, WM_KEYDOWN, VK_ESCAPE, 1);
}
static void test_menu_places(void) {
    const uint64_t host = blood_ui_open(640, 400, (void *)"Menus", 5, UI_WINDOW_STANDARD);
    const HWND window = ui_win_hwnd_for_host(host);
    const float scale = GetDpiForWindow(window) / 96.f;
    const uint8_t menu[] = {2, 1, 1, 42, 0, 0, 0, 3, 0, 'N', 'e', 'w'};
    assert(window);
    ShowWindow(window, SW_SHOWNA);
    const UINT_PTR timer = SetTimer(NULL, 0, 20, measure_menu);
    for (unsigned style = 0; style < 4; style++) {
        // A button from 40 to 64, with its menu 3 points under it. A menu for the pointer has no button.
        const float y = style == 0 ? 64 : style == 1 ? 67 : 40, height = style == 0 ? 0 : style == 1 ? 27 : 24;
        POINT under = {0, lroundf((style == 1 ? 67 : 64) * scale)};
        ClientToScreen(window, &under);
        menu_at = (RECT){0};
        assert(blood_ui_popup_menu(host, 5, style, 50, y, 0, height, menu, sizeof menu));
        assert(labs(menu_at.top - under.y) <= 2);
    }
    KillTimer(NULL, timer);
    blood_ui_close(host);
}

// Runner.rest waits in the poll of one window, and the others go on moving meanwhile.
static void test_ticks(uint64_t host) {
    const uint64_t moving = blood_ui_open(200, 100, (void *)"Moving", 6, UI_WINDOW_STANDARD);
    HostEvent ev[32];
    assert(moving);
    for (uint64_t active = 1; active != (uint64_t)-1; active--) {
        while (blood_ui_poll(host, 1, NULL, 0), blood_ui_drain(host, ev, 32) + blood_ui_drain(moving, ev, 32)) {}
        assert(blood_ui_present_frame(moving, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, active));
        int ticks = 0;
        for (int turn = 0; turn < 20; turn++) {
            (void)blood_ui_poll(host, 20, NULL, 0);
            const int n = blood_ui_drain(moving, ev, ARRAYSIZE(ev));
            for (int i = 0; i < n; i++) ticks += ev[i].kind == UI_INBOX_EV_TICK;
            (void)blood_ui_drain(host, ev, ARRAYSIZE(ev));
        }
        assert(active ? ticks >= 10 : ticks <= 2);
    }
    blood_ui_close(moving);
}

static BOOL CALLBACK find_app_window(HWND hwnd, LPARAM found) {
    WCHAR name[32];
    if (!GetClassNameW(hwnd, name, 32) || wcscmp(name, L"BloodUiApp")) return TRUE;
    *(HWND *)found = hwnd;
    return FALSE;
}
static HostEvent next_of(uint64_t app, unsigned kind) {
    HostEvent events[32];
    const int n = blood_ui_poll(app, 0, events, 32);
    for (int i = 0; i < n; i++)
        if (events[i].kind == kind) return events[i];
    return (HostEvent){0};
}
// What only the app itself hears, which it still does once its last window is closed.
static void test_app(uint64_t app, const uint8_t *menu, size_t size) {
    HWND hwnd = NULL;
    EnumThreadWindows(GetCurrentThreadId(), find_app_window, (LPARAM)&hwnd);
    assert(hwnd && !IsWindowVisible(hwnd));
    SendMessageW(hwnd, WM_ENDSESSION, FALSE, 0);
    assert(!next_of(app, UI_INBOX_EV_QUIT).kind);
    SendMessageW(hwnd, WM_ENDSESSION, TRUE, 0);
    assert(next_of(app, UI_INBOX_EV_QUIT).mods == UI_QUIT_APP);
    SendMessageW(hwnd, WM_ACTIVATEAPP, TRUE, 0);
    assert(next_of(app, UI_EV_ACTIVE).a == 1);
    uint8_t item[128] = {0, 0, 0, 0, 5, 0, 0, 0, 'T', 'r', 'i', 'a', 'l'};
    assert(size < sizeof item - 13);
    memcpy(item + 13, menu, size);
    assert(!blood_ui_app_set_item(app, 7, item, 12 + size));
    if (!FindWindowW(L"Shell_TrayWnd", NULL)) return; // Nothing shows icons here.
    assert(blood_ui_app_set_item(app, 7, item, 13 + size));
    SendMessageW(hwnd, WM_APP + 2, 0, MAKELPARAM(NIN_SELECT, 1));
    assert(next_of(app, UI_EV_REOPEN).kind == UI_EV_REOPEN);
    assert(blood_ui_app_set_item(app, 0, NULL, 0));
    SendMessageW(hwnd, WM_APP + 2, 0, MAKELPARAM(NIN_SELECT, 1));
    assert(!next_of(app, UI_EV_REOPEN).kind);
}

// Starts this program again as the second copy of an app, with a link. It ends with what it was told.
static HANDLE start_copy(const char *lock, const char *link) {
    WCHAR program[MAX_PATH], words[1024];
    assert(GetModuleFileNameW(NULL, program, MAX_PATH) && swprintf_s(words, 1024, L"test COPY \"%S\" \"%S\"", lock, link) > 0);
    STARTUPINFOW how = {.cb = sizeof how};
    PROCESS_INFORMATION copy;
    assert(CreateProcessW(program, words, NULL, NULL, FALSE, 0, NULL, NULL, &how, &copy));
    CloseHandle(copy.hThread);
    return copy.hProcess;
}
static uint64_t claim(const char *lock, const char *link, uint64_t wait_ms) {
    return blood_ui_app_claim((const uint8_t *)lock, strlen(lock), (const uint8_t *)link, strlen(link), wait_ms);
}
static uint64_t claim_of(HANDLE copy, uint64_t app) {
    DWORD told = STILL_ACTIVE;
    const ULONGLONG until = GetTickCount64() + 10000;
    while (WaitForSingleObject(copy, 5) == WAIT_TIMEOUT && GetTickCount64() < until) blood_ui_poll(app, 1, NULL, 0);
    assert(GetExitCodeProcess(copy, &told));
    CloseHandle(copy);
    return told;
}
static void assert_opened(const char *link) {
    char text[256];
    assert(blood_ui_app_take_link(NULL, 0) == strlen(link));
    const uint64_t n = blood_ui_app_take_link((uint8_t *)text, sizeof text);
    assert(n == strlen(link) && !memcmp(text, link, n));
}
static void assert_link(uint64_t host, const char *link) {
    char text[129];
    const uint64_t n = blood_ui_answers(host, 0x100000000ULL, (uint8_t *)text, sizeof text);
    assert(n == strlen(link) && !memcmp(text, link, n) && !blood_ui_answers(host, 0x100000000ULL, NULL, 0));
}
static void test_copies(uint64_t host) {
    char folder[MAX_PATH], lock[MAX_PATH + 16];
    assert(GetTempPathA(MAX_PATH, folder) && sprintf_s(lock, sizeof lock, "%shost-test.lock", folder) > 0);
    assert(!claim("", "", 0) && !claim("Z:/nowhere/app.lock", "", 0));
    assert(claim(lock, "codevisor://workspace/chat-7", 0) == UI_CLAIM_ALONE);
    assert_link(host, "chat-7");
    assert_opened("");
    const uint64_t app = blood_ui_app_open(0);
    assert(claim_of(start_copy(lock, "codevisor://workspace/chat_8"), app) == UI_CLAIM_TAKEN);
    assert_link(host, "chat_8");
    // Any other link is for the app, the first before the others.
    assert(claim_of(start_copy(lock, "codevisor://cloud-auth?attempt=1&ott=a%2Bb"), app) == UI_CLAIM_TAKEN);
    assert(claim_of(start_copy(lock, "codevisor://second"), app) == UI_CLAIM_TAKEN);
    assert(claim_of(start_copy(lock, "codevisor://workspace/../bad"), app) == UI_CLAIM_TAKEN);
    assert(claim_of(start_copy(lock, ""), app) == UI_CLAIM_TAKEN);
    assert_link(host, "");
    assert_opened("codevisor://cloud-auth?attempt=1&ott=a%2Bb");
    assert_opened("codevisor://second");
    assert_opened("");
    blood_ui_close(app);
    // Nobody answers for a copy that is about to end, and it still has the lock.
    assert(claim_of(start_copy(lock, ""), host) == UI_CLAIM_TAKEN);
}

int main(int count, char **words) {
    if (count == 4 && !strcmp(words[1], "COPY")) return (int)claim(words[2], words[3], 200);
    test_caret();
    test_touch();
    test_first_theme();
    uint64_t host = blood_ui_open(640, 400, (void *)"Window", 6, UI_WINDOW_HEADLESS_DAEMON | UI_WINDOW_SCALE_1X);
    assert(host);
    assert(!ui_win_hwnd_for_host(host));
    float colors[128];
    assert(blood_ui_set_appearance(host, 1));
    assert(!(blood_ui_look(host, colors, 128) & 1));
    assert(blood_ui_look(host, colors, 128) & 1024);
    assert(blood_ui_set_appearance(host, 2));
    assert(blood_ui_look(host, colors, 128) & 1);
    assert(!blood_ui_set_appearance(host, 3));
    assert(!blood_ui_look(host, colors, 127));
    assert(!blood_ui_ask(host, 7, 0, (void *)"Window", 6));
    assert(!blood_ui_ask(host, 8, 0, (void *)"Test", 4));
    assert(blood_ui_read_pixels(host, NULL, 0) == ((640ull << 32) | 400));
    assert(blood_ui_private_board((const uint8_t *)"public.utf8-plain-text", 22, NULL, 0, 0));
    const uint8_t sample[] = "a\xc3\xa9\xf0\x9f\x98\x80";
    assert(blood_ui_clipboard_write(host, sample, sizeof(sample) - 1));
    uint8_t copy[sizeof(sample)];
    assert(blood_ui_clipboard_read(host, copy, sizeof(copy)) == sizeof(sample) - 1);
    assert(!memcmp(copy, sample, sizeof(sample) - 1));
    // A text editor reads the clipboard only when there are no files to paste.
    assert(blood_ui_parcels(host, 1, NULL, 0) == 0);
    assert(blood_ui_clipboard_read(host, copy, sizeof copy) == sizeof(sample) - 1);
    assert(!memcmp(copy, sample, sizeof(sample) - 1));
    uint8_t carried[23] = {4};
    carried[12] = 3;
    memcpy(carried + 16, "abc", 3);
    assert(blood_ui_send_parcel(host, 0, 0, 0, 0, -1, carried, sizeof carried));
    assert(blood_ui_clipboard_read(host, copy, sizeof copy) == 3 && !memcmp(copy, "abc", 3));
    assert(blood_ui_private_board(NULL, 0, NULL, 0, 0));
    assert(!blood_ui_clipboard_read(host, copy, sizeof(copy)));
    assert(blood_ui_present_frame(host, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, 0));
    static unsigned char pixels[640 * 400 * 4];
    assert(blood_ui_read_pixels(host, pixels, sizeof pixels) == sizeof pixels);
    assert(pixels[3] == 255);
    test_picture(host, NULL);
    blood_ui_close(host);
    host = blood_ui_open(800, 500, (void *)"Window", 6, UI_WINDOW_START_HIDDEN | UI_WINDOW_UNIFIED_TOOLBAR);
    assert(host);
    HWND hwnd = ui_win_hwnd_for_host(host);
    assert(hwnd && !IsWindowVisible(hwnd));
    assert(!blood_ui_panel_has_key_focus(host));
    test_picture(host, hwnd);
    assert(blood_ui_ask(host, 7, 0, (void *)"Window", 6));
    assert(!blood_ui_ask(host, 8, 0, (void *)"Test", 4));
    test_panels();
    test_drop(host);
    test_file_drop(host);
    test_given(host);
    RECT rc;
    GetClientRect(hwnd, &rc);
    float scale = GetDpiForWindow(hwnd) / 96.f;
    const int hits[] = {HTCLOSE, HTMAXBUTTON, HTMINBUTTON, HTCLIENT};
    for (int i = 0; i < 4; i++) {
        POINT pt = {rc.right - (LONG)((23 + 46 * i) * scale), (LONG)(16 * scale)};
        ClientToScreen(hwnd, &pt);
        assert(SendMessageW(hwnd, WM_NCHITTEST, 0, MAKELPARAM(pt.x, pt.y)) == hits[i]);
    }
    const uint8_t bar[] = {2, 3, 4, 0, 'F', 'i', 'l', 'e', 0, 0, 1, 5, 42, 0,
                           0, 0, 3, 0, 'N', 'e', 'w', 'n', 0, 0, 0, 8, 0,  4};
    for (size_t size = 2; size < sizeof bar; ++size)
        assert(!blood_ui_ask(host, 1, 22, bar, size));
    assert(blood_ui_ask(host, 1, 22, bar, sizeof bar));
    HHOOK hook = SetWindowsHookExW(WH_CALLWNDPROC, menu_hook, NULL, GetCurrentThreadId());
    assert(hook);
    PostMessageW(hwnd, WM_KEYDOWN, VK_ESCAPE, 1);
    SendMessageW(hwnd, WM_KEYDOWN, VK_F10, 1);
    PostMessageW(hwnd, WM_KEYDOWN, VK_ESCAPE, 1);
    SendMessageW(hwnd, WM_SYSCOMMAND, SC_KEYMENU, 'f');
    UnhookWindowsHookEx(hook);
    assert(opened == 2);
    test_provider(host);
    extern void blood_ui_stop_clock(uint64_t);
    blood_ui_stop_clock(123456789);
    assert(blood_ui_post_event(host, UI_INBOX_EV_MENU, 0, 0, 0));
    SendMessageW(hwnd, WM_THEMECHANGED, 0, 0);
    SendMessageW(hwnd, WM_CHAR, 0x00e9, 1);
    SendMessageW(hwnd, WM_KEYDOWN, VK_APPS, 1);
    SendMessageW(hwnd, WM_MOUSEMOVE, 0, MAKELPARAM(120, 200));
    HostEvent ev[32];
    int n = blood_ui_poll(host, 0, ev, 32);
    blood_ui_stop_clock(0);
    int timed = 0;
    int presses = 0;
    bool typed = false, moved = false, refreshed = false, asked_for_menu = false;
    for (int i = 0; i < n; i++) {
        if (ev[i].t_ns == 123456789 && (ev[i].kind == UI_INBOX_EV_MENU || ev[i].kind == UI_INBOX_EV_TEXT))
            ++timed;
        if (ev[i].kind == UI_EV_LOOK)
            refreshed = true;
        if (ev[i].kind == UI_EV_A11Y_ACTION && ev[i].mods == UI_A11Y_ACT_PRESS && ev[i].a == 42)
            ++presses;
        if (ev[i].kind == 8 && ev[i].b == 0xe9)
            typed = true;
        if (ev[i].kind == UI_INBOX_EV_KEY && ev[i].a == UI_KEY_F10 && ev[i].mods == UI_MOD_SHIFT)
            asked_for_menu = true;
        if (ev[i].kind == 3)
            moved = true;
    }
    assert(timed == 2);
    assert(presses == 3); // Invoke, Select and Expand. No press for a no-op, disabled or stale item.
    assert(typed && moved && refreshed && asked_for_menu);
    test_layout_text(host, hwnd);
    test_key_layout(host);

    // Runner.rest pumps once for all windows. Each window drains its own events later.
    for (int live = 0; live < 2; ++live) {
        assert(PostMessageW(hwnd, WM_CHAR, 'k', 1));
        if (live)
            assert(!blood_ui_poll_live(host, 0, NULL, 0, NULL, 0));
        else
            assert(!blood_ui_poll(host, 0, ev, 0));
        n = blood_ui_drain(host, ev, ARRAYSIZE(ev));
        int keys = 0;
        for (int i = 0; i < n; ++i)
            if (ev[i].kind == UI_INBOX_EV_TEXT && ev[i].b == 'k') ++keys;
        assert(keys == 1);
    }

    test_alert(host, hwnd);
    test_places();
    test_panel_parts();
    test_panel_drag();
    test_clear_panel();
    test_panel_scale();
    test_surfaces();
    test_ticks(host);
    test_menu_places();
    test_pictures(host);
    test_copies(host);

    // The app goes on without a window, and what is posted to it wakes it.
    uint64_t app = blood_ui_app_open(0);
    assert(app && app != host && blood_ui_app_open(0) == app);
    // A worker wakes both hosts but only the window pumps. Once both have drained,
    // the next quiet turn must be able to sleep again. Allow incidental system messages.
    blood_windows_wake();
    ULONGLONG start = GetTickCount64();
    for (int i = 0; i < 64 && GetTickCount64() - start < 32; ++i) {
        blood_ui_poll(host, 50, NULL, 0);
        blood_ui_drain(host, ev, ARRAYSIZE(ev));
        blood_ui_drain(app, ev, ARRAYSIZE(ev));
    }
    assert(GetTickCount64() - start >= 32);
    blood_ui_close(host);
    while (blood_ui_poll(app, 1, ev, 32)) {}
    assert(blood_ui_post_event(app, UI_EV_REOPEN, 0, 0, 0));
    assert(blood_ui_poll(app, 1000, ev, 32) == 1 && ev[0].kind == UI_EV_REOPEN);
    assert(!blood_ui_poll(app, 1, ev, 32));
    test_app(app, bar, sizeof bar);
    blood_ui_close(app);
    assert(!blood_ui_post_event(app, UI_EV_REOPEN, 0, 0, 0));
    uint64_t other = blood_ui_app_open(UI_APP_HEADLESS);
    assert(other && blood_ui_app_set_item(other, 1, bar, sizeof bar));
    blood_ui_close(other);
}

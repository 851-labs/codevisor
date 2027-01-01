// ui.engine.alert_wire uses one-based replies. Windows reserves low IDs for common buttons.
#include <commctrl.h>
#pragma comment(linker, "/manifestdependency:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"")

// One without a window of ours opens in front all the same, and with the icon of the app.
static HRESULT CALLBACK alert_opened(HWND hwnd, UINT what, WPARAM wp, LPARAM lp, LONG_PTR alone) {
    (void)wp;
    (void)lp;
    if (what != TDN_CREATED || !alone) return S_OK;
    const HICON icon = LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON, 0, 0, LR_DEFAULTSIZE | LR_SHARED);
    SendMessageW(hwnd, WM_SETICON, ICON_BIG, (LPARAM)icon);
    SetForegroundWindow(hwnd);
    return S_OK;
}
enum { ALERT_FIRST = 100, ALERT_CHECKED = 0x10000, ALERT_LIMIT = 32 };
static bool ask_alert(WinShell *s, uint32_t token, const uint8_t *bytes, uint64_t n) {
    // The app itself has no window. Its dialog stands alone, in the middle of the screen.
    if (s->headless || !bytes || !n || n > 1024 * 1024) return false;
    Wire wire = {bytes, bytes + n};
    uint32_t critical = take_number(&wire, 1);
    WCHAR *title = take_text(&wire, 4), *message = take_text(&wire, 4), *check = NULL;
    TASKDIALOG_BUTTON buttons[ALERT_LIMIT];
    uint32_t count = 0, cancel = 0, normal = 0, alone = 0;
    bool sent = false;
    while (wire.p && wire.p != wire.end) {
        uint32_t role = take_number(&wire, 1);
        if (role == 8 && !count && !check) {
            check = take_text(&wire, 4);
            continue;
        }
        if (count == ALERT_LIMIT || role > 6 || (role & 3) == 3) goto done;
        WCHAR *label = take_text(&wire, 4);
        if (!label) goto done;
        buttons[count] = (TASKDIALOG_BUTTON){ALERT_FIRST + (int)count, label};
        ++count;
        if ((role & 3) == 1) cancel = count;
        if ((role & 3) == 0 && !normal) normal = count;
        if (role & 4) alone = count;
    }
    if (!wire.p || !count || critical > 1) goto done;
    TASKDIALOGCONFIG config = {
        .cbSize = sizeof(config), .hwndParent = s->hwnd, .pszWindowTitle = title,
        .pszMainInstruction = title, .pszContent = message, .pszVerificationText = check,
        .pszMainIcon = critical ? TD_WARNING_ICON : NULL,
        .dwFlags = TDF_POSITION_RELATIVE_TO_WINDOW | TDF_ALLOW_DIALOG_CANCELLATION,
        .pButtons = buttons, .cButtons = count,
        .pfCallback = alert_opened, .lpCallbackData = !s->hwnd,
        .nDefaultButton = buttons[normal ? normal - 1 : cancel ? cancel - 1 : 0].nButtonID,
    };
    int picked = 0;
    BOOL checked = FALSE;
    // Standalone Blood test executables may use the legacy Common Controls assembly.
    HMODULE controls = LoadLibraryW(L"comctl32.dll");
    typedef HRESULT(WINAPI *ShowTask)(const TASKDIALOGCONFIG *, int *, int *, BOOL *);
    ShowTask show = controls ? (ShowTask)GetProcAddress(controls, "TaskDialogIndirect") : NULL;
    HRESULT result = show ? show(&config, &picked, NULL, &checked) : E_NOTIMPL;
    if (controls) FreeLibrary(controls);
    if (SUCCEEDED(result)) {
        uint32_t id = picked == IDCANCEL ? cancel : (uint32_t)(picked - ALERT_FIRST + 1);
        if (id > count) id = 0;
        if (id && id != cancel && id != alone && checked) id |= ALERT_CHECKED;
        sent = answer(s, ANSWER_DIALOG, id, token);
    }
done:
    for (uint32_t i = 0; i < count; ++i) free((void *)buttons[i].pszButtonText);
    free(check);
    free(message);
    free(title);
    return sent;
}

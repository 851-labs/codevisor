// Desktop WinRT notifications. The window only enqueues work and takes results. The toast's own
// activation handler carries its identity, even when several machines use the same chat id.
#include <roapi.h>
#include <windows.ui.notifications.h>
#include <mmsystem.h>
#pragma comment(lib, "runtimeobject.lib")
#pragma comment(lib, "winmm.lib")
typedef __x_ABI_CWindows_CUI_CNotifications_CIToastNotification WinToast;
typedef __x_ABI_CWindows_CUI_CNotifications_CIToastNotifier WinNotifier;
typedef __x_ABI_CWindows_CUI_CNotifications_CIToastNotificationFactory ToastFactory;
typedef __x_ABI_CWindows_CUI_CNotifications_CIToastNotificationManagerStatics ToastManager;
typedef __x_ABI_CWindows_CData_CXml_CDom_CIXmlDocument ToastDocument;
typedef __x_ABI_CWindows_CData_CXml_CDom_CIXmlDocumentIO ToastReader;
typedef __FITypedEventHandler_2_Windows__CUI__CNotifications__CToastNotification_IInspectable ToastClick;
typedef __FITypedEventHandler_2_Windows__CUI__CNotifications__CToastNotification_IInspectableVtbl ToastClickMethods;

enum { TOAST_SHOW = 9, TOAST_HIDE, TOAST_OPEN, TOAST_CLOSED, TOAST_FAILED, TOAST_PLAY, TOAST_SENT };
enum { TOAST_LIMIT = 128 };
typedef struct {
    ToastClick click;
    LONG references;
    uint64_t host, key;
    HWND hwnd;
    WCHAR *title, *body, *sound;
    LONG state;
    WinToast *toast;
    WinNotifier *notifier;
    EventRegistrationToken subscription;
} ToastItem;
enum { TOAST_STARTING, TOAST_ACCEPTED, TOAST_VISIBLE, TOAST_CLICKED, TOAST_REFUSED, TOAST_REMOVED };
static ToastItem *shown_toasts[TOAST_LIMIT];

static ULONG STDMETHODCALLTYPE toast_retain(ToastClick *self) {
    return InterlockedIncrement(&((ToastItem *)self)->references);
}
static ULONG STDMETHODCALLTYPE toast_release(ToastClick *self) {
    ToastItem *item = (ToastItem *)self;
    ULONG refs = InterlockedDecrement(&item->references);
    if (!refs) {
        free(item->title);
        free(item->body);
        free(item->sound);
        free(item);
    }
    return refs;
}
static HRESULT STDMETHODCALLTYPE toast_interface(ToastClick *self, REFIID iid, void **out) {
    static const GUID activated = {0xab54de2d,0x97d9,0x5528,{0xb6,0xad,0x10,0x5a,0xfe,0x15,0x65,0x30}};
    *out = NULL;
    if (!IsEqualIID(iid, &IID_IUnknown) && !IsEqualIID(iid, &activated) && !IsEqualIID(iid, &IID_IAgileObject))
        return E_NOINTERFACE;
    *out = self;
    toast_retain(self);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE toast_clicked(ToastClick *self, WinToast *sender, IInspectable *args) {
    (void)sender;
    (void)args;
    ToastItem *item = (ToastItem *)self;
    if (InterlockedCompareExchange(&item->state, TOAST_CLICKED, TOAST_VISIBLE) == TOAST_VISIBLE ||
        InterlockedCompareExchange(&item->state, TOAST_CLICKED, TOAST_ACCEPTED) == TOAST_ACCEPTED)
        blood_windows_wake();
    return S_OK;
}
static ToastClickMethods toast_methods = {toast_interface, toast_retain, toast_release, toast_clicked};
static HSTRING toast_string(const WCHAR *text) {
    HSTRING result = NULL;
    WindowsCreateString(text, (UINT32)wcslen(text), &result);
    return result;
}
static WCHAR *toast_text(WCHAR *out, const WCHAR *text) {
    for (; *text; ++text) {
        const WCHAR *entity = *text == L'&' ? L"&amp;" : *text == L'<' ? L"&lt;" : *text == L'>' ? L"&gt;" : NULL;
        if (entity) while (*entity) *out++ = *entity++;
        else if (*text >= 32 || *text == 10) *out++ = *text;
    }
    return out;
}
static HRESULT make_toast(ToastItem *item) {
    static const GUID document_id = {0xf7f3a506,0x1e87,0x42d6,{0xbc,0xfb,0xb8,0xc8,0x09,0xfa,0x54,0x94}};
    static const GUID reader_id = {0x6cd0e74e,0xee65,0x4489,{0x9e,0xbf,0xca,0x43,0xe8,0x7b,0xa6,0x37}};
    static const GUID factory_id = {0x04124b20,0x82c6,0x4229,{0xb1,0x09,0xfd,0x9e,0xd4,0x66,0x2b,0x53}};
    static const GUID manager_id = {0x50ac103f,0xd235,0x4598,{0xbb,0xef,0x98,0xfe,0x4d,0x1a,0x3a,0xd4}};
    size_t room = 256 + 5 * (wcslen(item->title) + wcslen(item->body));
    WCHAR *xml = calloc(room, sizeof *xml);
    if (!xml) return E_OUTOFMEMORY;
    wcscpy_s(xml, room, L"<toast><visual><binding template='ToastGeneric'><text>");
    WCHAR *at = toast_text(xml + wcslen(xml), item->title);
    wcscpy_s(at, room - (at - xml), L"</text><text>");
    at = toast_text(at + wcslen(at), item->body);
    wcscpy_s(at, room - (at - xml), L"</text></binding></visual><audio silent='true'/></toast>");
    // The installed launcher sets the same identity on the process and Start shortcut.
    PWSTR identity = NULL;
    HRESULT identified = GetCurrentProcessExplicitAppUserModelID(&identity);
    HSTRING data = toast_string(xml);
    HSTRING app = toast_string(SUCCEEDED(identified) ? identity : L"dev.codevisor.Codevisor");
    if (SUCCEEDED(identified)) CoTaskMemFree(identity);
    HSTRING dom = toast_string(L"Windows.Data.Xml.Dom.XmlDocument");
    HSTRING type = toast_string(L"Windows.UI.Notifications.ToastNotification");
    HSTRING manager = toast_string(L"Windows.UI.Notifications.ToastNotificationManager");
    free(xml);
    IInspectable *instance = NULL;
    ToastDocument *doc = NULL;
    ToastReader *reader = NULL;
    ToastFactory *factory = NULL;
    ToastManager *service = NULL;
    HRESULT hr = RoActivateInstance(dom, &instance);
    if (SUCCEEDED(hr)) hr = instance->lpVtbl->QueryInterface(instance, &document_id, (void **)&doc);
    if (SUCCEEDED(hr)) hr = instance->lpVtbl->QueryInterface(instance, &reader_id, (void **)&reader);
    if (SUCCEEDED(hr)) hr = reader->lpVtbl->LoadXml(reader, data);
    if (SUCCEEDED(hr)) hr = RoGetActivationFactory(type, &factory_id, (void **)&factory);
    if (SUCCEEDED(hr)) hr = factory->lpVtbl->CreateToastNotification(factory, doc, &item->toast);
    if (SUCCEEDED(hr)) hr = RoGetActivationFactory(manager, &manager_id, (void **)&service);
    if (SUCCEEDED(hr)) hr = service->lpVtbl->CreateToastNotifierWithId(service, app, &item->notifier);
    if (SUCCEEDED(hr)) hr = item->toast->lpVtbl->add_Activated(item->toast, &item->click, &item->subscription);
    if (SUCCEEDED(hr)) hr = item->notifier->lpVtbl->Show(item->notifier, item->toast);
    if (service) service->lpVtbl->Release(service);
    if (factory) factory->lpVtbl->Release(factory);
    if (reader) reader->lpVtbl->Release(reader);
    if (doc) doc->lpVtbl->Release(doc);
    if (instance) instance->lpVtbl->Release(instance);
    WindowsDeleteString(dom); WindowsDeleteString(type); WindowsDeleteString(manager);
    WindowsDeleteString(app); WindowsDeleteString(data);
    return hr;
}
#include "caf.inc"
static void toast_sound(const WCHAR *path) {
    if (!path || !*path) return;
    if (!wcscmp(path, L"/System/Library/Sounds/Glass.aiff"))
        PlaySoundW(L"SystemNotification", NULL, SND_ASYNC | SND_ALIAS);
    else if (wcslen(path) > 4 && !_wcsicmp(path + wcslen(path) - 4, L".caf")) {
        FILE *f = NULL;
        _wfopen_s(&f, path, L"rb");
        if (f) { caf_play(f); fclose(f); }
    } else PlaySoundW(path, NULL, SND_ASYNC | SND_FILENAME | SND_NODEFAULT);
}
static void toast_dispose(ToastItem *item) {
    if (item->toast) {
        item->toast->lpVtbl->remove_Activated(item->toast, item->subscription);
        if (item->notifier) item->notifier->lpVtbl->Hide(item->notifier, item->toast);
        item->toast->lpVtbl->Release(item->toast);
    }
    if (item->notifier) item->notifier->lpVtbl->Release(item->notifier);
}
// Windows delivers a click to the multithreaded apartment, which would end with the worker that showed the toast.
static void toast_keep_apartment(void) {
    static volatile LONG kept;
    CO_MTA_USAGE_COOKIE for_good;
    if (!InterlockedExchange(&kept, 1) && FAILED(CoIncrementMTAUsage(&for_good))) InterlockedExchange(&kept, 0);
}
static DWORD WINAPI toast_worker(void *arg) {
    ToastItem *item = arg;
    if (item->title) toast_keep_apartment();
    HRESULT init = RoInitialize(RO_INIT_MULTITHREADED);
    if (!item->title) toast_sound(item->sound);
    else if (InterlockedCompareExchange(&item->state, 0, 0) == TOAST_REMOVED) toast_dispose(item);
    else {
        HRESULT hr = FAILED(init) ? init : make_toast(item);
        if (InterlockedCompareExchange(&item->state, SUCCEEDED(hr) ? TOAST_ACCEPTED : TOAST_REFUSED,
                                       TOAST_STARTING) == TOAST_REMOVED) toast_dispose(item);
        else {
            blood_windows_wake();
            if (SUCCEEDED(hr)) toast_sound(item->sound);
        }
    }
    if (SUCCEEDED(init)) RoUninitialize();
    toast_release(&item->click);
    return 0;
}
static void toast_forget(ToastItem **slot) {
    ToastItem *item = *slot;
    *slot = NULL;
    // A worker still inside Show will do the cleanup itself when the call returns.
    if (InterlockedExchange(&item->state, TOAST_REMOVED) != TOAST_STARTING) {
        if (QueueUserWorkItem(toast_worker, item, WT_EXECUTEDEFAULT)) return;
        toast_dispose(item);
    }
    toast_release(&item->click);
}
static uint64_t toast_request(HWND hwnd, uint64_t host, uint64_t kind, uint64_t key, const uint8_t *bytes, uint64_t n) {
    if (kind == TOAST_SHOW || kind == TOAST_PLAY) {
        if (!n || !bytes || n > 1024 * 1024) return 0;
        unsigned i = 0;
        while (i < TOAST_LIMIT && shown_toasts[i]) ++i;
        if (i == TOAST_LIMIT) return 0;
        ToastItem *item = calloc(1, sizeof *item);
        if (!item) return 0;
        item->click.lpVtbl = &toast_methods;
        item->references = 1;
        item->host = host;
        item->key = key;
        item->hwnd = hwnd;
        if (kind == TOAST_PLAY) {
            item->sound = calloc(n + 1, sizeof(WCHAR));
            if (!item->sound || !tray_text(item->sound, (int)n+1, bytes, n)) { toast_release(&item->click); return 0; }
        } else {
            Wire wire = {bytes, bytes + n};
            item->title = take_text(&wire, 4);
            item->body = take_text(&wire, 4);
            item->sound = take_text(&wire, 4);
            if (!key || !wire.p || wire.p != wire.end) { toast_release(&item->click); return 0; }
            shown_toasts[i] = item;
            toast_retain(&item->click);
        }
        if (QueueUserWorkItem(toast_worker, item, WT_EXECUTEDEFAULT)) return 1;
        if (shown_toasts[i]) toast_forget(&shown_toasts[i]);
        toast_release(&item->click);
        return 0;
    }
    for (unsigned i = 0; i < TOAST_LIMIT; ++i) {
        ToastItem *item = shown_toasts[i];
        if (!item || item->host != host) continue;
        if (kind == TOAST_HIDE && item->key == key) { toast_forget(&shown_toasts[i]); return 1; }
        if (kind == TOAST_SENT && InterlockedCompareExchange(&item->state, TOAST_VISIBLE, TOAST_ACCEPTED) == TOAST_ACCEPTED)
            return item->key;
        LONG state = InterlockedCompareExchange(&item->state, 0, 0);
        if ((kind == TOAST_OPEN && state == TOAST_CLICKED) || (kind == TOAST_FAILED && state == TOAST_REFUSED)) {
            if (state == TOAST_CLICKED) {
                if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
                SetForegroundWindow(hwnd);
            }
            uint64_t result = item->key;
            toast_forget(&shown_toasts[i]);
            return result;
        }
    }
    return 0;
}

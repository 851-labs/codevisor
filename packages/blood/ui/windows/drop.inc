#include <shellapi.h>
#include <wincodec.h>

enum { IMAGE_FILE, TEXT_FILE, FOLDER, OTHER_FILE, WORDS };
enum { LISTED, READY, TOO_LARGE, UNREADABLE };
enum { CLIPBOARD_ITEMS = 1, HOVER_ITEMS, DROPPED_ITEMS };
enum { OVER = 1, LEAVE, LAND, COPY_ONLY = 16 };

static bool append_bytes(FilePaths *out, const void *src, size_t n) {
    if (n > SIZE_MAX - out->size)
        return false;
    size_t size = out->size + n;
    if (size > out->capacity) {
        size_t cap = size < SIZE_MAX / 2 ? size * 2 : size;
        void *next = realloc(out->data, cap);
        if (!next)
            return false;
        out->data = next;
        out->capacity = cap;
    }
    if (n)
        memcpy(out->data + out->size, src, n);
    out->size = size;
    return true;
}

static void clear_items(FilePaths *out) {
    free(out->data);
    *out = (FilePaths){0};
}

static bool words(FilePaths *out, const uint8_t *utf8, uint64_t n, bool read) {
    if (!n || !utf8)
        return false;
    ParcelHead h = {.kind = WORDS,
                    .state = !read         ? LISTED
                             : n > 4194304 ? TOO_LARGE
                                           : READY,
                    .bytes = (uint32_t)(n > UINT32_MAX ? UINT32_MAX : n)};
    uint32_t size = h.state == READY ? h.bytes : 0, zero = 0;
    return append_bytes(out, &h, sizeof h) && append_bytes(out, &size, 4) && append_bytes(out, utf8, size) &&
           append_bytes(out, &zero, 4);
}

static void image_info(const WCHAR *path, ParcelHead *h) {
    h->state = UNREADABLE;
    IWICImagingFactory *factory = NULL;
    if (FAILED(CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory,
                                (void **)&factory)))
        return;
    IWICBitmapDecoder *decoder = NULL;
    if (SUCCEEDED(IWICImagingFactory_CreateDecoderFromFilename(factory, path, NULL, GENERIC_READ,
                                                               WICDecodeMetadataCacheOnDemand, &decoder))) {
        IWICBitmapFrameDecode *frame = NULL;
        if (SUCCEEDED(IWICBitmapDecoder_GetFrame(decoder, 0, &frame))) {
            if (SUCCEEDED(IWICBitmapFrameDecode_GetSize(frame, &h->width, &h->height)))
                h->state = h->width > 16384 || h->height > 16384 ? TOO_LARGE : READY;
            IWICBitmapFrameDecode_Release(frame);
        }
        IWICBitmapDecoder_Release(decoder);
    }
    IWICImagingFactory_Release(factory);
}

static ParcelHead describe_file(const WCHAR *path, const WCHAR *name, bool read) {
    ParcelHead h = {.kind = OTHER_FILE, .state = read ? UNREADABLE : LISTED};
    const WCHAR *ext = wcsrchr(name, '.');
    if (ext) {
        static const WCHAR *const images[] = {L".png",  L".jpg", L".jpeg", L".bmp",
                                              L".webp", L".gif", L".tiff", L".heic"};
        static const WCHAR *const texts[] = {L".txt", L".md", L".csv", L".json", L".blood", L".log", L".xml", L".html"};
        for (size_t i = 0; i < ARRAYSIZE(images); i++)
            if (!_wcsicmp(images[i], ext))
                h.kind = IMAGE_FILE;
        for (size_t i = 0; i < ARRAYSIZE(texts); i++)
            if (!_wcsicmp(texts[i], ext))
                h.kind = TEXT_FILE;
    }
    WIN32_FILE_ATTRIBUTE_DATA info;
    if (!GetFileAttributesExW(path, GetFileExInfoStandard, &info))
        return h;
    if (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)
        return (ParcelHead){.kind = FOLDER, .state = read ? READY : LISTED};
    h.bytes = info.nFileSizeHigh ? UINT32_MAX : info.nFileSizeLow;
    if (!read || info.dwFileAttributes &
                     (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN))
        return h;
    h.state = READY;
    if (h.kind == IMAGE_FILE) {
        if (h.bytes > 64 * 1024 * 1024)
            h.state = TOO_LARGE;
        else
            image_info(path, &h);
    } else if (h.kind == TEXT_FILE && h.bytes > 65536)
        h.state = TOO_LARGE;
    return h;
}

static bool file_items(FilePaths *out, const uint8_t *paths, size_t len, bool read) {
    if (!paths || !len)
        return false;
    Wire w = {paths, paths + len};
    for (unsigned i = 0; i < 64 && w.p < w.end; i++) {
        WCHAR *path = take_text(&w, 4);
        if (!path)
            return false;
        size_t size = wcslen(path);
        if (size < 3 ||
            !((path[1] == ':' && (path[2] == '\\' || path[2] == '/')) || (path[0] == '\\' && path[1] == '\\'))) {
            free(path);
            continue;
        }
        const WCHAR *name = path;
        for (WCHAR *p = path; *p; p++)
            if ((*p == '/' || *p == '\\') && p[1])
                name = p + 1;
        ParcelHead h = describe_file(path, name, read);
        WCHAR *source = malloc((size + 6) * sizeof(WCHAR));
        if (source) {
            memcpy(source, L"file:", 5 * sizeof(WCHAR));
            memcpy(source + 5, path, (size + 1) * sizeof(WCHAR));
        }
        bool ok = source && append_bytes(out, &h, sizeof h) && add_path(out, source) && add_path(out, name);
        free(source);
        free(path);
        if (!ok)
            return false;
    }
    return out->size > 0;
}

static bool collect_paths(HDROP drop, FilePaths *paths) {
    UINT count = DragQueryFileW(drop, 0xffffffff, NULL, 0);
    for (UINT i = 0; i < count && i < 64; i++) {
        UINT n = DragQueryFileW(drop, i, NULL, 0);
        if (!n || n > 32767)
            return false;
        WCHAR *path = calloc(n + 1, sizeof(WCHAR));
        bool ok = path && DragQueryFileW(drop, i, path, n + 1) == n && add_path(paths, path);
        free(path);
        if (!ok)
            return false;
    }
    return count > 0;
}

static uint64_t copy_items(FilePaths *items, uint8_t *out, uint64_t cap) {
    if (items->size && out && cap >= items->size)
        memcpy(out, items->data, items->size);
    return items->size;
}

uint64_t blood_ui_look_at(const uint8_t *paths, uint64_t len, uint8_t *out, uint64_t cap) {
    FilePaths items = {0};
    size_t n = file_items(&items, paths, len, true) ? copy_items(&items, out, cap) : 0;
    clear_items(&items);
    return n;
}

static bool read_board(WinShell *s, FilePaths *out) {
    if (private_text)
        return words(out, private_text, private_len, true);
    if (!s->hwnd || !win_open_clipboard(s->hwnd))
        return false;
    HDROP files = GetClipboardData(CF_HDROP);
    FilePaths paths = {0};
    bool ok = files && collect_paths(files, &paths);
    CloseClipboard();
    if (ok)
        ok = file_items(out, paths.data, paths.size, true);
    clear_items(&paths);
    if (files)
        return ok;
    uint64_t size = ui_win_clipboard_get_utf8(s->self_handle, NULL, 0);
    if (!size || size > 4194304)
        return false;
    uint8_t *text = malloc(size);
    ok = text && ui_win_clipboard_get_utf8(s->self_handle, text, size) == size && words(out, text, size, true);
    free(text);
    return ok;
}

uint64_t blood_ui_parcels(uint64_t host, uint64_t from, uint8_t *out, uint64_t cap) {
    BORROW_SHELL(s, host);
    if (!s)
        return 0;
    if (from == HOVER_ITEMS)
        return copy_items(&s->hover_items, out, cap);
    if (from == DROPPED_ITEMS)
        return copy_items(&s->dropped_items, out, cap);
    if (from != CLIPBOARD_ITEMS)
        return 0;
    if (!cap) {
        clear_items(&s->clipboard_items);
        if (!read_board(s, &s->clipboard_items))
            clear_items(&s->clipboard_items);
    }
    return copy_items(&s->clipboard_items, out, cap);
}

// An external source keeps ownership. Never tell Explorer to delete the originals.
typedef struct {
    IDropTarget target;
    LONG refs;
    uint64_t host;
} DropTarget;

static ULONG STDMETHODCALLTYPE target_add(IDropTarget *self) {
    return InterlockedIncrement(&((DropTarget *)self)->refs);
}
static ULONG STDMETHODCALLTYPE target_release(IDropTarget *self) {
    LONG refs = InterlockedDecrement(&((DropTarget *)self)->refs);
    if (!refs)
        free(self);
    return refs;
}
static HRESULT STDMETHODCALLTYPE target_query(IDropTarget *self, REFIID iid, void **out) {
    if (!out)
        return E_POINTER;
    *out = NULL;
    if (!IsEqualIID(iid, &IID_IUnknown) && !IsEqualIID(iid, &IID_IDropTarget))
        return E_NOINTERFACE;
    *out = self;
    target_add(self);
    return S_OK;
}

static bool data_items(IDataObject *data, FilePaths *items, bool read) {
    FORMATETC fmt = {CF_HDROP, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium = {0};
    if (SUCCEEDED(IDataObject_GetData(data, &fmt, &medium))) {
        FilePaths paths = {0};
        bool ok = collect_paths(medium.hGlobal, &paths);
        ReleaseStgMedium(&medium);
        if (ok)
            ok = file_items(items, paths.data, paths.size, read);
        clear_items(&paths);
        return ok;
    }
    fmt.cfFormat = CF_UNICODETEXT;
    if (FAILED(IDataObject_GetData(data, &fmt, &medium)))
        return false;
    size_t max = GlobalSize(medium.hGlobal) / sizeof(WCHAR);
    const WCHAR *str = GlobalLock(medium.hGlobal);
    bool ok = false;
    if (str) {
        size_t n = wcsnlen(str, max);
        if (n && n < max && n <= 4194304) {
            int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, str, n, NULL, 0, NULL, NULL);
            uint8_t *text = bytes > 0 ? malloc(bytes) : NULL;
            ok = text &&
                 WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, str, n, (char *)text, bytes, NULL, NULL) == bytes &&
                 words(items, text, bytes, read);
            free(text);
        }
        GlobalUnlock(medium.hGlobal);
    }
    ReleaseStgMedium(&medium);
    return ok;
}

static bool drop_event(WinShell *s, unsigned phase, DWORD keys, POINTL pos) {
    POINT pt = {pos.x, pos.y};
    ScreenToClient(s->hwnd, &pt);
    float scale = 16.f / effective_scale(s);
    return push_event_shell(s, (HostEvent){.kind = UI_EV_DROP,
                                           .mods = phase | COPY_ONLY | ((keys & MK_CONTROL) ? 64 : 0),
                                           .a = lroundf(pt.x * scale),
                                           .b = lroundf(pt.y * scale),
                                           .t_ns = mono_ns()});
}

static HRESULT STDMETHODCALLTYPE target_over(IDropTarget *self, DWORD keys, POINTL pt, DWORD *effect) {
    BORROW_SHELL(s, ((DropTarget *)self)->host);
    if (!s || !s->hover_items.size || !drop_event(s, OVER, keys, pt) || s->drop_reply == REJECT_DROP)
        *effect = DROPEFFECT_NONE;
    else
        *effect &= DROPEFFECT_COPY;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE target_enter(IDropTarget *self, IDataObject *data, DWORD keys, POINTL pt,
                                              DWORD *effect) {
    BORROW_SHELL(s, ((DropTarget *)self)->host);
    if (!s) {
        *effect = 0;
        return S_OK;
    }
    s->drop_reply = ASK_DROP;
    clear_items(&s->hover_items);
    if (!data_items(data, &s->hover_items, false))
        clear_items(&s->hover_items);
    return target_over(self, keys, pt, effect);
}
static HRESULT STDMETHODCALLTYPE target_leave(IDropTarget *self) {
    BORROW_SHELL(s, ((DropTarget *)self)->host);
    if (s)
        drop_event(s, LEAVE, 0, (POINTL){0});
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE target_drop(IDropTarget *self, IDataObject *data, DWORD keys, POINTL pt,
                                             DWORD *effect) {
    BORROW_SHELL(s, ((DropTarget *)self)->host);
    DWORD offered = *effect;
    *effect = DROPEFFECT_NONE;
    if (!s)
        return S_OK;
    clear_items(&s->dropped_items);
    if ((offered & DROPEFFECT_COPY) && s->drop_reply == ACCEPT_DROP && data_items(data, &s->dropped_items, true) &&
        drop_event(s, LAND, keys, pt))
        *effect = DROPEFFECT_COPY;
    else
        target_leave(self);
    return S_OK;
}

IDropTarget *ui_win_drop_target(uint64_t host) {
    static IDropTargetVtbl methods = {target_query, target_add,   target_release, target_enter,
                                      target_over,  target_leave, target_drop};
    DropTarget *target = calloc(1, sizeof *target);
    if (!target)
        return NULL;
    target->target.lpVtbl = &methods;
    target->host = host;
    target->refs = 1;
    return &target->target;
}

static void register_target(WinShell *s) {
    IDropTarget *target = ui_win_drop_target(s->self_handle);
    if (!target)
        return;
    RegisterDragDrop(s->hwnd, target);
    IDropTarget_Release(target);
}

uint64_t blood_ui_answer_drop(uint64_t host, uint64_t takes) {
    BORROW_SHELL(s, host);
    if (!s)
        return 0;
    s->drop_reply = takes ? ACCEPT_DROP : REJECT_DROP;
    return 1;
}

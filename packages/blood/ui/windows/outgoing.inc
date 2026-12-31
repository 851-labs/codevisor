#include <shlobj.h>

// Drag sources only offer copies. A recipient cannot ask us to delete a file.
typedef struct {
    IDropSource source;
    LONG refs;
} CopySource;
static ULONG STDMETHODCALLTYPE source_add(IDropSource *self) {
    return InterlockedIncrement(&((CopySource *)self)->refs);
}
static ULONG STDMETHODCALLTYPE source_release(IDropSource *self) {
    LONG count = InterlockedDecrement(&((CopySource *)self)->refs);
    if (!count)
        free(self);
    return count;
}
static HRESULT STDMETHODCALLTYPE source_query(IDropSource *self, REFIID iid, void **out) {
    if (!out)
        return E_POINTER;
    *out = NULL;
    if (!IsEqualIID(iid, &IID_IUnknown) && !IsEqualIID(iid, &IID_IDropSource))
        return E_NOINTERFACE;
    *out = self;
    source_add(self);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE source_continue(IDropSource *self, BOOL escape, DWORD keys) {
    if (escape || keys & MK_RBUTTON)
        return DRAGDROP_S_CANCEL;
    return keys & MK_LBUTTON ? S_OK : DRAGDROP_S_DROP;
}
static HRESULT STDMETHODCALLTYPE source_feedback(IDropSource *self, DWORD effect) {
    return DRAGDROP_S_USEDEFAULTCURSORS;
}

static IDataObject *data_for_copy(CLIPFORMAT format, const void *bytes, size_t n) {
    IDataObject *data = NULL;
    if (FAILED(SHCreateDataObject(NULL, 0, NULL, NULL, &IID_IDataObject, (void **)&data)))
        return NULL;
    FORMATETC fmt = {format, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium = {.tymed = TYMED_HGLOBAL, .hGlobal = GlobalAlloc(GHND, n)};
    void *buf = medium.hGlobal ? GlobalLock(medium.hGlobal) : NULL;
    if (buf) {
        memcpy(buf, bytes, n);
        GlobalUnlock(medium.hGlobal);
        if (SUCCEEDED(IDataObject_SetData(data, &fmt, &medium, TRUE)))
            return data;
    }
    if (medium.hGlobal)
        GlobalFree(medium.hGlobal);
    IDataObject_Release(data);
    return NULL;
}

static HRESULT drag_copy(IDataObject *data) {
    static IDropSourceVtbl methods = {source_query, source_add, source_release, source_continue, source_feedback};
    CopySource *src = calloc(1, sizeof *src);
    if (!src)
        return E_OUTOFMEMORY;
    src->source.lpVtbl = &methods;
    src->refs = 1;
    DWORD effect = 0;
    HRESULT result = DoDragDrop(data, &src->source, DROPEFFECT_COPY, &effect);
    source_release(&src->source);
    return result;
}

IDataObject *ui_win_file_data(const uint8_t *bytes, uint64_t len) {
    if (!bytes || len < 4 || len > INT_MAX)
        return NULL;
    Wire w = {bytes, bytes + len};
    uint32_t count = take_number(&w, 4);
    if (!count || count > len / sizeof(LentFile))
        return NULL;
    DROPFILES head = {.pFiles = sizeof head, .fWide = TRUE};
    FilePaths list = {0};
    if (!append_bytes(&list, &head, sizeof head))
        return NULL;
    IDataObject *data = NULL;
    for (uint32_t i = 0; i < count; i++) {
        if (w.end - w.p < sizeof(LentFile))
            goto done;
        w.p += offsetof(LentFile, path_bytes);
        WCHAR *path = take_text(&w, 4);
        if (!path)
            goto done;
        for (WCHAR *p = path; *p; p++)
            if (*p == '/')
                *p = '\\';
        bool absolute = (path[0] && path[1] == ':' && path[2] == '\\') || (path[0] == '\\' && path[1] == '\\');
        bool ok = absolute && append_bytes(&list, path, (wcslen(path) + 1) * sizeof(WCHAR));
        free(path);
        if (!ok)
            goto done;
    }
    if (w.p == w.end && append_bytes(&list, L"", sizeof(WCHAR)))
        data = data_for_copy(CF_HDROP, list.data, list.size);
done:
    clear_items(&list);
    return data;
}

uint64_t blood_ui_lend_files(uint64_t host, uint64_t movable, const uint8_t *bytes, uint64_t len) {
    BORROW_SHELL(s, host);
    if (!s || !s->hwnd || !s->com_init || s->lend_result || !(GetKeyState(VK_LBUTTON) & 0x8000))
        return 0;
    IDataObject *data = ui_win_file_data(bytes, len);
    if (!data)
        return 0;
    HRESULT result = drag_copy(data);
    IDataObject_Release(data);
    if (FAILED(result))
        return 0;
    uint64_t ticket = ++s->lend_sequence;
    s->lend_result = (ticket << 8) | (result == DRAGDROP_S_DROP ? 1 : 0);
    signal_wake_post_hwnd(s);
    return ticket;
}

uint64_t blood_ui_lent(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s)
        return 0;
    uint64_t result = s->lend_result;
    s->lend_result = 0;
    return result;
}

uint64_t blood_ui_send_parcel(uint64_t host, float x, float y, float width, float height, float radius,
                              const uint8_t *bytes, uint64_t n) {
    BORROW_SHELL(s, host);
    if (!s || !bytes || n < sizeof(CarriedHead) + 8 || n > INT_MAX)
        return 0;
    CarriedHead head;
    memcpy(&head, bytes, sizeof head);
    if (head.kind != WORDS)
        return 0;
    Wire wire = {bytes + sizeof head, bytes + n};
    const uint8_t *start = wire.p;
    WCHAR *text = take_text(&wire, 4);
    if (!text)
        return 0;
    size_t len = wire.p - start - 4;
    free(take_text(&wire, 4));
    uint32_t lines = wire.p == wire.end ? 0 : take_number(&wire, 4);
    bool ok = false;
    if (wire.p && wire.end - wire.p == lines * sizeof(DraggedLine)) {
        if (radius < 0)
            ok = ui_win_clipboard_set_utf8(host, start + 4, len);
        else if (s->hwnd && s->com_init && (GetKeyState(VK_LBUTTON) & 0x8000)) {
            IDataObject *data = data_for_copy(CF_UNICODETEXT, text, (wcslen(text) + 1) * sizeof(WCHAR));
            if (data) {
                ok = drag_copy(data) == DRAGDROP_S_DROP;
                IDataObject_Release(data);
            }
        }
    }
    free(text);
    return ok;
}

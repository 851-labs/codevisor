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

static IDataObject *new_data(void) {
    IDataObject *data = NULL;
    return SUCCEEDED(SHCreateDataObject(NULL, 0, NULL, NULL, &IID_IDataObject, (void **)&data)) ? data : NULL;
}
static bool add_data(IDataObject *data, CLIPFORMAT format, const void *bytes, size_t n) {
    FORMATETC fmt = {format, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium = {.tymed = TYMED_HGLOBAL, .hGlobal = bytes ? GlobalAlloc(GHND, n) : NULL};
    void *buf = medium.hGlobal ? GlobalLock(medium.hGlobal) : NULL;
    if (buf) {
        memcpy(buf, bytes, n);
        GlobalUnlock(medium.hGlobal);
        if (SUCCEEDED(IDataObject_SetData(data, &fmt, &medium, TRUE)))
            return true;
    }
    if (medium.hGlobal)
        GlobalFree(medium.hGlobal);
    return false;
}
static IDataObject *data_for_copy(CLIPFORMAT format, const void *bytes, size_t n) {
    IDataObject *data = new_data();
    if (data && !add_data(data, format, bytes, n)) {
        IDataObject_Release(data);
        data = NULL;
    }
    return data;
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

// ---- A file or a picture

static bool add_one_file(IDataObject *data, const WCHAR *path) {
    const DROPFILES head = {.pFiles = sizeof head, .fWide = TRUE};
    FilePaths list = {0};
    const bool ok = append_bytes(&list, &head, sizeof head) && append_bytes(&list, path, (wcslen(path) + 1) * sizeof *path) &&
                    append_bytes(&list, L"", sizeof(WCHAR)) && add_data(data, CF_HDROP, list.data, list.size);
    clear_items(&list);
    return ok;
}
static uint8_t *bytes_of_file(const WCHAR *path, size_t most, size_t *size) {
    const HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
    LARGE_INTEGER n = {0};
    DWORD got = 0;
    uint8_t *out = file != INVALID_HANDLE_VALUE && GetFileSizeEx(file, &n) && n.QuadPart > 0 && (uint64_t)n.QuadPart <= most ? malloc((size_t)n.QuadPart) : NULL;
    if (out && (!ReadFile(file, out, (DWORD)n.QuadPart, &got, NULL) || got != n.QuadPart)) {
        free(out);
        out = NULL;
    }
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    *size = got;
    return out;
}
// For apps that take pictures and no files. `bytes` are those of the picture as it is stored.
static void add_pixels(IDataObject *data, const char *source, const uint8_t *bytes, size_t n) {
    size_t size = 0;
    if (bytes && is_png(bytes, n)) add_data(data, format_named(L"PNG"), bytes, n);
    uint8_t *bitmap = picture_bitmap(source, &size);
    if (bitmap) add_data(data, CF_DIB, bitmap, size);
    free(bitmap);
}
static bool add_stored(IDataObject *data, const char *source, const WCHAR *name, bool is_picture, bool drags) {
    WCHAR path[2048];
    if (strncmp(source, "file:", 5) || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, source + 5, -1, path, ARRAYSIZE(path))) return false;
    for (WCHAR *c = path; *c; c++) if (*c == L'/') *c = L'\\';
    if (GetFileAttributesW(path) == INVALID_FILE_ATTRIBUTES || !add_one_file(data, path)) return false;
    if (!is_picture || drags) return true;
    size_t n;
    uint8_t *bytes = bytes_of_file(path, IMAGE_BYTES, &n);
    add_pixels(data, source, bytes, n);
    free(bytes);
    const WCHAR *called = *name ? name : L"Image.png";
    return add_data(data, format_named(NAME_FORMAT), called, (wcslen(called) + 1) * sizeof *called);
}
// It has no file. One that is dragged becomes a PNG where it is dropped.
static bool add_held(IDataObject *data, const char *source, const WCHAR *name, bool drags) {
    size_t n = 0;
    uint8_t *bytes = picture_held(picture_id(source), &n);
    if (!bytes) return false;
    bool ok = true;
    if (!drags) add_pixels(data, source, bytes, n);
    else {
        size_t size = n;
        uint8_t *png = is_png(bytes, n) ? bytes : picture_png(source, &size);
        WCHAR file[128], path[MAX_PATH];
        wcsncpy_s(file, ARRAYSIZE(file) - 4, *name ? name : L"Image", _TRUNCATE);
        WCHAR *ending = wcsrchr(file, L'.');
        if (ending && ending != file && describe_file(NULL, NULL, file, false).kind == IMAGE_FILE) *ending = 0;
        wcscat_s(file, ARRAYSIZE(file), L".png");
        ok = png && write_own_file(path, file, png, size) && add_one_file(data, path);
        if (png != bytes) free(png);
    }
    free(bytes);
    return ok;
}
static IDataObject *data_of_parcel(const uint8_t *wire, uint64_t n, bool drags) {
    CarriedHead head;
    if (!wire || n < sizeof head + 8 || n > INT_MAX) return NULL;
    memcpy(&head, wire, sizeof head);
    Wire w = {wire + sizeof head, wire + n};
    WCHAR *source = take_text(&w, 4), *name = take_text(&w, 4);
    char *from = source ? utf8_of(source) : NULL;
    IDataObject *data = from && name ? new_data() : NULL;
    bool ok = data && (picture_id(from) ? add_held(data, from, name, drags) : add_stored(data, from, name, head.kind == IMAGE_FILE, drags));
    // A picture of the app that is no file can go only to another place in it.
    if (data && drags && head.kind == IMAGE_FILE) {
        const uint32_t program = GetCurrentProcessId();
        FilePaths own = {0};
        ok = append_bytes(&own, &program, 4) && append_bytes(&own, wire, n) && add_data(data, format_named(OWN_FORMAT), own.data, own.size);
        clear_items(&own);
    }
    if (data && !ok) {
        IDataObject_Release(data);
        data = NULL;
    }
    free(from);
    free(source);
    free(name);
    return data;
}

// ---- Out of the window

static void put_on_private_board(IDataObject *data);
// It stays there after the app has ended.
static bool put_on_board(WinShell *s, IDataObject *data) {
    if (private_board) {
        put_on_private_board(data);
        return true;
    }
    if (!s->hwnd || !s->com_init) return false;
    HRESULT put = OleSetClipboard(data);
    for (DWORD wait = 1; FAILED(put) && wait <= 16; wait *= 2) {
        Sleep(wait);
        put = OleSetClipboard(data);
    }
    return SUCCEEDED(put) && SUCCEEDED(OleFlushClipboard());
}
static bool send_data(WinShell *s, IDataObject *data, bool drags) {
    if (!data) return false;
    // A test moves it with blood_ui_drag_private.
    bool ok = (!drags || private_board) && put_on_board(s, data);
    if (drags && !private_board && s->hwnd && s->com_init && GetKeyState(VK_LBUTTON) & 0x8000) {
        s->is_lending = true;
        ok = drag_copy(data) == DRAGDROP_S_DROP;
        s->is_lending = false;
    }
    IDataObject_Release(data);
    return ok;
}
uint64_t blood_ui_copy_files(uint64_t host, const uint8_t *bytes, uint64_t len) {
    BORROW_SHELL(s, host);
    return s && send_data(s, ui_win_file_data(bytes, len), false);
}
uint64_t blood_ui_send_parcel(uint64_t host, float x, float y, float width, float height, float radius, const uint8_t *bytes, uint64_t n) {
    BORROW_SHELL(s, host);
    if (!s || !bytes || n < sizeof(CarriedHead) + 8 || n > INT_MAX) return 0;
    const bool drags = radius >= 0;
    CarriedHead head;
    memcpy(&head, bytes, sizeof head);
    if (head.kind != WORDS) return send_data(s, data_of_parcel(bytes, n, drags), drags);
    Wire wire = {bytes + sizeof head, bytes + n};
    const uint8_t *start = wire.p;
    WCHAR *text = take_text(&wire, 4);
    if (!text) return 0;
    const size_t len = wire.p - start - 4;
    free(take_text(&wire, 4));
    const uint32_t lines = wire.p == wire.end ? 0 : take_number(&wire, 4);
    bool ok = false;
    if (wire.p && wire.end - wire.p == lines * sizeof(DraggedLine))
        ok = drags ? send_data(s, data_for_copy(CF_UNICODETEXT, text, (wcslen(text) + 1) * sizeof *text), true) : ui_win_clipboard_set_utf8(host, start + 4, len);
    free(text);
    return ok;
}

// ---- Keeping a picture that came without a file

uint64_t blood_ui_release_parcel(uint64_t id) { return picture_release(id); }
// As it came, or as a PNG if `path` ends so.
uint64_t blood_ui_save_parcel(uint64_t id, const uint8_t *path, uint64_t len) {
    WCHAR to[2048], next[2080];
    const int n = path && len && len < ARRAYSIZE(to) ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path, (int)len, to, ARRAYSIZE(to) - 1) : 0;
    size_t size = 0;
    uint8_t *bytes = n > 0 ? picture_held(id, &size) : NULL;
    if (!bytes) return 0;
    to[n] = 0;
    for (WCHAR *c = to; *c; c++) if (*c == L'/') *c = L'\\';
    const WCHAR *ending = wcsrchr(to, L'.');
    if (ending && !_wcsicmp(ending, L".png") && !is_png(bytes, size)) {
        char source[32];
        (void)snprintf(source, sizeof source, "held:%llu", (unsigned long long)id);
        free(bytes);
        bytes = picture_png(source, &size);
    }
    WCHAR *slash = bytes ? wcsrchr(to, L'\\') : NULL;
    if (slash) {
        *slash = 0;
        SHCreateDirectoryExW(NULL, to, NULL);
        *slash = L'\\';
    }
    swprintf_s(next, ARRAYSIZE(next), L"%ls.%lu.part", to, GetCurrentProcessId());
    const HANDLE file = bytes ? CreateFileW(next, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL) : INVALID_HANDLE_VALUE;
    DWORD written = 0;
    bool ok = file != INVALID_HANDLE_VALUE && WriteFile(file, bytes, (DWORD)size, &written, NULL) && written == size;
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    ok = ok && MoveFileExW(next, to, MOVEFILE_REPLACE_EXISTING);
    if (!ok && file != INVALID_HANDLE_VALUE) DeleteFileW(next);
    free(bytes);
    return ok;
}

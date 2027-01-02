// What another app gives us, on the clipboard or in a drag. Both come as an IDataObject. Included by drop.inc.
//
// Files come first, then text, then a picture: other text comes with a picture of itself, and a browser gives the address
// of a picture along with it. What has no file gets a number (pictures_win.h), or a file of its own until the app ends.
typedef enum { GIVEN_LISTED, GIVEN_DROPPED, GIVEN_PASTED } Given;
enum { MOST_GIVEN = 64, GIVEN_BYTES = 256 * 1024 * 1024 };

static CLIPFORMAT format_named(const WCHAR *name) { return (CLIPFORMAT)RegisterClipboardFormatW(name); }
// Beside a copied picture that we keep under another name: what it is called.
#define NAME_FORMAT L"Codevisor picture name"
// Beside what this very program drags: its number, and the parcel as the app gave it.
#define OWN_FORMAT L"Codevisor parcel"

static bool has_format(IDataObject *data, CLIPFORMAT format) {
    FORMATETC wanted = {format, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL | TYMED_ISTREAM};
    return format && IDataObject_QueryGetData(data, &wanted) == S_OK;
}
static uint8_t *bytes_of_stream(IStream *from, size_t *size) {
    STATSTG about;
    LARGE_INTEGER start = {0};
    uint8_t *out = NULL;
    size_t room = 0, n = 0;
    if (SUCCEEDED(IStream_Stat(from, &about, STATFLAG_NONAME)) && about.cbSize.QuadPart <= GIVEN_BYTES) room = (size_t)about.cbSize.QuadPart;
    (void)IStream_Seek(from, start, STREAM_SEEK_SET, NULL);
    // Some say no size, and some a wrong one.
    for (;;) {
        if (n == room || !out) {
            room = room > n ? room : n ? n * 2 : 65536;
            uint8_t *grown = room <= GIVEN_BYTES ? realloc(out, room) : NULL;
            if (!grown) break;
            out = grown;
        }
        ULONG got = 0;
        const HRESULT read = IStream_Read(from, out + n, (ULONG)(room - n), &got);
        n += got;
        if (FAILED(read)) break;
        if (!got) {
            *size = n;
            return out;
        }
    }
    free(out);
    return NULL;
}
static uint8_t *given_bytes(IDataObject *data, CLIPFORMAT format, LONG index, size_t *size) {
    FORMATETC wanted = {format, NULL, DVASPECT_CONTENT, index, TYMED_HGLOBAL | TYMED_ISTREAM};
    STGMEDIUM medium = {0};
    uint8_t *out = NULL;
    *size = 0;
    if (!format || FAILED(IDataObject_GetData(data, &wanted, &medium))) return NULL;
    if (medium.tymed == TYMED_ISTREAM) out = bytes_of_stream(medium.pstm, size);
    if (medium.tymed == TYMED_HGLOBAL) {
        const size_t n = GlobalSize(medium.hGlobal);
        const void *from = n && n <= GIVEN_BYTES ? GlobalLock(medium.hGlobal) : NULL;
        if (from && (out = malloc(n))) memcpy(out, from, *size = n);
        if (from) GlobalUnlock(medium.hGlobal);
    }
    ReleaseStgMedium(&medium);
    return out;
}

// ---- A picture

static bool picture_item(FilePaths *out, uint8_t *bytes, size_t size, const WCHAR *name, Given how) {
    ParcelHead h = {.kind = IMAGE_FILE, .state = how == GIVEN_LISTED ? LISTED : UNREADABLE, .bytes = (uint32_t)size};
    char source[32] = "held:0";
    if (size > IMAGE_BYTES) h.state = TOO_LARGE;
    else if (bytes) {
        const uint64_t id = picture_hold(bytes, size);
        (void)snprintf(source, sizeof source, "held:%llu", (unsigned long long)id);
        if (id) image_info(source, &h);
        else h.state = TOO_LARGE;
        if (id && h.state != READY) picture_release(id);
    }
    free(bytes);
    const uint32_t size_of_source = h.state == READY ? (uint32_t)strlen(source) : 0;
    return append_bytes(out, &h, sizeof h) && append_bytes(out, &size_of_source, 4) && append_bytes(out, source, size_of_source) &&
           (*name ? add_path(out, name) : append_bytes(out, &(uint32_t){0}, 4));
}
static bool has_picture(IDataObject *data) {
    return has_format(data, format_named(L"PNG")) || has_format(data, format_named(L"image/png")) || has_format(data, format_named(L"JFIF")) || has_format(data, CF_DIB);
}
// As a PNG, which also keeps what is transparent. Print Screen and older apps only give a bitmap.
static uint8_t *given_picture(IDataObject *data, size_t *size) {
    static const WCHAR *const whole[] = {L"PNG", L"image/png", L"JFIF"};
    for (size_t i = 0; i < ARRAYSIZE(whole); i++) {
        uint8_t *bytes = given_bytes(data, format_named(whole[i]), -1, size);
        if (bytes) return bytes;
    }
    size_t n;
    uint8_t *bitmap = given_bytes(data, CF_DIB, -1, &n), *png = bitmap ? picture_png_of_bitmap(bitmap, n, size) : NULL;
    free(bitmap);
    return png;
}

// A picture that comes back to us is the app's own, with its name. Whoever lent it may release its pixels meanwhile.
static bool own_picture(IDataObject *data, FilePaths *out, Given how) {
    size_t size;
    uint8_t *bytes = given_bytes(data, format_named(OWN_FORMAT), -1, &size);
    Wire w = {bytes, bytes ? bytes + size : NULL};
    const uint32_t program = bytes ? take_number(&w, 4) : 0;
    CarriedHead head = {0};
    if (w.p && (size_t)(w.end - w.p) > sizeof head) {
        memcpy(&head, w.p, sizeof head);
        w.p += sizeof head;
    } else w.p = NULL;
    WCHAR *source = take_text(&w, 4), *name = take_text(&w, 4);
    char *from = source ? utf8_of(source) : NULL, again[32];
    const bool is_ours = program == GetCurrentProcessId() && from && name && head.width;
    if (is_ours && how != GIVEN_LISTED && picture_id(from)) {
        size_t n = 0;
        uint8_t *pixels = picture_held(picture_id(from), &n);
        (void)snprintf(again, sizeof again, "held:%llu", (unsigned long long)(pixels ? picture_hold(pixels, n) : 0));
        free(pixels);
        free(from);
        from = _strdup(again);
    }
    const ParcelHead h = {.kind = IMAGE_FILE, .state = how == GIVEN_LISTED ? LISTED : READY, .width = head.width, .height = head.height};
    const uint32_t n = from ? (uint32_t)strlen(from) : 0;
    const bool ok = is_ours && from && append_bytes(out, &h, sizeof h) && append_bytes(out, &n, 4) && append_bytes(out, from, n) &&
                    (*name ? add_path(out, name) : append_bytes(out, &(uint32_t){0}, 4));
    free(from);
    free(source);
    free(name);
    free(bytes);
    return ok;
}

// ---- Files that another app only writes now, such as out of an archive, a mail or a browser

static struct { WCHAR **all; size_t count; } own_files;
static void remove_own_files(void) {
    for (size_t i = 0; i < own_files.count; i++) {
        DeleteFileW(own_files.all[i]);
        *wcsrchr(own_files.all[i], L'\\') = 0;
        RemoveDirectoryW(own_files.all[i]);
        free(own_files.all[i]);
    }
    free(own_files.all);
    own_files.count = 0;
    own_files.all = NULL;
}
// In a folder of its own, so that it keeps its name. Both go when the app ends.
static bool write_own_file(WCHAR out[static MAX_PATH], const WCHAR *name, const uint8_t *bytes, size_t size) {
    WCHAR temporary[MAX_PATH], plain[128];
    const DWORD n = GetTempPathW(ARRAYSIZE(temporary), temporary);
    if (!n || n > MAX_PATH - ARRAYSIZE(plain) - 48) return false;
    wcsncpy_s(plain, ARRAYSIZE(plain), *name ? name : L"File", _TRUNCATE);
    for (WCHAR *c = plain; *c; c++) if (*c < L' ' || wcschr(L"<>:\"/\\|?*", *c)) *c = L'-';
    swprintf_s(out, MAX_PATH, L"%lscodevisor-given-%lu-%llu", temporary, GetCurrentProcessId(), (unsigned long long)mono_ns());
    if (!CreateDirectoryW(out, NULL)) return false;
    wcscat_s(out, MAX_PATH, L"\\");
    wcscat_s(out, MAX_PATH, plain);
    DWORD written = 0;
    const HANDLE file = CreateFileW(out, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    const bool is_written = file != INVALID_HANDLE_VALUE && WriteFile(file, bytes, (DWORD)size, &written, NULL) && written == size;
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    WCHAR **grown = realloc(own_files.all, (own_files.count + 1) * sizeof *grown);
    if (grown) own_files.all = grown;
    if (!grown || !(grown[own_files.count] = _wcsdup(out))) return false;
    if (!own_files.count++) atexit(remove_own_files);
    return is_written;
}
static bool written_items(IDataObject *data, FilePaths *out, Given how) {
    size_t all, size = 0;
    FILEGROUPDESCRIPTORW *group = (FILEGROUPDESCRIPTORW *)given_bytes(data, format_named(L"FileGroupDescriptorW"), -1, &all);
    const size_t most = group && all >= sizeof *group ? (all - offsetof(FILEGROUPDESCRIPTORW, fgd)) / sizeof(FILEDESCRIPTORW) : 0;
    for (UINT i = 0; i < most && i < group->cItems && i < MOST_GIVEN; i++) {
        FILEDESCRIPTORW *one = &group->fgd[i];
        one->cFileName[MAX_PATH - 1] = 0;
        const WCHAR *last = wcsrchr(one->cFileName, L'\\'), *name = last ? last + 1 : one->cFileName;
        if (one->dwFlags & FD_ATTRIBUTES && one->dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
        ParcelHead h = describe_file(NULL, NULL, name, false);
        uint8_t *bytes = how == GIVEN_LISTED ? NULL : given_bytes(data, format_named(L"FileContents"), (LONG)i, &size);
        if (h.kind == IMAGE_FILE && (bytes || how == GIVEN_LISTED)) {
            if (!picture_item(out, bytes, bytes ? size : 0, name, how)) break;
            continue;
        }
        WCHAR path[MAX_PATH];
        FilePaths paths = {0};
        bool ok = false;
        if (bytes && write_own_file(path, name, bytes, size) && add_path(&paths, path)) ok = file_items(out, paths.data, paths.size, true, NULL);
        else {
            h.state = how == GIVEN_LISTED ? LISTED : UNREADABLE;
            ok = append_bytes(out, &h, sizeof h) && append_bytes(out, &(uint32_t){0}, 4) && add_path(out, name);
        }
        clear_items(&paths);
        free(bytes);
        if (!ok) break;
    }
    free(group);
    return out->size > 0;
}

// ---- All of it

static WCHAR *given_name(IDataObject *data) {
    size_t size;
    WCHAR *name = (WCHAR *)given_bytes(data, format_named(NAME_FORMAT), -1, &size);
    if (name && size >= sizeof *name) name[size / sizeof *name - 1] = 0;
    return name;
}
#define LINK_FORMAT L"UniformResourceLocatorW"
static bool given_words(IDataObject *data, FilePaths *items, bool read) {
    size_t size;
    WCHAR *text = (WCHAR *)given_bytes(data, CF_UNICODETEXT, -1, &size);
    if (!text) text = (WCHAR *)given_bytes(data, format_named(LINK_FORMAT), -1, &size);
    const size_t n = text ? wcsnlen(text, size / sizeof *text) : 0;
    const int bytes = n ? WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, (int)n, NULL, 0, NULL, NULL) : 0;
    uint8_t *utf8 = bytes > 0 ? malloc(bytes) : NULL;
    const bool ok = utf8 && WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, (int)n, (char *)utf8, bytes, NULL, NULL) == bytes && words(items, utf8, bytes, read);
    free(utf8);
    free(text);
    return ok;
}
static bool given_items(IDataObject *data, FilePaths *items, Given how) {
    if (how != GIVEN_PASTED && own_picture(data, items, how)) return true;
    FORMATETC wanted = {CF_HDROP, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium = {0};
    if (SUCCEEDED(IDataObject_GetData(data, &wanted, &medium))) {
        FilePaths paths = {0};
        const bool has_paths = collect_paths(medium.hGlobal, &paths);
        ReleaseStgMedium(&medium);
        WCHAR *name = has_paths ? given_name(data) : NULL;
        const bool ok = has_paths && file_items(items, paths.data, paths.size, how != GIVEN_LISTED, name);
        free(name);
        clear_items(&paths);
        return ok;
    }
    if (written_items(data, items, how)) return true;
    const bool has_words = has_format(data, CF_UNICODETEXT);
    // Pasted text belongs to blood_ui_clipboard_read.
    if (has_words) return how != GIVEN_PASTED && given_words(data, items, how != GIVEN_LISTED);
    if (!has_picture(data)) return how != GIVEN_PASTED && given_words(data, items, how != GIVEN_LISTED);
    size_t size = 0;
    uint8_t *bytes = how == GIVEN_LISTED ? NULL : given_picture(data, &size);
    return picture_item(items, bytes, size, L"", how);
}

static IDataObject *private_data;
static bool read_board(WinShell *s, FilePaths *out) {
    IDataObject *data = NULL;
    if (private_board) {
        data = private_data;
        if (data) IDataObject_AddRef(data);
    } else if (s->hwnd && s->com_init) {
        // Another app may have it open for a moment.
        for (DWORD wait = 1; FAILED(OleGetClipboard(&data)) && wait <= 16; wait *= 2) Sleep(wait);
    }
    const bool ok = data && given_items(data, out, GIVEN_PASTED);
    if (data) IDataObject_Release(data);
    return ok;
}

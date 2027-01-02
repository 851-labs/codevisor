#include <shellapi.h>
#include <shlobj.h>
#include "pictures_win.h"

enum { IMAGE_FILE, TEXT_FILE, FOLDER, OTHER_FILE, WORDS };
enum { LISTED, READY, TOO_LARGE, UNREADABLE };
enum { CLIPBOARD_ITEMS = 1, HOVER_ITEMS, DROPPED_ITEMS };
enum { OVER = 1, LEAVE, LAND, OWN = 8, COPY_ONLY = 16 };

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

enum { IMAGE_SIDE = 16384, IMAGE_BYTES = 64 * 1024 * 1024 };
static void image_info(const char *source, ParcelHead *h) {
    h->state = !picture_size(source, &h->width, &h->height)             ? UNREADABLE
               : h->width > IMAGE_SIDE || h->height > IMAGE_SIDE ? TOO_LARGE
                                                                 : READY;
}
static char *utf8_of(const WCHAR *text) {
    const int n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, -1, NULL, 0, NULL, NULL);
    char *out = n > 0 ? malloc(n) : NULL;
    if (out) WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, -1, out, n, NULL, NULL);
    return out;
}

enum { TEXT_BYTES = 65536 };
// UTF-8 without control characters other than tabs and line ends.
static bool is_plain_text(const WCHAR *path, DWORD size) {
    static char text[TEXT_BYTES];
    const HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
    DWORD got = 0;
    bool is = file != INVALID_HANDLE_VALUE && ReadFile(file, text, size, &got, NULL) && got == size;
    if (file != INVALID_HANDLE_VALUE)
        CloseHandle(file);
    for (DWORD i = 0; is && i < size; i++)
        is = ((unsigned char)text[i] >= 32 || text[i] == '\n' || text[i] == '\r' || text[i] == '\t') && text[i] != 127;
    return is && (!size || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text, (int)size, NULL, 0));
}
// `source` is `path` after its `file:`.
static ParcelHead describe_file(const WCHAR *source, const WCHAR *path, const WCHAR *name, bool read) {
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
        char *said = h.bytes > IMAGE_BYTES ? NULL : utf8_of(source);
        h.state = TOO_LARGE;
        if (said)
            image_info(said, &h);
        free(said);
    } else if (h.kind == TEXT_FILE && h.bytes > TEXT_BYTES)
        h.state = TOO_LARGE;
    else if (h.kind == OTHER_FILE && h.bytes <= TEXT_BYTES && is_plain_text(path, h.bytes))
        h.kind = TEXT_FILE;
    return h;
}

// `first` is what the first one is called, if that isn't the name of its file.
static bool file_items(FilePaths *out, const uint8_t *paths, size_t len, bool read, const WCHAR *first) {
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
        WCHAR *source = malloc((size + 6) * sizeof(WCHAR));
        if (source) {
            memcpy(source, L"file:", 5 * sizeof(WCHAR));
            memcpy(source + 5, path, (size + 1) * sizeof(WCHAR));
        }
        ParcelHead h = source ? describe_file(source, path, name, read) : (ParcelHead){0};
        if (!i && first && h.kind == IMAGE_FILE)
            name = first;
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
    size_t n = file_items(&items, paths, len, true, NULL) ? copy_items(&items, out, cap) : 0;
    clear_items(&items);
    return n;
}

#include "given.inc"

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

// Windows asks again and again while the pointer rests, and once more right before the drop. The last answer counts then.
static bool drop_event_at(WinShell *s, unsigned phase, float x, float y) {
    const HostEvent ev = {.kind = UI_EV_DROP, .mods = phase, .a = lroundf(x * 16.f), .b = lroundf(y * 16.f), .t_ns = mono_ns()};
    const HostEvent last = s->last_drop;
    if ((phase & 7) == OVER && last.kind && last.mods == ev.mods && last.a == ev.a && last.b == ev.b)
        return true;
    s->last_drop = (phase & 7) == OVER ? ev : (HostEvent){0};
    return push_event_shell(s, ev);
}
static bool drop_event(WinShell *s, unsigned phase, DWORD keys, POINTL pos) {
    POINT pt = {pos.x, pos.y};
    ScreenToClient(s->hwnd, &pt);
    const float scale = effective_scale(s);
    return drop_event_at(s, phase | COPY_ONLY | (s->is_lending ? OWN : 0) | ((keys & MK_CONTROL) ? 64 : 0), pt.x / scale, pt.y / scale);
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
    s->last_drop = (HostEvent){0};
    clear_items(&s->hover_items);
    if (!given_items(data, &s->hover_items, GIVEN_LISTED))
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
    if ((offered & DROPEFFECT_COPY) && s->drop_reply == ACCEPT_DROP && given_items(data, &s->dropped_items, GIVEN_DROPPED) &&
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
    s->drop_takes = takes;
    s->drop_reply = takes ? ACCEPT_DROP : REJECT_DROP;
    return 1;
}

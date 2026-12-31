#pragma once
// Read the same versioned menu and dialog bytes as the other hosts.
typedef struct {
    const uint8_t *p, *end;
} Wire;

static uint32_t take_number(Wire *w, size_t n) {
    if (!w->p || n > (size_t)(w->end - w->p)) {
        w->p = NULL;
        return 0;
    }
    uint32_t value = 0;
    memcpy(&value, w->p, n);
    w->p += n;
    return value;
}

static WCHAR *take_text(Wire *w, size_t width) {
    uint32_t n = take_number(w, width);
    if (!w->p || n > INT_MAX || n > w->end - w->p || memchr(w->p, 0, n)) {
        w->p = NULL;
        return NULL;
    }
    WCHAR *out = calloc(n + 1, sizeof(WCHAR));
    if (!out || (n && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)w->p, n, out, n))) {
        free(out);
        w->p = NULL;
        return NULL;
    }
    w->p += n;
    return out;
}

typedef struct {
    uint32_t token;
    uint8_t *data;
    size_t size, capacity;
} FilePaths;
// FilePanel uses length-prefixed UTF-8 paths in both directions.
#include <shobjidl.h>

static bool add_path(FilePaths *paths, const WCHAR *path) {
    int len = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path, -1, NULL, 0, NULL, NULL);
    if (len <= 1 || paths->size > SIZE_MAX - 4 - len)
        return false;
    size_t need = paths->size + 4 + len;
    if (need > paths->capacity) {
        size_t cap = need < SIZE_MAX / 2 ? need * 2 : need;
        uint8_t *next = realloc(paths->data, cap);
        if (!next)
            return false;
        paths->data = next;
        paths->capacity = cap;
    }
    uint8_t *at = paths->data + paths->size;
    uint32_t n = len - 1;
    memcpy(at, &n, 4);
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path, -1, (char *)at + 4, len, NULL, NULL))
        return false;
    paths->size += 4 + n;
    return true;
}

static bool add_item(FilePaths *paths, IShellItem *item) {
    WCHAR *path = NULL;
    if (FAILED(IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, &path)))
        return false;
    bool ok = add_path(paths, path);
    CoTaskMemFree(path);
    return ok;
}

static bool get_selection(IFileDialog *panel, bool many, FilePaths *paths) {
    IShellItem *item = NULL;
    if (!many) {
        if (FAILED(IFileDialog_GetResult(panel, &item)))
            return false;
        bool ok = add_item(paths, item);
        IShellItem_Release(item);
        return ok;
    }
    IFileOpenDialog *open = NULL;
    if (FAILED(IFileDialog_QueryInterface(panel, &IID_IFileOpenDialog, (void **)&open)))
        return false;
    IShellItemArray *items = NULL;
    HRESULT hr = IFileOpenDialog_GetResults(open, &items);
    IFileOpenDialog_Release(open);
    if (FAILED(hr))
        return false;
    DWORD count = 0;
    bool ok = SUCCEEDED(IShellItemArray_GetCount(items, &count)) && count;
    for (DWORD i = 0; ok && i < count; i++) {
        ok = SUCCEEDED(IShellItemArray_GetItemAt(items, i, &item));
        if (ok) {
            ok = add_item(paths, item);
            IShellItem_Release(item);
        }
    }
    IShellItemArray_Release(items);
    return ok;
}

static bool set_types(IFileDialog *panel, Wire *wire) {
    if (wire->p == wire->end)
        return true;
    size_t size = wire->end - wire->p;
    WCHAR *filter = calloc(size + 1, sizeof(WCHAR));
    if (!filter)
        return false;
    size_t used = 0;
    while (wire->p && wire->p < wire->end) {
        WCHAR *ext = take_text(wire, 4);
        if (!ext || !*ext || wcspbrk(ext, L"*?;:/\\")) {
            free(ext);
            free(filter);
            return false;
        }
        if (used)
            filter[used++] = L';';
        else
            IFileDialog_SetDefaultExtension(panel, ext);
        filter[used++] = L'*';
        filter[used++] = L'.';
        size_t n = wcslen(ext);
        memcpy(filter + used, ext, n * sizeof(WCHAR));
        used += n;
        free(ext);
    }
    COMDLG_FILTERSPEC spec = {filter, filter};
    HRESULT hr = IFileDialog_SetFileTypes(panel, 1, &spec);
    free(filter);
    return SUCCEEDED(hr);
}

static IFileDialog *file_panel(Wire *wire) {
    unsigned flags = take_number(wire, 1);
    WCHAR *title = take_text(wire, 4), *prompt = take_text(wire, 4), *folder = take_text(wire, 4),
          *name = take_text(wire, 4);
    IFileDialog *panel = NULL;
    FILEOPENDIALOGOPTIONS options;
    const CLSID *cls = flags & 1 ? &CLSID_FileSaveDialog : &CLSID_FileOpenDialog;
    if (!wire->p || FAILED(CoCreateInstance(cls, NULL, CLSCTX_INPROC_SERVER, &IID_IFileDialog, (void **)&panel)))
        goto done;
    if (FAILED(IFileDialog_GetOptions(panel, &options)))
        goto failed;
    options |= FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST;
    if (flags & 1)
        options |= FOS_OVERWRITEPROMPT;
    else {
        if ((flags & 6) == 4)
            options |= FOS_PICKFOLDERS;
        else
            options |= FOS_FILEMUSTEXIST;
        if (flags & 8)
            options |= FOS_ALLOWMULTISELECT;
    }
    if (FAILED(IFileDialog_SetOptions(panel, options)) || !set_types(panel, wire))
        goto failed;
    if (*title)
        IFileDialog_SetTitle(panel, title);
    if (*prompt)
        IFileDialog_SetOkButtonLabel(panel, prompt);
    if (*name)
        IFileDialog_SetFileName(panel, name);
    if (*folder) {
        IShellItem *item = NULL;
        if (SUCCEEDED(SHCreateItemFromParsingName(folder, NULL, &IID_IShellItem, (void **)&item))) {
            IFileDialog_SetFolder(panel, item);
            IShellItem_Release(item);
        }
    }
    goto done;
failed:
    IFileDialog_Release(panel);
    panel = NULL;
done:
    free(title);
    free(prompt);
    free(folder);
    free(name);
    return panel;
}

// The Recycle Bin. FOFX_RECYCLEONDELETE fails where a disk has none, such as a share, instead of deleting for good.
#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <stdint.h>
#include <stdlib.h>
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>

static WCHAR *wide(const uint8_t *text, uint64_t length) {
    const int count = length && length < 32768u ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)length, NULL, 0) : 0;
    WCHAR *out = count ? calloc((size_t)count + 1u, sizeof *out) : NULL;
    if (!out) return NULL;
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)length, out, count);
    for (WCHAR *c = out; *c; c++) if (*c == L'/') *c = L'\\';
    return out;
}
static bool recycle(const WCHAR *path) {
    IShellItem *item = NULL;
    IFileOperation *work = NULL;
    BOOL stopped = TRUE;
    const DWORD how = FOF_SILENT | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOFX_EARLYFAILURE | FOFX_RECYCLEONDELETE;
    const bool done = SUCCEEDED(SHCreateItemFromParsingName(path, NULL, &IID_IShellItem, (void **)&item))
        && SUCCEEDED(CoCreateInstance(&CLSID_FileOperation, NULL, CLSCTX_ALL, &IID_IFileOperation, (void **)&work))
        && SUCCEEDED(IFileOperation_SetOperationFlags(work, how)) && SUCCEEDED(IFileOperation_DeleteItem(work, item, NULL))
        && SUCCEEDED(IFileOperation_PerformOperations(work)) && SUCCEEDED(IFileOperation_GetAnyOperationsAborted(work, &stopped)) && !stopped;
    if (work) IFileOperation_Release(work);
    if (item) IShellItem_Release(item);
    return done;
}
uint64_t blood_trash_put(const uint8_t *path, uint64_t length) {
    WCHAR *name = wide(path, length);
    if (!name) return 0;
    const HRESULT began = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    const bool done = recycle(name);
    if (SUCCEEDED(began)) CoUninitialize();
    free(name);
    return done;
}

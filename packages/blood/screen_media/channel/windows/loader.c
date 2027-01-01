#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include "entry.h"
static BOOL CALLBACK load(PINIT_ONCE once, PVOID param, PVOID *ctx) {
    WCHAR path[32768];
    DWORD n = GetModuleFileNameW(NULL, path, 32768);
    if (!n || n >= 32768) return TRUE;
    WCHAR *file = wcsrchr(path, L'\\');
    if (!file || file - path + 1 + ARRAYSIZE(L"screen_channel.dll") > ARRAYSIZE(path)) return TRUE;
    wcscpy(file + 1, L"screen_channel.dll");
    HMODULE lib = LoadLibraryExW(path, NULL, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (lib) channel = (Channel)GetProcAddress(lib, "cv_media_v1");
    return TRUE;
}
static void load_once(void) {
    static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
    InitOnceExecuteOnce(&once, load, NULL, NULL);
}

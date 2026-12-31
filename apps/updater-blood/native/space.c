#include "text.h"

#ifdef _WIN32
#include <windows.h>

static int free_bytes(const char *path, uint64_t *bytes) {
    wchar_t wide[TEXT_ROOM];
    ULARGE_INTEGER available;
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, TEXT_ROOM)) return -1;
    if (!GetDiskFreeSpaceExW(wide, &available, NULL, NULL)) return -1;
    *bytes = available.QuadPart;
    return 0;
}
#else
#include <sys/statvfs.h>

static int free_bytes(const char *path, uint64_t *bytes) {
    struct statvfs disk;
    if (statvfs(path, &disk)) return -1;
    *bytes = (uint64_t)disk.f_bavail * disk.f_frsize;
    return 0;
}
#endif

int64_t codevisor_free_bytes(const uint8_t *path, size_t length) {
    char text[TEXT_ROOM];
    uint64_t bytes;
    if (text_from(path, length, text)) return -1;
    if (free_bytes(text, &bytes)) return -1;
    return bytes > INT64_MAX ? INT64_MAX : (int64_t)bytes;
}

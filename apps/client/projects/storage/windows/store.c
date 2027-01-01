#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <windows.h>

uint64_t cv_project_store(const uint8_t *folder, uint64_t len, const uint8_t *name, uint64_t n,
                          const uint8_t *data, uint64_t size) {
    if (!len || len > 32000 || !n || n > 128 || size > MAXDWORD || memchr(folder, 0, len)) return 0;
    wchar_t *path = calloc(len + n + 2, sizeof(wchar_t));
    wchar_t *temp = calloc(len + n + 48, sizeof(wchar_t));
    int ok = 0;
    if (!path || !temp) goto done;
    int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)folder, (int)len, path, (int)len);
    if (!count) goto done;
    path[count++] = L'/';
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)name, (int)n, path + count, (int)n)) goto done;
    swprintf(temp, len + n + 48, L"%ls.%lu.%llu", path, GetCurrentProcessId(), GetTickCount64());
    HANDLE fd = CreateFileW(temp, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    if (fd == INVALID_HANDLE_VALUE) goto done;
    DWORD wrote;
    ok = WriteFile(fd, data, (DWORD)size, &wrote, NULL) && wrote == size && FlushFileBuffers(fd);
    CloseHandle(fd);
    if (ok) ok = MoveFileExW(temp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    if (!ok) DeleteFileW(temp);
done:
    free(path);
    free(temp);
    return ok;
}

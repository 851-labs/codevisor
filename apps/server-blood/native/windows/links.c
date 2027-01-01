#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winioctl.h>
#include <stdint.h>
#include <stdlib.h>
#include <wchar.h>

typedef struct {
  DWORD tag;
  WORD length;
  WORD reserved;
  WORD substitute_offset;
  WORD substitute_length;
  WORD print_offset;
  WORD print_length;
  wchar_t names[];
} Junction;

static DWORD attach(HANDLE folder, const wchar_t *target) {
  if (!wcsncmp(target, L"\\\\?\\", 4)) target += 4;
  size_t units = wcslen(target);
  if (units < 3 || target[1] != L':' || target[2] != L'\\') return ERROR_INVALID_NAME;
  size_t bytes = sizeof(Junction) + (2 * units + 6) * sizeof(wchar_t);
  if (bytes > MAXIMUM_REPARSE_DATA_BUFFER_SIZE) return ERROR_FILENAME_EXCED_RANGE;
  Junction *link = calloc(1, bytes);
  if (!link) return ERROR_OUTOFMEMORY;
  link->tag = IO_REPARSE_TAG_MOUNT_POINT;
  link->length = (WORD)(bytes - 8);
  link->substitute_length = (WORD)((units + 4) * sizeof(wchar_t));
  link->print_offset = link->substitute_length + sizeof(wchar_t);
  link->print_length = (WORD)(units * sizeof(wchar_t));
  wmemcpy(link->names, L"\\??\\", 4);
  wmemcpy(link->names + 4, target, units);
  wmemcpy(link->names + units + 5, target, units);
  DWORD written;
  BOOL ok = DeviceIoControl(folder, FSCTL_SET_REPARSE_POINT, link, (DWORD)bytes,
                            NULL, 0, &written, NULL);
  DWORD error = ok ? ERROR_SUCCESS : GetLastError();
  free(link);
  return error;
}

uint32_t codevisor_disk_junction(const wchar_t *target, size_t length, const wchar_t *path, size_t units) {
  if (!length || target[length - 1] || !units || path[units - 1]) return ERROR_INVALID_NAME;
  if (!CreateDirectoryW(path, NULL)) return GetLastError();
  HANDLE folder = CreateFileW(path, GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
      FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, NULL);
  DWORD error = folder == INVALID_HANDLE_VALUE ? GetLastError() : attach(folder, target);
  if (folder != INVALID_HANDLE_VALUE) CloseHandle(folder);
  if (error) RemoveDirectoryW(path);
  return error;
}

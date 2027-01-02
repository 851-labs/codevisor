#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>

wchar_t *codevisor_wide_path(const char *path) {
  int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, NULL, 0);
  if (!count) return NULL;
  wchar_t *wide = malloc((size_t)count * sizeof(*wide));
  if (wide && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, count)) {
    free(wide);
    return NULL;
  }
  return wide;
}

static uint64_t space(const char *path, ULARGE_INTEGER *available, ULARGE_INTEGER *total) {
  wchar_t *folder = codevisor_wide_path(path);
  if (!folder) return 0;
  BOOL found = GetDiskFreeSpaceExW(folder, available, total, NULL);
  free(folder);
  if (!found) return 0;
  return available ? available->QuadPart : total->QuadPart;
}

uint64_t codevisor_disk_free_bytes(const char *path) {
  ULARGE_INTEGER available;
  return space(path, &available, NULL);
}

uint64_t codevisor_disk_total_bytes(const char *path) {
  ULARGE_INTEGER total;
  return space(path, NULL, &total);
}

uint64_t codevisor_disk_inode(const char *path) {
  wchar_t *wide = codevisor_wide_path(path);
  if (!wide) return 0;
  HANDLE file = CreateFileW(wide, FILE_READ_ATTRIBUTES,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
      OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  free(wide);
  if (file == INVALID_HANDLE_VALUE) return 0;
  BY_HANDLE_FILE_INFORMATION info;
  BOOL found = GetFileInformationByHandle(file, &info);
  CloseHandle(file);
  if (!found) return 0;
  return ((uint64_t)info.nFileIndexHigh << 32) | info.nFileIndexLow;
}

int32_t codevisor_disk_allows(const char *path, int32_t mode) {
  wchar_t *wide = codevisor_wide_path(path);
  if (!wide) return -1;
  DWORD access = 0;
  if (mode & 1) access |= FILE_EXECUTE;
  if (mode & 2) access |= FILE_WRITE_DATA;
  if (mode & 4) access |= FILE_READ_DATA;
  HANDLE item = CreateFileW(wide, access, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  const DWORD why = item == INVALID_HANDLE_VALUE ? GetLastError() : ERROR_SUCCESS;
  free(wide);
  if (item != INVALID_HANDLE_VALUE) CloseHandle(item);
  const BOOL only_another_program_is_in_the_way = why == ERROR_SHARING_VIOLATION;
  return why == ERROR_SUCCESS || only_another_program_is_in_the_way ? 0 : -1;
}

int32_t codevisor_disk_parent_gone(void) {
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  if (GetFileType(input) != FILE_TYPE_PIPE) return 0;
  DWORD waiting;
  if (PeekNamedPipe(input, NULL, 0, NULL, &waiting, NULL)) return 0;
  DWORD error = GetLastError();
  return error == ERROR_BROKEN_PIPE || error == ERROR_PIPE_NOT_CONNECTED;
}

uint32_t codevisor_disk_drive_kind(uint32_t letter) {
  if (letter >= 26) return DRIVE_UNKNOWN;
  wchar_t root[] = L"A:\\";
  root[0] += (wchar_t)letter;
  return GetDriveTypeW(root);
}

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>
#include <direct.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct {
  int32_t pid, parent, group, is_zombie;
  int64_t creation_time;
} Entry;

static volatile LONG leaving;

static int64_t started_at(FILETIME start) {
  return ((int64_t)start.dwHighDateTime << 32) | start.dwLowDateTime;
}

int32_t codevisor_process_has_ended(int32_t pid, int64_t creation, uint32_t timeout_ms) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, (DWORD)pid);
  if (!process) return GetLastError() == ERROR_INVALID_PARAMETER;
  FILETIME start, end, kernel, user;
  BOOL known = GetProcessTimes(process, &start, &end, &kernel, &user);
  BOOL ended = (known && started_at(start) != creation) || WaitForSingleObject(process, timeout_ms) == WAIT_OBJECT_0;
  CloseHandle(process);
  return ended;
}

static int64_t creation_time(DWORD pid) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return 0;
  FILETIME start, end, kernel, user;
  BOOL read = GetProcessTimes(process, &start, &end, &kernel, &user);
  CloseHandle(process);
  if (!read || end.dwHighDateTime || end.dwLowDateTime) return 0;
  return started_at(start);
}

static void discard_reused_parents(Entry *rows, size_t count) {
  for (size_t i = 0; i < count; i++) {
    for (size_t j = 0; j < count; j++) {
      if (rows[j].pid != rows[i].parent) continue;
      if (rows[j].creation_time > rows[i].creation_time) rows[i].parent = 0;
      break;
    }
  }
}

uint64_t codevisor_process_table(Entry *out, size_t capacity) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W info = {.dwSize = sizeof(info)};
  size_t count = 0;
  for (BOOL more = Process32FirstW(snapshot, &info); more; more = Process32NextW(snapshot, &info)) {
    int64_t start = creation_time(info.th32ProcessID);
    if (!start) continue;
    if (count < capacity)
      out[count] = (Entry){(int32_t)info.th32ProcessID, (int32_t)info.th32ParentProcessID, 0, 0, start};
    count++;
  }
  CloseHandle(snapshot);
  if (count <= capacity) discard_reused_parents(out, count);
  return count;
}

uint64_t codevisor_process_started(int64_t ticks, uint8_t *out, size_t capacity) {
  int length = snprintf((char *)out, capacity, "%lld", (long long)ticks);
  return length < 0 || (size_t)length >= capacity ? 0 : (uint64_t)length;
}

uint64_t codevisor_process_folder(int32_t pid, uint8_t *out, size_t capacity) {
  if ((DWORD)pid != GetCurrentProcessId()) return 0;
  wchar_t *path = _wgetcwd(NULL, 0);
  if (!path) return 0;
  int size = WideCharToMultiByte(CP_UTF8, 0, path, -1, (char *)out, (int)capacity, NULL, NULL);
  free(path);
  return size ? size - 1 : 0;
}

int32_t codevisor_process_enter(const char *path) { return _chdir(path) == 0 ? 0 : errno; }
int32_t codevisor_process_own(void) { return (int32_t)GetCurrentProcessId(); }
int32_t codevisor_process_is_leaving(void) { return InterlockedCompareExchange(&leaving, 0, 0); }

int32_t codevisor_process_leave(void) {
  InterlockedExchange(&leaving, 1);
  return 0;
}

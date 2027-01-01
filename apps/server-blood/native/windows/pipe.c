#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>

extern HANDLE codevisor_private_pipe(const WCHAR *name);

extern HANDLE codevisor_connect_private_pipe(const WCHAR *name);

enum { WAIT_MS = 5000, RETRY_MS = 10, ANSWER_MS = 35000 };

uint64_t codevisor_pipe_open(const WCHAR *path, size_t units) {
  if (!units || path[units - 1]) return 0;
  HANDLE pipe = codevisor_private_pipe(path);
  return pipe == INVALID_HANDLE_VALUE ? 0 : (uintptr_t)pipe;
}

void codevisor_pipe_close(uint64_t handle) {
  CloseHandle((HANDLE)(uintptr_t)handle);
}

uint64_t codevisor_pipe_next(uint64_t handle, BYTE *out, size_t capacity) {
  HANDLE pipe = (HANDLE)(uintptr_t)handle;
  if (!ConnectNamedPipe(pipe, NULL)) {
    DWORD error = GetLastError();
    if (error == ERROR_PIPE_LISTENING) return 0;
    if (error != ERROR_PIPE_CONNECTED) {
      DisconnectNamedPipe(pipe);
      return 0;
    }
  }
  ULONGLONG until = GetTickCount64() + WAIT_MS;
  do {
    DWORD waiting = 0, read = 0;
    if (!PeekNamedPipe(pipe, NULL, 0, NULL, &waiting, NULL)) break;
    if (waiting) {
      if (waiting <= capacity && ReadFile(pipe, out, (DWORD)capacity, &read, NULL) && read) return read;
      break;
    }
    Sleep(RETRY_MS);
  } while (GetTickCount64() < until);
  DisconnectNamedPipe(pipe);
  return 0;
}

void codevisor_pipe_reply(uint64_t handle, const BYTE *text, size_t length) {
  HANDLE pipe = (HANDLE)(uintptr_t)handle;
  DWORD written = 0;
  if (WriteFile(pipe, text, (DWORD)length, &written, NULL) && written == length) {
    ULONGLONG until = GetTickCount64() + WAIT_MS;
    while (PeekNamedPipe(pipe, NULL, 0, NULL, NULL, NULL) && GetTickCount64() < until) Sleep(RETRY_MS);
  }
  DisconnectNamedPipe(pipe);
}

uint64_t codevisor_pipe_call(const WCHAR *path, size_t units, const BYTE *input, size_t length,
                            BYTE *out, size_t capacity) {
  if (!units || path[units - 1] || !length) return 0;
  if (!WaitNamedPipeW(path, WAIT_MS)) return 0;
  HANDLE pipe = codevisor_connect_private_pipe(path);
  if (pipe == INVALID_HANDLE_VALUE) return 0;
  DWORD written = 0, read = 0;
  if (WriteFile(pipe, input, (DWORD)length, &written, NULL) && written == length) {
    ULONGLONG until = GetTickCount64() + ANSWER_MS;
    do {
      DWORD waiting = 0;
      if (!PeekNamedPipe(pipe, NULL, 0, NULL, &waiting, NULL)) break;
      if (waiting) {
        if (waiting <= capacity && !ReadFile(pipe, out, (DWORD)capacity, &read, NULL)) read = 0;
        break;
      }
      Sleep(RETRY_MS);
    } while (GetTickCount64() < until);
  }
  CloseHandle(pipe);
  return read;
}

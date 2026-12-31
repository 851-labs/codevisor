#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>

static uint64_t copy_text(const wchar_t *text, uint8_t *out, size_t capacity) {
  return WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, (int)wcslen(text),
                             (char *)out, (int)capacity, NULL, NULL);
}

uint64_t codevisor_account_home(uint8_t *out, size_t capacity) {
  wchar_t home[32768];
  DWORD length = GetEnvironmentVariableW(L"USERPROFILE", home, _countof(home));
  if (!length || length >= _countof(home)) return 0;
  return copy_text(home, out, capacity);
}

uint64_t codevisor_account_shell(uint8_t *out, size_t capacity) {
  wchar_t shell[MAX_PATH];
  UINT length = GetSystemDirectoryW(shell, _countof(shell));
  if (!length || length >= _countof(shell)) return 0;
  if (wcscat_s(shell, _countof(shell), L"\\WindowsPowerShell\\v1.0\\powershell.exe")) return 0;
  return copy_text(shell, out, capacity);
}

uint64_t codevisor_account_name(uint8_t *out, size_t capacity) {
  wchar_t name[257];
  DWORD length = _countof(name);
  if (!GetUserNameW(name, &length)) return 0;
  return copy_text(name, out, capacity);
}

// A stable non-root tag for terminal resume records. File permissions use the full SID.
uint32_t codevisor_account_id(void) {
  HANDLE token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return UINT32_MAX;
  DWORD size = 0;
  GetTokenInformation(token, TokenUser, NULL, 0, &size);
  TOKEN_USER *user = malloc(size);
  uint32_t tag = UINT32_MAX;
  if (user && GetTokenInformation(token, TokenUser, user, size, &size)) {
    const BYTE *bytes = user->User.Sid;
    DWORD length = GetLengthSid(user->User.Sid);
    tag = 2166136261u;
    for (DWORD i = 0; i < length; i++) tag = (tag ^ bytes[i]) * 16777619u;
  }
  free(user);
  CloseHandle(token);
  return tag ? tag : UINT32_MAX;
}

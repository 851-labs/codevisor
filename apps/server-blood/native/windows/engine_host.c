#include "../engine_host.h"
#include <windows.h>

int64_t monotonic_ns(void) {
  LARGE_INTEGER ticks, frequency;
  QueryPerformanceCounter(&ticks);
  QueryPerformanceFrequency(&frequency);
  return ticks.QuadPart / frequency.QuadPart * 1000000000 +
         ticks.QuadPart % frequency.QuadPart * 1000000000 / frequency.QuadPart;
}

bool write_output(const char *text, size_t length) {
  HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  while (length) {
    DWORD written;
    DWORD chunk = length > MAXDWORD ? MAXDWORD : (DWORD)length;
    if (!WriteFile(output, text, chunk, &written, NULL) || !written) return false;
    text += written;
    length -= written;
  }
  return true;
}

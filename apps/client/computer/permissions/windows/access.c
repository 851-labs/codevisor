#define WIN32_LEAN_AND_MEAN
#include <stdint.h>
#include <wchar.h>
#include <windows.h>

enum { RESTART = 3, UNAVAILABLE = 5, REQUESTED = 6, ROOM = 2048 };

static bool start_again(void) {
    WCHAR program[ROOM], command[ROOM + 32];
    const DWORD length = GetModuleFileNameW(nullptr, program, ROOM - 16);
    if (!length || length >= ROOM - 16) return false;
    for (int level = 0; level < 4; level++) {
        WCHAR *end = wcsrchr(program, L'\\');
        if (!end) return false;
        *end = 0;
    }
    wcscat_s(program, ROOM, L"\\Codevisor.exe");
    swprintf_s(command, ROOM + 32, L"\"%ls\" --after %lu", program, GetCurrentProcessId());
    STARTUPINFOW how = {.cb = sizeof how};
    PROCESS_INFORMATION starter;
    if (!CreateProcessW(program, command, nullptr, nullptr, FALSE, 0, nullptr, nullptr, &how, &starter)) return false;
    AllowSetForegroundWindow(starter.dwProcessId);
    CloseHandle(starter.hThread);
    CloseHandle(starter.hProcess);
    return true;
}

uint64_t cv_computer_permission(uint64_t permission, uint64_t action) {
    (void)permission;
    if (action != RESTART) return 0;
    return start_again() ? REQUESTED : UNAVAILABLE;
}

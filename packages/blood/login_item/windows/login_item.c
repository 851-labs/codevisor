// Whether Windows opens the app when the person logs in: a value in the registry that Settings and the Task Manager
// show too. There the person can turn it off as well, which Windows keeps beside it. The numbers are those of
// `status_of` in ../login_item.blood.
#define WIN32_LEAN_AND_MEAN
#include <stdint.h>
#include <wchar.h>
#include <windows.h>
#include <shellapi.h>

enum { UNAVAILABLE = 0, OFF = 1, ON = 2, TURNED_OFF = 3, ROOM = 2048 };
#define RUN L"Software\\Microsoft\\Windows\\CurrentVersion\\Run"
#define APPROVED L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run"
#define NAME L"Codevisor"

// The starter at the top of the installation opens the newest version, also after the app has updated itself. A program
// that a developer built has none: this one is in versions\\windows-<build>\\bin.
static bool starter(WCHAR out[static ROOM]) {
    const DWORD length = GetModuleFileNameW(nullptr, out, ROOM - 16);
    if (!length || length >= ROOM - 16) return false;
    for (int level = 0; level < 4; level++) {
        WCHAR *end = wcsrchr(out, L'\\');
        if (!end) return false;
        *end = 0;
        if (level == 2 && _wcsicmp(wcsrchr(out, L'\\') ? wcsrchr(out, L'\\') : out, L"\\versions")) return false;
    }
    wcscat_s(out, ROOM, L"\\Codevisor.exe");
    return GetFileAttributesW(out) != INVALID_FILE_ATTRIBUTES;
}
static bool command(WCHAR out[static ROOM + 2]) {
    WCHAR program[ROOM];
    return starter(program) && swprintf_s(out, ROOM + 2, L"\"%ls\"", program) > 0;
}
// Its first byte is odd once the person turned it off.
static bool is_turned_off(void) {
    BYTE state[12];
    DWORD size = sizeof state;
    return !RegGetValueW(HKEY_CURRENT_USER, APPROVED, NAME, RRF_RT_REG_BINARY, nullptr, state, &size) && size && state[0] & 1;
}
uint64_t login_item_status(void) {
    WCHAR own[ROOM + 2], now[ROOM + 2];
    DWORD size = sizeof now;
    if (!command(own)) return UNAVAILABLE;
    if (RegGetValueW(HKEY_CURRENT_USER, RUN, NAME, RRF_RT_REG_SZ, nullptr, now, &size) || _wcsicmp(own, now)) return OFF;
    return is_turned_off() ? TURNED_OFF : ON;
}
// What it is afterwards says whether that worked. Only the person can take back what they chose in Settings.
uint64_t login_item_set(bool on) {
    WCHAR own[ROOM + 2];
    if (!command(own)) return UNAVAILABLE;
    if (on) RegSetKeyValueW(HKEY_CURRENT_USER, RUN, NAME, REG_SZ, own, (DWORD)((wcslen(own) + 1) * sizeof *own));
    else if (login_item_status() != OFF) RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, NAME);
    return login_item_status();
}
void login_item_show_settings(void) {
    ShellExecuteW(nullptr, L"open", L"ms-settings:startupapps", nullptr, nullptr, SW_SHOWNORMAL);
}

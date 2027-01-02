#include "place.h"

#include <stdatomic.h>

enum Answer { Pending, Started, TurnedOff, Refused };
enum Holder { Nobody, OurServer, PersonsServer };

#define SERVER L"\\bin\\codevisor-server.exe"

static _Atomic(int64_t) g_answer;
static WCHAR g_data[PATH_ROOM];

static bool copy_path(WCHAR out[static PATH_ROOM], const uint8_t *text, size_t length) {
    const int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)length, out, PATH_ROOM - 1);
    out[size > 0 ? size : 0] = 0;
    for (WCHAR *at = out; (at = wcschr(at, L'/'));) *at = L'\\';
    return size > 0;
}

static bool own_versions(WCHAR folder[static PATH_ROOM], WCHAR all[static PATH_ROOM]) {
    const DWORD length = GetModuleFileNameW(nullptr, folder, PATH_ROOM);
    if (!length || length >= PATH_ROOM || !leave(folder, 2)) return false;
    wcscpy_s(all, PATH_ROOM, folder);
    return leave(all, 1);
}

static uint64_t ticks(FILETIME time) { return ((uint64_t)time.dwHighDateTime << 32) | time.dwLowDateTime; }

static bool wrote(DWORD process, const WCHAR *file) {
    WIN32_FILE_ATTRIBUTE_DATA about;
    FILETIME began, ended, kernel, user;
    const HANDLE handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process);
    if (!handle) return false;
    const bool is_known = GetProcessTimes(handle, &began, &ended, &kernel, &user) && GetFileAttributesExW(file, GetFileExInfoStandard, &about);
    DWORD code = 0;
    const bool runs = GetExitCodeProcess(handle, &code) && code == STILL_ACTIVE;
    CloseHandle(handle);
    return is_known && runs && ticks(began) <= ticks(about.ftLastWriteTime);
}

static enum Holder holder_of(const WCHAR *data, DWORD *process, WCHAR program[static PATH_ROOM]) {
    WCHAR record[PATH_ROOM], folder[PATH_ROOM], versions[PATH_ROOM];
    if (!join(record, data, L"\\codevisor-server.sqlite.server-owner.json")) return Nobody;
    const long long owner = number_in(record, "\"pid\"");
    if (owner <= 0 || owner > UINT32_MAX || !wrote((DWORD)owner, record)) return Nobody;
    *process = (DWORD)owner;
    if (!program_of(*process, program) || !own_versions(folder, versions)) return PersonsServer;
    return is_within(program, versions) ? OurServer : PersonsServer;
}

static void end_process(DWORD process) {
    const HANDLE handle = OpenProcess(PROCESS_TERMINATE, FALSE, process);
    if (!handle) return;
    TerminateProcess(handle, 0);
    CloseHandle(handle);
}

static void find_git(void) {
    WCHAR git[PATH_ROOM], folder[MAX_PATH], path[PATH_ROOM], *all;
    const HKEY hives[] = {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    if (SearchPathW(nullptr, L"git.exe", nullptr, PATH_ROOM, git, nullptr)) return;
    for (size_t i = 0; i < ARRAYSIZE(hives); i++) {
        DWORD size = sizeof folder;
        if (RegGetValueW(hives[i], L"Software\\GitForWindows", L"InstallPath", RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, nullptr, folder, &size)) continue;
        if (!join(path, folder, L"\\cmd\\git.exe") || GetFileAttributesW(path) == INVALID_FILE_ATTRIBUTES) continue;
        const DWORD before = GetEnvironmentVariableW(L"PATH", nullptr, 0);
        const size_t room = before + wcslen(folder) + 8;
        if (!(all = calloc(room, sizeof *all))) return;
        if (before && GetEnvironmentVariableW(L"PATH", all, before)) wcscat_s(all, room, L";");
        wcscat_s(all, room, folder);
        wcscat_s(all, room, L"\\cmd");
        SetEnvironmentVariableW(L"PATH", all);
        free(all);
        return;
    }
}

static HANDLE open_log(void) {
    WCHAR logs[PATH_ROOM], file[PATH_ROOM], home[PATH_ROOM];
    if (!GetEnvironmentVariableW(L"CODEVISOR_LOGS_DIR", logs, PATH_ROOM)) {
        if (!GetEnvironmentVariableW(L"HOME", home, PATH_ROOM) && !GetEnvironmentVariableW(L"USERPROFILE", home, PATH_ROOM)) return INVALID_HANDLE_VALUE;
        if (!join(file, home, L"\\.codevisor") || !join(logs, file, L"\\logs")) return INVALID_HANDLE_VALUE;
        CreateDirectoryW(file, nullptr);
    }
    CreateDirectoryW(logs, nullptr);
    SECURITY_ATTRIBUTES inherited = {.nLength = sizeof inherited, .bInheritHandle = TRUE};
    if (!join(file, logs, L"\\server.log")) return INVALID_HANDLE_VALUE;
    return CreateFileW(file, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, &inherited, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
}

static bool create(const WCHAR *program, WCHAR *command, const WCHAR *folder) {
    HANDLE log = open_log();
    STARTUPINFOEXW how = {.StartupInfo = {.cb = sizeof how}};
    PROCESS_INFORMATION server;
    SIZE_T size = 0;
    DWORD flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    how.lpAttributeList = calloc(1, size);
    const bool has_log = log != INVALID_HANDLE_VALUE && how.lpAttributeList && InitializeProcThreadAttributeList(how.lpAttributeList, 1, 0, &size) &&
                         UpdateProcThreadAttribute(how.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &log, sizeof log, nullptr, nullptr);
    if (has_log) {
        flags |= EXTENDED_STARTUPINFO_PRESENT;
        how.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        how.StartupInfo.hStdOutput = how.StartupInfo.hStdError = log;
    } else how.StartupInfo.cb = sizeof how.StartupInfo;
    const bool runs = CreateProcessW(program, command, nullptr, nullptr, has_log, flags, nullptr, folder, &how.StartupInfo, &server);
    if (has_log) DeleteProcThreadAttributeList(how.lpAttributeList);
    free(how.lpAttributeList);
    if (log != INVALID_HANDLE_VALUE) CloseHandle(log);
    if (!runs) return false;
    CloseHandle(server.hThread);
    CloseHandle(server.hProcess);
    return true;
}

static enum Answer start(void) {
    WCHAR folder[PATH_ROOM], versions[PATH_ROOM], program[PATH_ROOM], other[PATH_ROOM], request[PATH_ROOM], command[4 * PATH_ROOM], name[NAME_ROOM];
    DWORD process, size = NAME_ROOM;
    if (!own_versions(folder, versions) || !join(program, folder, SERVER) || !join(request, g_data, L"\\app-update-request.json")) return Refused;
    const enum Holder holder = holder_of(g_data, &process, other);
    if (holder == PersonsServer || (holder == OurServer && !_wcsicmp(other, program))) return Started;
    if (holder == OurServer) end_process(process);
    SetEnvironmentVariableW(L"CODEVISOR_APP_HOSTED", L"1");
    SetEnvironmentVariableW(L"CODEVISOR_APP_UPDATE_REQUEST_PATH", request);
    find_git();
    const bool has_name = GetComputerNameExW(ComputerNamePhysicalDnsHostname, name, &size) && size;
    const int length = swprintf(command, ARRAYSIZE(command),
                                L"\"%ls\" serve --host 127.0.0.1 --db \"%ls\\codevisor-server.sqlite\" --upgrade-status \"%ls\\data-upgrade.json\" "
                                L"--auth token --kind local --service-managed 1%ls%ls%ls",
                                program, g_data, g_data, has_name ? L" --name \"" : L"", has_name ? name : L"", has_name ? L"\"" : L"");
    return length > 0 && create(program, command, folder) ? Started : Refused;
}

static DWORD WINAPI start_beside(void *) {
    atomic_store(&g_answer, start());
    return 0;
}

void installed_start_agent(const uint8_t *data, size_t length) {
    atomic_store(&g_answer, Pending);
    const HANDLE thread = copy_path(g_data, data, length) ? CreateThread(nullptr, 0, start_beside, nullptr, 0, nullptr) : nullptr;
    if (thread) CloseHandle(thread);
    else atomic_store(&g_answer, Refused);
}

int64_t installed_agent_answer(void) { return atomic_load(&g_answer); }

int64_t installed_has_own_server(const uint8_t *data, size_t length) {
    WCHAR folder[PATH_ROOM], program[PATH_ROOM];
    DWORD process;
    return copy_path(folder, data, length) && holder_of(folder, &process, program) == PersonsServer;
}

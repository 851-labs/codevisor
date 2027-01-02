#include "place.h"

#define COBJMACROS
#include <initguid.h>
#include <shlobj.h>
#include <propsys.h>
#include <propkey.h>
#include <shellapi.h>
#include <tlhelp32.h>

enum Problem { Fine, Unusable, BadWords, Missing, StillOpen };
enum { LONGEST_END_MS = 5000, LONGEST_WAIT_MS = 60000, MOST_ROUNDS = 5 };

static bool version_of(WCHAR out[static PATH_ROOM], const WCHAR *root, long long build) {
    return build > 0 && swprintf(out, PATH_ROOM, L"%ls" VERSIONS L"%lld", root, build) > 0 && build_in(out) == build;
}

static bool newest_version(WCHAR out[static PATH_ROOM], const WCHAR *root) {
    WCHAR all[PATH_ROOM];
    WIN32_FIND_DATAW found;
    long long newest = 0;
    if (!join(all, root, VERSIONS L"*")) return false;
    const HANDLE search = FindFirstFileW(all, &found);
    if (search == INVALID_HANDLE_VALUE) return false;
    do {
        const long long build = wcstoll(wcsrchr(found.cFileName, L'-') + 1, nullptr, 10);
        if (build > newest && version_of(all, root, build)) newest = build;
    } while (FindNextFileW(search, &found));
    FindClose(search);
    return version_of(out, root, newest);
}

static bool choose_version(WCHAR out[static PATH_ROOM], const WCHAR *root) {
    WCHAR pointer[PATH_ROOM];
    return (join(pointer, root, L"\\windows-build") && version_of(out, root, number_in(pointer, nullptr))) ||
           newest_version(out, root);
}

static enum Problem start(const WCHAR *root) {
    WCHAR folder[PATH_ROOM], program[PATH_ROOM], command[PATH_ROOM + 2];
    if (!choose_version(folder, root) || !join(program, folder, APP)) return Missing;
    swprintf(command, ARRAYSIZE(command), L"\"%ls\"", program);
    STARTUPINFOW how = {.cb = sizeof how};
    PROCESS_INFORMATION app;
    if (!CreateProcessW(program, command, nullptr, nullptr, FALSE, 0, nullptr, folder, &how, &app)) return Missing;
    AllowSetForegroundWindow(app.dwProcessId);
    CloseHandle(app.hThread);
    CloseHandle(app.hProcess);
    return Fine;
}

static bool is_link(const WCHAR *link) {
    static const WCHAR scheme[] = L"codevisor://", letters[] = L"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
    static const WCHAR workspace[] = L"codevisor://workspace/";
    if (!wcscmp(link, scheme) || !wcscmp(link, L"codevisor:///")) return true;
    if (wcsncmp(link, workspace, wcslen(workspace))) return false;
    const WCHAR *name = link + wcslen(workspace);
    return *name && wcslen(name) <= 128 && name[wcsspn(name, letters)] == 0 && SetEnvironmentVariableW(L"CODEVISOR_OPEN", name);
}

static enum Problem make_shortcut(const WCHAR *file, const WCHAR *program) {
    IShellLinkW *link = nullptr;
    IPropertyStore *properties = nullptr;
    IPersistFile *saved = nullptr;
    PROPVARIANT identity = {.vt = VT_LPWSTR, .pwszVal = IDENTITY};
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return Unusable;
    const bool is_made =
        SUCCEEDED(CoCreateInstance(&CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&link)) &&
        SUCCEEDED(IShellLinkW_SetPath(link, program)) && SUCCEEDED(IShellLinkW_SetDescription(link, L"Codevisor")) &&
        SUCCEEDED(IShellLinkW_QueryInterface(link, &IID_IPropertyStore, (void **)&properties)) &&
        SUCCEEDED(IPropertyStore_SetValue(properties, &PKEY_AppUserModel_ID, &identity)) &&
        SUCCEEDED(IPropertyStore_Commit(properties)) &&
        SUCCEEDED(IShellLinkW_QueryInterface(link, &IID_IPersistFile, (void **)&saved)) &&
        SUCCEEDED(IPersistFile_Save(saved, file, TRUE));
    if (saved) IPersistFile_Release(saved);
    if (properties) IPropertyStore_Release(properties);
    if (link) IShellLinkW_Release(link);
    CoUninitialize();
    return is_made ? Fine : Unusable;
}

typedef enum { NothingRuns, AppIsOpen, Ended } Round;
static Round end_what_runs(const WCHAR *versions) {
    WCHAR path[PATH_ROOM];
    PROCESSENTRY32W entry = {.dwSize = sizeof entry};
    const HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (all == INVALID_HANDLE_VALUE) return NothingRuns;
    Round round = NothingRuns;
    for (BOOL more = Process32FirstW(all, &entry); more; more = Process32NextW(all, &entry))
        if (program_of(entry.th32ProcessID, path) && is_within(path, versions) && !_wcsicmp(wcsrchr(path, L'\\'), L"\\Codevisor.exe"))
            round = AppIsOpen;
    for (BOOL more = Process32FirstW(all, &entry); more && round != AppIsOpen; more = Process32NextW(all, &entry)) {
        if (!program_of(entry.th32ProcessID, path) || !is_within(path, versions)) continue;
        const HANDLE process = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, entry.th32ProcessID);
        if (!process) continue;
        round = Ended;
        TerminateProcess(process, 0);
        WaitForSingleObject(process, LONGEST_END_MS);
        CloseHandle(process);
    }
    CloseHandle(all);
    return round;
}

static enum Problem end_programs(const WCHAR *root) {
    WCHAR versions[PATH_ROOM];
    if (!join(versions, root, L"\\versions")) return Unusable;
    for (int rounds = 0; rounds < MOST_ROUNDS; rounds++) {
        const Round round = end_what_runs(versions);
        if (round != Ended) return round == AppIsOpen ? StillOpen : Fine;
    }
    return Fine;
}

static void wait_for(DWORD process) {
    const HANDLE handle = OpenProcess(SYNCHRONIZE, FALSE, process);
    if (!handle) return;
    WaitForSingleObject(handle, LONGEST_WAIT_MS);
    CloseHandle(handle);
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    WCHAR program[PATH_ROOM], root[PATH_ROOM];
    const DWORD length = GetModuleFileNameW(nullptr, program, PATH_ROOM);
    int count;
    WCHAR **words = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!length || length == PATH_ROOM || !words) return Unusable;
    wcscpy_s(root, PATH_ROOM, program);
    leave(root, 1);
    if (count == 2 && !wcscmp(words[1], L"--end")) return end_programs(root);
    if (count == 3 && !wcscmp(words[1], L"--shortcut")) return make_shortcut(words[2], program);
    if (count == 3 && !wcscmp(words[1], L"--after")) {
        wait_for(wcstoul(words[2], nullptr, 10));
        return start(root);
    }
    const bool has_link = count == 3 && !wcscmp(words[1], L"--url") && is_link(words[2]);
    return count == 1 || has_link ? start(root) : BadWords;
}

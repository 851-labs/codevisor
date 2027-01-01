// Local Windows bundle. The launcher leaves as soon as the client owns the session.
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shlobj.h>
#include <propkey.h>
#include <shellapi.h>
#include <map>
#include <string>

using std::wstring;
static constexpr wchar_t identity[] = L"Codevisor.Desktop.Local";

#ifdef INSTALLED_BUILD
#include <fstream>
#include <winrt/Windows.Data.Json.h>

// Match updater-blood's Place.Pointer. The copy that came with setup is
// permanent, including when the updater rolls back by removing the pointer.
static std::string read_small(const wstring &path) {
    std::ifstream file(path, std::ios::binary);
    char data[16384];
    file.read(data, sizeof(data));
    return file.eof() ? std::string(data, file.gcount()) : "";
}

static wstring version(const wstring &root) {
    const auto prefix = root + L"\\versions\\windows-";
    const auto installed = prefix + std::to_wstring(INSTALLED_BUILD);
    auto pointer = read_small(root + L"\\windows-build");
    auto first = pointer.find_first_not_of(" \r\n\t");
    if (first == std::string::npos) return installed;
    pointer = pointer.substr(first, pointer.find_last_not_of(" \r\n\t") - first + 1);
    if (pointer.find_first_not_of("0123456789") != std::string::npos) return installed;
    auto build = _strtoui64(pointer.c_str(), nullptr, 10);
    if (build <= INSTALLED_BUILD || build > 9007199254740991ULL) return installed;
    auto folder = prefix + std::to_wstring(build);
    try {
        winrt::init_apartment();
        auto info = winrt::Windows::Data::Json::JsonObject::Parse(
            winrt::to_hstring(read_small(folder + L"\\BUILD.json")));
        if (info.GetNamedNumber(L"buildNumber") == double(build) &&
            GetFileAttributesW((folder + L"\\Codevisor.exe").c_str()) != INVALID_FILE_ATTRIBUTES) return folder;
    } catch (const winrt::hresult_error &) {
        // A missing or incomplete update must never strand the installation.
    }
    return installed;
}

static bool shortcut(const wchar_t *file, const wchar_t *program) {
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return false;
    IShellLinkW *link = nullptr;
    IPropertyStore *props = nullptr;
    IPersistFile *save = nullptr;
    PROPVARIANT value = {};
    value.vt = VT_LPWSTR;
    value.pwszVal = const_cast<wchar_t *>(identity);
    bool ok = SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&link)))
        && SUCCEEDED(link->SetPath(program)) && SUCCEEDED(link->SetDescription(L"Codevisor"))
        && SUCCEEDED(link->QueryInterface(IID_PPV_ARGS(&props)))
        && SUCCEEDED(props->SetValue(PKEY_AppUserModel_ID, value)) && SUCCEEDED(props->Commit())
        && SUCCEEDED(link->QueryInterface(IID_PPV_ARGS(&save))) && SUCCEEDED(save->Save(file, TRUE));
    if (save) save->Release();
    if (props) props->Release();
    if (link) link->Release();
    CoUninitialize();
    return ok;
}

// Wait only for the version's bootstrap, so a second invocation can report a failed activation.
static int launch(const wstring &root, const wstring &id) {
    const auto program = root + L"\\Codevisor.exe";
    wstring command = L"\"" + program + L"\"";
    if (!id.empty()) command += L" --url codevisor://workspace/" + id;
    STARTUPINFOW si = {sizeof(si)};
    PROCESS_INFORMATION pi = {};
    if (!CreateProcessW(program.c_str(), command.data(), nullptr, nullptr, FALSE, 0, nullptr,
                        root.c_str(), &si, &pi)) return 5;
    CloseHandle(pi.hThread);
    DWORD result = 5;
    if (WaitForSingleObject(pi.hProcess, INFINITE) == WAIT_OBJECT_0)
        GetExitCodeProcess(pi.hProcess, &result);
    CloseHandle(pi.hProcess);
    return int(result);
}
#endif

// Only an opaque workspace id may reach --open. Never forward a raw URL or extra arguments.
static bool target(const wstring &url, wstring &id) {
    // ShellExecute canonicalizes a URI with an empty authority to three slashes.
    if (url == L"codevisor://" || url == L"codevisor:///") return true;
    wstring prefix = L"codevisor://workspace/";
    if (url.compare(0, prefix.size(), prefix)) return false;
    id = url.substr(prefix.size());
    return !id.empty() && id.size() <= 128 &&
        id.find_first_not_of(L"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-") == wstring::npos;
}

#ifndef INSTALLED_BUILD
static constexpr ULONG_PTR activation = 0x43564c31;
static bool forward(const wstring &program, const wstring &id) {
    for (int tries = 0; tries < 200; ++tries) {
        HWND hwnd = nullptr;
        while ((hwnd = FindWindowExW(nullptr, hwnd, L"BloodUiWindowClass", nullptr))) {
            DWORD pid = 0;
            GetWindowThreadProcessId(hwnd, &pid);
            HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if (!h) continue;
            wchar_t exe[32768];
            DWORD n = ARRAYSIZE(exe);
            bool ours = QueryFullProcessImageNameW(h, 0, exe, &n) && !_wcsicmp(exe, program.c_str());
            CloseHandle(h);
            if (!ours) continue;
            AllowSetForegroundWindow(pid);
            COPYDATASTRUCT data = {activation, DWORD(id.size() * sizeof(wchar_t)), (void *)id.data()};
            DWORD_PTR reply = 0;
            if (!SendMessageTimeoutW(hwnd, WM_COPYDATA, 0, (LPARAM)&data, SMTO_ABORTIFHUNG, 2000, &reply))
                return false;
            if (reply) return true;
        }
        Sleep(50);
    }
    return false;
}

using Environment = std::map<wstring, wstring>;

// The app must launch with a Windows-only PATH. Only the server and its children
// need the Git command. Never import the parent shell's directories or credentials.
static void add_git(Environment &env) {
    for (HKEY hive : {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE}) {
        wchar_t folder[32768];
        DWORD size = sizeof(folder);
        if (RegGetValueW(hive, L"Software\\GitForWindows", L"InstallPath",
                         RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, nullptr, folder, &size) != ERROR_SUCCESS)
            continue;
        wstring path(folder);
        if (path.size() < 3 || path[1] != L':' || path[2] != L'\\' || path.find_first_of(L";\"") != wstring::npos)
            continue;
        path += L"\\cmd";
        DWORD attrs = GetFileAttributesW((path + L"\\git.exe").c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_DIRECTORY)) continue;
        env[L"PATH"] += L";" + path;
        return;
    }
}

// The unsigned rehearsal must not pick up a management server's profile or sign-ins.
static Environment isolated(const wstring &base) {
    wchar_t windows[MAX_PATH], system[MAX_PATH];
    UINT a = GetWindowsDirectoryW(windows, MAX_PATH), b = GetSystemDirectoryW(system, MAX_PATH);
    if (!a || a >= MAX_PATH || !b || b >= MAX_PATH) return {};
    const wstring home = base + L"\\Profile";
    const wstring temp = home + L"\\Temp";
    // Common file dialogs start at the profile's Desktop even in a fresh local rehearsal.
    for (const auto &dir : {temp, home + L"\\Desktop"}) {
        DWORD result = SHCreateDirectoryExW(nullptr, dir.c_str(), nullptr);
        if (result != ERROR_SUCCESS && result != ERROR_ALREADY_EXISTS) return {};
    }
    return {
        {L"APPDATA", home}, {L"CODEVISOR_CLOUD_URL", L"http://127.0.0.1:1"},
        {L"CODEVISOR_DATA_DIR", base + L"\\Data"}, {L"CODEVISOR_LOGS_DIR", base + L"\\Logs"},
        {L"CODEVISOR_NATIVE_MESSAGING_DIRS", base + L"\\Hosts"},
        {L"CODEVISOR_RELEASE_BASE_URL", L"http://127.0.0.1:1"},
        {L"COMSPEC", wstring(system) + L"\\cmd.exe"}, {L"HOME", home}, {L"LOCALAPPDATA", home},
        {L"MISO_PERSON_HOME", home}, {L"PATH", wstring(system) + L";" + windows},
        {L"SYSTEMROOT", windows}, {L"TEMP", temp}, {L"TMP", temp}, {L"TMPDIR", temp},
        {L"USERPROFILE", home}, {L"WINDIR", windows}
    };
}

static DWORD start(const wstring &program, const wstring &args, const wstring &root, BOOL inherit,
                   const Environment &env) {
    STARTUPINFOW si = {sizeof(si)};
    PROCESS_INFORMATION pi = {};
    wstring command = L"\"" + program + L"\" " + args;
    wstring block;
    for (const auto &[name, value] : env) {
        block += name + L"=" + value;
        block.push_back(0);
    }
    if (!CreateProcessW(program.c_str(), command.data(), nullptr, nullptr, inherit,
                        CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, block.data(), root.c_str(), &si, &pi)) return 0;
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return pi.dwProcessId;
}
#endif

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    wchar_t exe[32768];
    DWORD length = GetModuleFileNameW(nullptr, exe, ARRAYSIZE(exe));
    if (!length || length == ARRAYSIZE(exe)) return 1;
    wstring root(exe, wcsrchr(exe, L'\\') - exe);
    int argc;
    auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv) return 1;
#ifdef INSTALLED_BUILD
    if (argc == 3 && !wcscmp(argv[1], L"--shortcut")) return shortcut(argv[2], exe) ? 0 : 1;
#endif
    wstring id;
    if (argc != 1 && !(argc == 3 && !wcscmp(argv[1], L"--url") && target(argv[2], id))) return 2;
    LocalFree(argv);
#ifdef INSTALLED_BUILD
    return launch(version(root), id);
#else
    wstring client = root + L"\\bin\\Codevisor.exe";
    SECURITY_ATTRIBUTES sa = {sizeof(sa), nullptr, TRUE};
    HANDLE instance = CreateMutexW(&sa, FALSE, L"Local\\Codevisor.Desktop.Local");
    if (!instance) return 3;
    if (GetLastError() == ERROR_ALREADY_EXISTS) return forward(client, id) ? 0 : 4;

    // The unsigned rehearsal never adopts a signed-in installation's databases.
    wchar_t record[32768];
    DWORD n = GetEnvironmentVariableW(L"CODEVISOR_LOCAL_REHEARSAL", record, ARRAYSIZE(record));
    if (n >= ARRAYSIZE(record)) return 8;
    wstring base;
    if (n) {
        const wchar_t *slash = wcsrchr(record, L'\\');
        if (!slash) return 8;
        base.assign(record, slash - record);
    } else {
        wchar_t folder[MAX_PATH];
        if (FAILED(SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, folder))) return 8;
        base = wstring(folder) + L"\\Codevisor Local";
    }
    Environment env = isolated(base);
    if (env.empty()) return 8;
    env[L"CODEVISOR_DESKTOP_ID"] = identity;
    wstring args = id.empty() ? L"" : L"--open " + id;
    if (n) {
        if (!GetEnvironmentVariableW(L"CODEVISOR_TRIAL_WINDOW", nullptr, 0))
            args += L" --headless --listen localbundle";
        env[L"MISO_BACKGROUND"] = L"1";
        env[L"MISO_ROOT"] = base;
        env[L"TMPDIR"] = base;
        env[L"UI_GPU"] = L"software";
    }
    if (n && GetEnvironmentVariableW(L"CODEVISOR_REHEARSAL_SAMPLES", nullptr, 0)) {
        args += L" --samples";
    } else {
        const wstring &data = env.at(L"CODEVISOR_DATA_DIR");
        args += L" --server-data \"" + data + L"\" --cache \"" + data + L"\\DesktopCache\"";
    }
    DWORD pid = start(client, args, root, TRUE, env);
    if (!pid) return 5;
    env.erase(L"CODEVISOR_DESKTOP_ID");
    add_git(env);
    env[L"CODEVISOR_BLOOD_RUNNER"] = root + L"\\libexec\\codevisor-runner.exe";
    DWORD server = start(root + L"\\bin\\codevisor-server.exe",
                 L"serve --host 127.0.0.1 --port 0 --direct-path disabled --app-owned 1 --owner-pid " + std::to_wstring(pid),
                 root, FALSE, env);
    if (!server) return 6;
    if (n) {
        HANDLE file = CreateFileW(record, GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file == INVALID_HANDLE_VALUE) return 7;
        std::string ids = std::to_string(pid) + "\n" + std::to_string(server);
        DWORD wrote;
        bool ok = WriteFile(file, ids.data(), DWORD(ids.size()), &wrote, nullptr) && wrote == ids.size();
        CloseHandle(file);
        if (!ok) return 7;
    }
    return 0;
#endif
}

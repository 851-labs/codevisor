#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dbghelp.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t kernel;
static unsigned graphics;
#define CV_SYSTEM_CONTEXT
#include "../linux/record.h"

extern uint32_t ui_renderer_vendor(void);
uint32_t cv_report_no_vendor(void) { return 0; }
#if defined(_M_ARM64) || defined(_M_X64)
#pragma comment(linker, "/alternatename:ui_renderer_vendor=cv_report_no_vendor")
#endif

static HANDLE pending = INVALID_HANDLE_VALUE;
static LPTOP_LEVEL_EXCEPTION_FILTER previous;
static wchar_t file[32768];
static LONG64 steps;
static LONG flags;
static LONG64 server;
static uint64_t build;
static HANDLE window, timer;

static uint64_t system_version(void) {
    typedef LONG(WINAPI *GetVersionOf)(OSVERSIONINFOW *);
    const GetVersionOf get = (GetVersionOf)(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion");
    OSVERSIONINFOW v = {.dwOSVersionInfoSize = sizeof v};
    if (!get || get(&v) || v.dwBuildNumber >= 1000000) return 0;
    return (v.dwMajorVersion * 1000000ULL + v.dwMinorVersion) * 1000000ULL + v.dwBuildNumber + 1;
}
static unsigned adapter(void) {
    switch (ui_renderer_vendor()) {
        case 0x1002: return 1;
        case 0x8086: return 2;
        case 0x10de: return 3;
        case UINT32_MAX: return 4;
        default: return 0;
    }
}
static size_t trace(char record[1024], CONTEXT context, unsigned kind) {
    uint32_t frames[64];
    unsigned count = 0;
    uintptr_t base = (uintptr_t)GetModuleHandleW(NULL);
    const IMAGE_DOS_HEADER *dos = (const void *)base;
    const IMAGE_NT_HEADERS *image = (const void *)(base + dos->e_lfanew);
    for (unsigned i = 0; i < 64; i++) {
#ifdef _M_ARM64
        DWORD64 pc = context.Pc;
#else
        DWORD64 pc = context.Rip;
#endif
        if (!pc && i) break;
        if (pc >= base && pc - base < image->OptionalHeader.SizeOfImage)
            frames[count++] = (uint32_t)(pc - base);
        DWORD64 module;
        PRUNTIME_FUNCTION function = RtlLookupFunctionEntry(pc, &module, NULL);
        if (function) {
            void *data;
            DWORD64 frame;
            RtlVirtualUnwind(UNW_FLAG_NHANDLER, module, pc, function, &context, &data, &frame, NULL);
        } else {
#ifdef _M_ARM64
            if (context.Pc == context.Lr) break;
            context.Pc = context.Lr;
#else
            if (!ReadProcessMemory(GetCurrentProcess(), (void *)context.Rsp, &context.Rip, 8, NULL)) break;
            context.Rsp += 8;
#endif
        }
    }
    return encode(record, kind, build, InterlockedCompareExchange64(&steps, 0, 0), InterlockedCompareExchange(&flags, 0, 0),
                  InterlockedCompareExchange64(&server, 0, 0), frames, count);
}
uint64_t cv_report_failure(uint8_t kind, uint8_t *out, uint64_t room) {
    if (room < 1024 || pending == INVALID_HANDLE_VALUE) return 0;
    CONTEXT context;
    RtlCaptureContext(&context);
    return trace((char *)out, context, kind);
}
static void save(CONTEXT context, unsigned kind) {
    HANDLE fd = InterlockedExchangePointer(&pending, INVALID_HANDLE_VALUE);
    if (fd == INVALID_HANDLE_VALUE) return;
    char record[1024];
    DWORD length = (DWORD)trace(record, context, kind);
    DWORD written;
    WriteFile(fd, record, length, &written, NULL);
    CloseHandle(fd);
}
static LONG WINAPI failed(EXCEPTION_POINTERS *error) {
    save(*error->ContextRecord, 4);
    return previous ? previous(error) : EXCEPTION_CONTINUE_SEARCH;
}
void cv_report_fault(uint8_t kind) {
    CONTEXT context;
    RtlCaptureContext(&context);
    save(context, kind);
}
void blood_restore_abnormal_exit(void) { cv_report_fault(3); }
void cv_report_flags(uint8_t value) {
    InterlockedExchange(&flags, value);
}
void cv_report_server(uint64_t value) {
    InterlockedExchange64(&server, value);
}
void cv_report_note(uint8_t step) {
    if (step > 0 && step <= 36)
        InterlockedExchange64(&steps, ((uint64_t)InterlockedCompareExchange64(&steps, 0, 0) << 8) | step);
}
static volatile LONG64 deadline;
static void CALLBACK sample(void *arg, BOOLEAN fired) {
    (void)arg;
    (void)fired;
    LONG64 due = InterlockedCompareExchange64(&deadline, 0, 0);
    if (!due || GetTickCount64() < (ULONGLONG)due) return;
    if (SuspendThread(window) == (DWORD)-1) return;
    CONTEXT context = { .ContextFlags = CONTEXT_FULL };
    BOOL ok = GetThreadContext(window, &context);
    ResumeThread(window);
    if (ok && InterlockedCompareExchange64(&deadline, 0, due) == due) save(context, 5);
}
void cv_report_busy(int active) {
    if (!timer) return;
    InterlockedExchange64(&deadline, active ? GetTickCount64() + 5000 : 0);
    ChangeTimerQueueTimer(NULL, timer, active ? 5000 : INFINITE, 0);
}
int cv_report_start(const char *path, size_t length, uint64_t number) {
    if (window || !number || !length || length > INT_MAX || memchr(path, 0, length)) return 0;
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, (int)length, file, 32767);
    if (!n) return 0;
    file[n] = 0;
    if (!DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &window,
                         0, FALSE, DUPLICATE_SAME_ACCESS)) return 0;
    pending = CreateFileW(file, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    if (pending == INVALID_HANDLE_VALUE) {
        CloseHandle(window);
        window = NULL;
        return 0;
    }
    build = number;
    kernel = system_version();
    graphics = adapter();
    previous = SetUnhandledExceptionFilter(failed);
    CreateTimerQueueTimer(&timer, NULL, sample, NULL, INFINITE, 0, 0);
    return 1;
}
void cv_report_stop(void) {
    if (!window) return;
    SetUnhandledExceptionFilter(previous);
    if (timer) DeleteTimerQueueTimer(NULL, timer, INVALID_HANDLE_VALUE);
    timer = NULL;
    CloseHandle(window);
    window = NULL;
    HANDLE fd = InterlockedExchangePointer(&pending, INVALID_HANDLE_VALUE);
    if (fd != INVALID_HANDLE_VALUE) {
        CloseHandle(fd);
        DeleteFileW(file);
    }
    InterlockedExchange64(&steps, 0);
    cv_report_flags(0);
    cv_report_server(0);
}
static HANDLE open_beside(const wchar_t *name) {
    static wchar_t path[32768];
    const DWORD n = GetModuleFileNameW(NULL, path, 32768);
    wchar_t *const file = n && n < 32768 ? wcsrchr(path, L'\\') : NULL;
    if (!file || wcscpy_s(file + 1, (size_t)(path + 32768 - file - 1), name)) {
        SetLastError(ERROR_BAD_PATHNAME);
        return INVALID_HANDLE_VALUE;
    }
    return CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
}
static const char *names_of_package(void) {
    static char *names;
    static bool looked;
    if (looked) return names;
    looked = true;
    const HANDLE file = open_beside(L"Codevisor.names");
    LARGE_INTEGER size;
    DWORD got = 0;
    if (file == INVALID_HANDLE_VALUE) return NULL;
    if (GetFileSizeEx(file, &size) && size.QuadPart > 0 && size.QuadPart < (64 << 20))
        names = HeapAlloc(GetProcessHeap(), 0, (size_t)size.QuadPart + 1);
    const bool whole = names && ReadFile(file, names, (DWORD)size.QuadPart, &got, NULL) && got == size.QuadPart;
    CloseHandle(file);
    const uintptr_t base = (uintptr_t)GetModuleHandleW(NULL);
    const IMAGE_NT_HEADERS *image = (const void *)(base + ((const IMAGE_DOS_HEADER *)base)->e_lfanew);
    char first[64];
    sprintf_s(first, sizeof first, "codevisor-names %lx %lx\n", image->OptionalHeader.AddressOfEntryPoint, image->OptionalHeader.SizeOfImage);
    if (whole) names[got] = 0;
    if (whole && !strncmp(names, first, strlen(first))) return names;
    if (names) HeapFree(GetProcessHeap(), 0, names);
    return names = NULL;
}
static uint64_t name_from_package(const char *names, uint32_t pc, char *out, size_t room) {
    const char *found = NULL;
    for (const char *line = strchr(names, '\n'); line && *++line; line = strchr(line, '\n')) {
        char *name;
        if (strtoul(line, &name, 16) > pc) break;
        found = *name == ' ' ? name + 1 : NULL;
    }
    const size_t n = found ? strcspn(found, "\n") : 0;
    if (!n || n > room || n != strspn(found, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.")) return 0;
    memcpy(out, found, n);
    return n;
}
static uint64_t name_from_debugger(uint32_t pc, char *out, size_t room) {
    HANDLE process = GetCurrentProcess();
    if (!SymInitializeW(process, L"", FALSE)) return 0;
    wchar_t path[32768];
    DWORD length = GetModuleFileNameW(NULL, path, 32768);
    DWORD64 base = (DWORD64)GetModuleHandleW(NULL);
    size_t n = 0;
    if (length && length < 32768 && SymLoadModuleExW(process, NULL, path, NULL, base, 0, NULL, 0)) {
        union { SYMBOL_INFO info; char bytes[sizeof(SYMBOL_INFO) + MAX_SYM_NAME]; } storage;
        SYMBOL_INFO *symbol = &storage.info;
        memset(&storage, 0, sizeof storage);
        symbol->SizeOfStruct = sizeof *symbol;
        symbol->MaxNameLen = MAX_SYM_NAME;
        DWORD64 delta;
        if (SymFromAddr(process, base + pc, &delta, symbol) && symbol->ModBase == base) {
            const char *name = symbol->Name;
            if (!strncmp(name, "blood$client_", 13)) name += 13;
            n = strcspn(name, "$");
            if (n > room || n != strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.")) n = 0;
            memcpy(out, name, n);
        }
    }
    SymCleanup(process);
    return n;
}

uint64_t cv_report_symbol(uint32_t pc, char *out, size_t room) {
    const char *names = names_of_package();
    return names ? name_from_package(names, pc, out, room) : name_from_debugger(pc, out, room);
}

uint64_t cv_report_packaged(char *out, size_t room) {
    HANDLE fd = open_beside(L"report-build.json");
    if (fd == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_FILE_NOT_FOUND ? 0 : room;
    DWORD size = 0;
    BOOL ok = ReadFile(fd, out, (DWORD)room, &size, NULL);
    CloseHandle(fd);
    return ok && size ? size : room;
}

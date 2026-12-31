#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>

uint64_t drive_pipe_open(uint64_t pid) {
    if (!pid || pid > MAXDWORD)
        return 0;
    WCHAR name[64];
    swprintf_s(name, 64, L"\\\\.\\pipe\\codevisor-drive-%lu", (DWORD)pid);
    HANDLE h = CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
                           FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
    if (h == INVALID_HANDLE_VALUE)
        return 0;
    ULONG owner;
    if (!GetNamedPipeServerProcessId(h, &owner) || owner != pid) {
        CloseHandle(h);
        return 0;
    }
    return (uintptr_t)h;
}

void drive_pipe_close(uint64_t pipe) { CloseHandle((HANDLE)pipe); }

// A cancelled operation must finish before Windows releases the caller's buffer.
static DWORD finish(HANDLE pipe, OVERLAPPED *op, BOOL done, uint64_t seconds) {
    DWORD count = 0;
    if (done || GetLastError() == ERROR_IO_PENDING) {
        if (!GetOverlappedResultEx(pipe, op, &count, (DWORD)(seconds * 1000), FALSE)) {
            CancelIoEx(pipe, op);
            GetOverlappedResult(pipe, op, &count, TRUE);
            count = 0;
        }
    }
    CloseHandle(op->hEvent);
    return count;
}

uint64_t drive_pipe_write(uint64_t pipe, const uint8_t *bytes, uint64_t size, uint64_t seconds) {
    if (size > 65536)
        return 0;
    OVERLAPPED op = {.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL)};
    if (!op.hEvent)
        return 0;
    BOOL done = WriteFile((HANDLE)pipe, bytes, (DWORD)size, NULL, &op);
    return finish((HANDLE)pipe, &op, done, seconds) == size;
}

uint64_t drive_pipe_read(uint64_t pipe, uint8_t *bytes, uint64_t size, uint64_t seconds) {
    OVERLAPPED op = {.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL)};
    if (!op.hEvent)
        return 0;
    BOOL done = ReadFile((HANDLE)pipe, bytes, (DWORD)size, NULL, &op);
    return finish((HANDLE)pipe, &op, done, seconds);
}

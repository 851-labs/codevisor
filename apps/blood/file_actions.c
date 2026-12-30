#include <stdint.h>
#if defined(_WIN32)
#include <windows.h>
#endif

uint64_t codevisor_file_actions(void) {
    return 0;
}

uint64_t codevisor_tree_download(const uint8_t *paths, uint64_t length) {
    (void)paths;
    (void)length;
    return 0;
}

uint64_t codevisor_tree_result(uint64_t ticket) {
    (void)ticket;
    return 2;
}

uint64_t codevisor_download_image(const uint8_t *name, uint64_t nameLength,
                                 const uint8_t *data, uint64_t length) {
    (void)name;
    (void)nameLength;
    (void)data;
    (void)length;
    return 0;
}

uint64_t codevisor_share_image(uint64_t host, const uint8_t *name, uint64_t nameLength,
                              const uint8_t *data, uint64_t length) {
    (void)host;
    (void)name;
    (void)nameLength;
    (void)data;
    (void)length;
    return 0;
}

void codevisor_file_panel_ended(uint64_t host) {
    (void)host;
}

uint64_t codevisor_clipboard_revision(void) {
#if defined(_WIN32)
    HMODULE user32 = GetModuleHandleW(L"user32.dll");
    if (!user32) return 0;
    typedef DWORD (WINAPI *SequenceNumber)(void);
    SequenceNumber sequence = (SequenceNumber)GetProcAddress(user32, "GetClipboardSequenceNumber");
    if (!sequence) return 0;
    return sequence();
#else
    return 0;
#endif
}

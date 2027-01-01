#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

uint64_t cv_sound_permission(uint64_t action) { (void)action; return 4; }

static wchar_t *sound_path(const uint8_t *text, uint64_t n) {
    if (!n || n >= 32768 || memchr(text, 0, n)) return NULL;
    wchar_t *s = calloc(n + 1, sizeof(wchar_t));
    if (s && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)n, s, (int)n)) {
        free(s);
        return NULL;
    }
    return s;
}

static uint32_t little(const uint8_t *p) {
    return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24;
}
static void big(uint8_t *buf, uint64_t v, int width) {
    while (width) { buf[--width] = (uint8_t)v; v >>= 8; }
}
static uint64_t convert_wave(FILE *file, const wchar_t *target) {
    uint8_t head[16];
    if (fread(head, 1, 12, file) != 12 || memcmp(head, "RIFF", 4) || memcmp(head + 8, "WAVE", 4)) return 0;
    uint32_t channels = 0, rate = 0, size = 0;
    for (int i = 0; i < 128; i++) {
        if (fread(head, 1, 8, file) != 8) return 0;
        size = little(head + 4);
        if (!memcmp(head, "data", 4)) break;
        if (size > 16777216) return 0;
        if (!memcmp(head, "fmt ", 4)) {
            if (size < 16 || fread(head, 1, 16, file) != 16) return 0;
            if (head[0] != 1 || head[1] || head[3] || head[14] != 16 || head[15]) return 0;
            channels = head[2];
            rate = little(head + 4);
            size -= 16;
        }
        if (fseek(file, (long)(size + (size & 1)), SEEK_CUR) || i == 127) return 0;
    }
    if (!rate || rate > 192000 || !channels || channels > 2 || size % (2 * channels)) return 0;
    if (!size) return 3;
    if (size > rate * 10 * channels) return 2;
    uint8_t *data = malloc(size);
    if (!data || fread(data, 1, size, file) != size) { free(data); return 0; }
    uint8_t caf[68] = {0};
    memcpy(caf, "caff", 4);
    caf[5] = 1;
    memcpy(caf + 8, "desc", 4);
    caf[19] = 32;
    double frequency = rate;
    uint64_t bits;
    memcpy(&bits, &frequency, sizeof(bits));
    big(caf + 20, bits, 8);
    memcpy(caf + 28, "lpcm", 4);
    caf[35] = 2;
    caf[39] = 2 * channels;
    caf[43] = 1;
    caf[47] = channels;
    caf[51] = 16;
    memcpy(caf + 52, "data", 4);
    big(caf + 56, size + 4, 8);
    HANDLE out = CreateFileW(target, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    if (out == INVALID_HANDLE_VALUE) {
        DWORD why = GetLastError();
        free(data);
        return why == ERROR_FILE_EXISTS ? 5 : 4;
    }
    DWORD n;
    int ok = WriteFile(out, caf, sizeof(caf), &n, NULL) && n == sizeof(caf) &&
             WriteFile(out, data, size, &n, NULL) && n == size;
    CloseHandle(out);
    free(data);
    if (!ok) DeleteFileW(target);
    return ok ? 1 : 4;
}

uint64_t cv_sound_convert(const uint8_t *input, uint64_t n, const uint8_t *dest, uint64_t m) {
    wchar_t *source = sound_path(input, n), *path = sound_path(dest, m);
    FILE *f = NULL;
    if (source && path) _wfopen_s(&f, source, L"rb");
    uint64_t code = f ? convert_wave(f, path) : 0;
    if (f) fclose(f);
    free(source);
    free(path);
    return code;
}
void cv_sound_removed(const uint8_t *path, uint64_t n) { (void)path; (void)n; }

uint64_t cv_disk_access(uint64_t action) { (void)action; return 4; }

#include <stdio.h>
#include <stdint.h>
#include <string.h>

static uint64_t caf_uint(const uint8_t *p, unsigned n) {
    uint64_t v = 0;
    while (n--) v = (v << 8) | *p++;
    return v;
}

static void caf_play(FILE *f) {
    uint8_t header[52];
    if (fread(header, 1, 52, f) != 52 || memcmp(header, "caff", 4) || memcmp(header+8, "desc", 4) ||
        caf_uint(header+12, 8) != 32 || memcmp(header+28, "lpcm", 4) || caf_uint(header+48, 4) != 16 ||
        caf_uint(header+40, 4) != 1) return;
    uint64_t frequency = caf_uint(header+20, 8);
    double hz;
    memcpy(&hz, &frequency, 8);
    if (!(hz > 0 && hz <= 192000)) return;
    uint32_t rate = (uint32_t)hz, channels = (uint32_t)caf_uint(header+44, 4);
    if (!channels || channels > 2 || rate != hz || caf_uint(header+36, 4) != channels * 2) return;
    for (int i = 0; i < 128; i++) {
        uint8_t chunk[12];
        if (fread(chunk, 1, 12, f) != 12) return;
        uint64_t length = caf_uint(chunk+4, 8);
        if (length > 16777216) return;
        if (memcmp(chunk, "data", 4)) {
            if (fseek(f, (long)length, SEEK_CUR)) return;
            continue;
        }
        if (length <= 4 || fseek(f, 4, SEEK_CUR)) return;
        uint32_t size = (uint32_t)length - 4, whole = 36 + size, per_second = rate * channels * 2;
        if (size > per_second * 5 || size % (channels * 2)) return;
        uint8_t *wav = calloc(size + 44, 1);
        if (!wav) return;
        memcpy(wav, "RIFF", 4);
        memcpy(wav + 4, &whole, 4);
        memcpy(wav + 8, "WAVEfmt ", 8);
        wav[16] = 16;
        wav[20] = 1;
        wav[22] = (uint8_t)channels;
        memcpy(wav + 24, &rate, 4);
        memcpy(wav + 28, &per_second, 4);
        wav[32] = (uint8_t)(2 * channels);
        wav[34] = 16;
        memcpy(wav + 36, "data", 4);
        memcpy(wav + 40, &size, 4);
        if (fread(wav + 44, 1, size, f) == size) {
            if (!(header[35] & 2)) for (uint32_t j = 44; j < 44 + size; j += 2) {
                uint8_t t = wav[j]; wav[j] = wav[j + 1]; wav[j + 1] = t;
            }
            PlaySoundW((LPCWSTR)wav, NULL, SND_MEMORY | SND_SYNC | SND_NODEFAULT);
        }
        free(wav);
        return;
    }
}

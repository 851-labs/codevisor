#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t number_be(const uint8_t *p, unsigned bytes) {
    uint64_t value = 0;
    while (bytes--) value = (value << 8) | *p++;
    return value;
}

typedef struct {
    uint32_t rate, channels, size;
    uint8_t *bytes;
} AppleSound;

static int apple_pcm(FILE *f, AppleSound *out) {
    uint8_t head[40];
    if (fread(head, 1, 12, f) != 12) return 0;
    int caf = !memcmp(head, "caff", 4) && number_be(head + 4, 2) == 1;
    int aifc = !memcmp(head + 8, "AIFC", 4);
    if (caf) {
        if (fseek(f, 8, SEEK_SET)) return 0;
    } else if (memcmp(head, "FORM", 4) || (!aifc && memcmp(head + 8, "AIFF", 4))) return 0;

    uint32_t channels = 0, rate = 0, bits = 0, frames = 0;
    int little_endian = 0;
    for (int i = 0; i < 128; i++) {
        unsigned n = caf ? 12 : 8;
        if (fread(head, 1, n, f) != n) return 0;
        uint64_t length = number_be(head + 4, n - 4);
        if (length > 16777216) return 0;
        if (caf && !memcmp(head, "desc", 4)) {
            if (length != 32 || fread(head, 1, 32, f) != 32 || memcmp(head + 8, "lpcm", 4)) return 0;
            uint64_t raw = number_be(head, 8);
            double hz;
            memcpy(&hz, &raw, sizeof(hz));
            if (!(hz >= 1 && hz <= 192000) || (uint32_t)hz != hz) return 0;
            rate = (uint32_t)hz;
            channels = (uint32_t)number_be(head + 24, 4);
            bits = (uint32_t)number_be(head + 28, 4);
            if (number_be(head + 12, 4) & ~2ULL || number_be(head + 20, 4) != 1 ||
                number_be(head + 16, 4) != channels * (bits / 8)) return 0;
            little_endian = head[15] & 2;
            continue;
        }
        if (!caf && !memcmp(head, "COMM", 4)) {
            n = aifc ? 22 : 18;
            if (length < n || fread(head, 1, n, f) != n) return 0;
            channels = (uint32_t)number_be(head, 2);
            frames = (uint32_t)number_be(head + 2, 4);
            bits = (uint32_t)number_be(head + 6, 2);
            int exponent = (int)number_be(head + 8, 2) - 16383;
            uint64_t mantissa = number_be(head + 10, 8);
            if (exponent < 0 || exponent > 17 || !(mantissa >> 63)) return 0;
            rate = (uint32_t)(mantissa >> (63 - exponent));
            if (((uint64_t)rate << (63 - exponent)) != mantissa) return 0;
            little_endian = aifc && !memcmp(head + 18, "sowt", 4);
            if (aifc && !little_endian && memcmp(head + 18, "NONE", 4) && memcmp(head + 18, "twos", 4)) return 0;
            length -= n;
        } else if (!memcmp(head, caf ? "data" : "SSND", 4)) {
            n = caf ? 4 : 8;
            if (!channels || channels > 2 || !rate || rate > 192000 ||
                (bits != 16 && bits != 24 && bits != 32) || length < n || fread(head, 1, n, f) != n) return 0;
            length -= n;
            if (!caf) {
                uint32_t offset = (uint32_t)number_be(head, 4);
                if (offset > length || fseek(f, (long)offset, SEEK_CUR)) return 0;
                length -= offset;
            }
            unsigned width = bits / 8;
            if (length % (channels * width) || (!caf && length / (channels * width) != frames)) return 0;
            if (!length) return 3;
            if (length / (channels * width) > rate * 5) return 2;
            uint8_t *data = malloc((size_t)length);
            if (!data) return 4;
            if (fread(data, 1, (size_t)length, f) != length) { free(data); return 0; }
            for (size_t k = 0; k < length / width; k++) {
                uint8_t lo = data[k * width + (little_endian ? width - 2 : 1)];
                uint8_t hi = data[k * width + (little_endian ? width - 1 : 0)];
                data[2 * k] = lo;
                data[2 * k + 1] = hi;
            }
            *out = (AppleSound){rate, channels, (uint32_t)(length / width * 2), data};
            return 1;
        }
        if (fseek(f, (long)(length + (!caf && (length & 1))), SEEK_CUR)) return 0;
    }
    return 0;
}

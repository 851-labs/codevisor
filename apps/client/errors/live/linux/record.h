#pragma once
#include <stdint.h>
#include <stddef.h>

static void decimal(char **out, uint64_t n) {
    char digits[20];
    int i = 0;
    do { digits[i++] = '0' + n % 10; n /= 10; } while (n);
    while (i) *(*out)++ = digits[--i];
}
static void put(char **out, const char *literal) {
    while (*literal) *(*out)++ = *literal++;
}
static uint64_t version;
void cv_report_version(uint64_t value) { version = value; }
static size_t encode(char record[1024], unsigned kind, uint64_t build, uint64_t trail, unsigned flags, uint64_t server,
                     const uint32_t *frames, unsigned length) {
    char *p = record;
    put(&p, "{\"kind\":");
    decimal(&p, kind);
    put(&p, ",\"build\":");
    decimal(&p, build);
    put(&p, ",\"version\":");
    decimal(&p, version);
    put(&p, ",\"flags\":");
    decimal(&p, flags);
    put(&p, ",\"server\":");
    decimal(&p, server);
#ifdef CV_SYSTEM_CONTEXT
    put(&p, ",\"kernel\":");
    decimal(&p, kernel);
    put(&p, ",\"adapter\":");
    decimal(&p, graphics);
#endif
    put(&p, ",\"steps\":[");
    int count = 0;
    for (int shift = 56; shift >= 0; shift -= 8) {
        unsigned step = (trail >> shift) & 255;
        if (step) {
            if (count++) *p++ = ',';
            decimal(&p, step);
        }
    }
    put(&p, "],\"frames\":[");
    for (unsigned i = 0; i < length && i < 64; i++) {
        if (i) *p++ = ',';
        decimal(&p, frames[i]);
    }
    put(&p, "]}");
    return (size_t)(p - record);
}

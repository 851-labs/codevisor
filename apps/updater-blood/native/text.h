#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum { TEXT_ROOM = 4096 };

static inline int text_from(const uint8_t *bytes, size_t length, char *text) {
    if (length == 0 || length >= TEXT_ROOM) return -1;
    memcpy(text, bytes, length);
    text[length] = 0;
    return 0;
}

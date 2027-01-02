// What Chromium said to whoever drives a page over its protocol for developers, in order, until native.blood reads it.
#pragma once
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct Said { struct Said *next; size_t size; char text[]; } Said;
typedef struct { Said *first, *last; } Heard;

static inline void keep_said(Heard *heard, const void *text, size_t size) {
    Said *said = malloc(sizeof *said + size);
    if (!said) return;
    *said = (Said){.size = size};
    memcpy(said->text, text, size);
    if (heard->last) heard->last->next = said;
    else heard->first = said;
    heard->last = said;
}
// The size of the next one, or 0. It counts as read only if there was room for it.
static inline uint64_t take_said(Heard *heard, uint8_t *out, size_t capacity) {
    Said *said = heard->first;
    if (!said) return 0;
    const size_t size = said->size;
    if (size > capacity) return size;
    memcpy(out, said->text, size);
    heard->first = said->next;
    if (!heard->first) heard->last = NULL;
    free(said);
    return size;
}
static inline void forget_said(Heard *heard) {
    for (Said *said; (said = heard->first);) {
        heard->first = said->next;
        free(said);
    }
    heard->last = NULL;
}

// A number that the driver gives to a question. Those below it are the client's own.
#define DRIVER_NUMBER 1000000000
// Whether the message is an answer to the driver, or an event of a session that it has: Chromium writes the number first
// and the session last.
static inline int is_for_driver(const char *text, size_t size) {
    static const char answer[] = "{\"id\":", session[] = "\"sessionId\":\"";
    char number[16] = "";
    if (size > sizeof answer - 1 + sizeof number && !memcmp(text, answer, sizeof answer - 1)) {
        memcpy(number, text + sizeof answer - 1, sizeof number - 1);
        return strtoll(number, NULL, 10) >= DRIVER_NUMBER;
    }
    if (size < sizeof session + 2 || text[size - 1] != '}' || text[size - 2] != '"') return 0;
    size_t at = size - 2;
    while (at && text[at - 1] != '"') at--;
    return at >= sizeof session - 1 && !memcmp(text + at - (sizeof session - 1), session, sizeof session - 1);
}

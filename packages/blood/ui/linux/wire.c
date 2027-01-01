#include "wire.h"
#include "../ui_ime.h"
#include <stdlib.h>
#include <string.h>

bool bytes_add(Bytes *b, const void *from, size_t len) {
    if (len > SIZE_MAX / 4u - b->len) return false;
    if (b->len + len + 1u > b->room) {
        const size_t room = (b->len + len) * 2u + 64u;
        uint8_t *grown = realloc(b->at, room);
        if (!grown) return false;
        b->at = grown;
        b->room = room;
    }
    if (len) memcpy(b->at + b->len, from, len);
    b->len += len;
    b->at[b->len] = 0; // So that text in it ends.
    return true;
}
bool bytes_add_number(Bytes *b, uint32_t n) { return bytes_add(b, (const uint8_t[4]){ (uint8_t)n, (uint8_t)(n >> 8), (uint8_t)(n >> 16), (uint8_t)(n >> 24) }, 4u); }
bool bytes_add_text(Bytes *b, const char *text, size_t len) { return len <= UINT32_MAX && bytes_add_number(b, (uint32_t)len) && bytes_add(b, text, len); }
void bytes_free(Bytes *b) {
    free(b->at);
    *b = (Bytes){ 0 };
}

Wire wire_of(const uint8_t *bytes, size_t len) { return bytes ? (Wire){ .at = bytes, .end = bytes + len } : (Wire){ .state = WIRE_DAMAGED }; }
static const uint8_t *take(Wire *w, size_t len) {
    if (w->state == WIRE_DAMAGED || len > (size_t)(w->end - w->at)) {
        w->state = WIRE_DAMAGED;
        w->at = w->end;
        return NULL;
    }
    const uint8_t *at = w->at;
    w->at += len;
    return at;
}
uint32_t wire_number(Wire *w) {
    const uint8_t *at = take(w, 4u);
    return at ? (uint32_t)at[0] | (uint32_t)at[1] << 8 | (uint32_t)at[2] << 16 | (uint32_t)at[3] << 24 : 0u;
}
bool wire_struct(Wire *w, void *out, size_t size) {
    const uint8_t *at = take(w, size);
    if (at) memcpy(out, at, size); else memset(out, 0, size);
    return at != NULL;
}
Words wire_words_of(Wire *w, size_t len) {
    const uint8_t *at = take(w, len);
    return at ? (Words){ (const char *)at, len } : (Words){ 0 };
}
Words wire_words(Wire *w) { return wire_words_of(w, wire_number(w)); }
char *words_copy(Words w) {
    const bool good = w.len && !memchr(w.at, 0, w.len) && ui_utf8_clamp((const uint8_t *)w.at, w.len, w.len) == w.len;
    char *text = good ? malloc(w.len + 1u) : NULL;
    if (!text) return NULL;
    memcpy(text, w.at, w.len);
    text[w.len] = 0;
    return text;
}

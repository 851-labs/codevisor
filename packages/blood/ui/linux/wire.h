// Bytes that grow, and the messages that the app and the host send each other: numbers of four bytes, and text after its
// length.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct { uint8_t *at; size_t len, room; } Bytes;
// Nothing is added where there is no room for all of it.
bool bytes_add(Bytes *b, const void *from, size_t len);
bool bytes_add_number(Bytes *b, uint32_t n);
bool bytes_add_text(Bytes *b, const char *text, size_t len); // After its length.
void bytes_free(Bytes *b);

typedef struct { const uint8_t *at, *end; enum { WIRE_GOOD, WIRE_DAMAGED } state; } Wire;
typedef struct { const char *at; size_t len; } Words;
Wire wire_of(const uint8_t *bytes, size_t len);
uint32_t wire_number(Wire *w);
bool wire_struct(Wire *w, void *out, size_t size);
Words wire_words(Wire *w); // After their length.
Words wire_words_of(Wire *w, size_t len);
// A copy of them that ends, or NULL when they are empty or no text.
char *words_copy(Words w);

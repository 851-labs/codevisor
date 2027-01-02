#include "page.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void put_bytes(Text *t, const void *bytes, size_t size) {
    if (t->size + size + 1 > t->room) {
        const size_t room = 2 * (t->size + size) + 64;
        char *text = realloc(t->text, room);
        if (!text) return;
        t->text = text;
        t->room = room;
    }
    memcpy(t->text + t->size, bytes, size);
    t->size += size;
    t->text[t->size] = 0;
}
void put(Text *t, const char *more) { put_bytes(t, more, strlen(more)); }
void put_number(Text *t, long long number) {
    char text[32];
    put_bytes(t, text, (size_t)snprintf(text, sizeof text, "%lld", number));
}
void put_quoted(Text *t, const char *utf8) {
    put(t, "\"");
    const unsigned char *from = (const unsigned char *)(utf8 ? utf8 : ""), *c = from;
    for (; *c; c++) {
        char escaped[8];
        if (*c >= 0x20 && *c != '"' && *c != '\\') continue;
        put_bytes(t, from, (size_t)(c - from));
        put_bytes(t, escaped, (size_t)snprintf(escaped, sizeof escaped, "\\u%04x", *c));
        from = c + 1;
    }
    put_bytes(t, from, (size_t)(c - from));
    put(t, "\"");
}

char *copy_of(const char *text) {
    const size_t size = strlen(text) + 1;
    char *copy = malloc(size);
    return copy ? memcpy(copy, text, size) : NULL;
}
char *utf8_of(const cef_string_t *s) {
    cef_string_utf8_t utf8 = {0};
    if (s && s->length) cef_string_utf16_to_utf8(s->str, s->length, &utf8);
    char *text = calloc(1, utf8.length + 1);
    if (text && utf8.length) memcpy(text, utf8.str, utf8.length);
    cef_string_utf8_clear(&utf8);
    return text;
}
char *take_utf8(cef_string_userfree_t s) {
    char *text = utf8_of(s);
    if (s) cef_string_userfree_free(s);
    return text;
}
cef_string_t string_of(const char *utf8, size_t length) {
    cef_string_t s = {0};
    if (length) cef_string_utf8_to_utf16(utf8, length, &s);
    return s;
}

char *base64_of(const void *bytes, size_t size) { return take_utf8(cef_base64_encode(bytes, size)); }
// Letters that belong to none, such as a line break, are passed over.
void *bytes_of(const char *base64, size_t length, size_t *size) {
    static const char letters[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    int8_t value[256];
    memset(value, -1, sizeof value);
    for (int i = 0; i < 64; i++) value[(uint8_t)letters[i]] = (int8_t)i;
    uint8_t *bytes = length ? malloc(length / 4 * 3 + 3) : NULL;
    uint32_t bits = 0, count = 0;
    size_t n = 0;
    for (size_t i = 0; bytes && i < length && base64[i] != '='; i++) {
        const int8_t six = value[(uint8_t)base64[i]];
        if (six < 0) continue;
        bits = bits << 6 | (uint32_t)six;
        if (++count % 4 != 1) bytes[n++] = (uint8_t)(bits >> (6 - 2 * ((count - 1) % 4)));
    }
    *size = n;
    return bytes;
}

static uint32_t turned(uint32_t word, int by) { return word >> by | word << (32 - by); }
static void digest_block(uint32_t state[static 8], const uint8_t block[static 64]) {
    static const uint32_t rounds[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
        0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
        0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
        0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
        0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
    uint32_t w[64], s[8];
    for (int i = 0; i < 16; i++) w[i] = (uint32_t)block[4 * i] << 24 | (uint32_t)block[4 * i + 1] << 16 | (uint32_t)block[4 * i + 2] << 8 | block[4 * i + 3];
    for (int i = 16; i < 64; i++)
        w[i] = w[i - 16] + w[i - 7] + (turned(w[i - 15], 7) ^ turned(w[i - 15], 18) ^ w[i - 15] >> 3) + (turned(w[i - 2], 17) ^ turned(w[i - 2], 19) ^ w[i - 2] >> 10);
    memcpy(s, state, sizeof s);
    for (int i = 0; i < 64; i++) {
        const uint32_t a = s[7] + (turned(s[4], 6) ^ turned(s[4], 11) ^ turned(s[4], 25)) + ((s[4] & s[5]) ^ (~s[4] & s[6])) + rounds[i] + w[i];
        const uint32_t b = (turned(s[0], 2) ^ turned(s[0], 13) ^ turned(s[0], 22)) + ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]));
        memmove(s + 1, s, 7 * sizeof *s);
        s[4] += a;
        s[0] = a + b;
    }
    for (int i = 0; i < 8; i++) state[i] += s[i];
}
void digest_of(const void *bytes, size_t size, char out[static DIGEST_LETTERS]) {
    uint32_t state[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    const uint8_t *at = bytes;
    size_t left = size;
    for (; left >= 64; left -= 64, at += 64) digest_block(state, at);
    uint8_t last[128] = {0};
    const size_t whole = left < 56 ? 64 : 128;
    if (left) memcpy(last, at, left);
    last[left] = 0x80;
    for (int i = 0; i < 8; i++) last[whole - 1 - i] = (uint8_t)((uint64_t)size * 8 >> 8 * i);
    for (size_t i = 0; i < whole; i += 64) digest_block(state, last + i);
    for (int i = 0; i < 8; i++) snprintf(out + 8 * i, 9, "%08x", state[i]);
}

Json *json_of(const void *utf8, size_t size) {
    cef_string_t text = string_of(utf8, size);
    cef_value_t *value = cef_parse_json(&text, JSON_PARSER_RFC);
    cef_string_clear(&text);
    if (!value) return NULL;
    Json *json = value->get_type(value) == VTYPE_DICTIONARY ? value->get_dictionary(value) : NULL;
    RELEASE(value);
    return json;
}
char *json_text(Json *json, const char *name) {
    cef_string_t key = string_of(name, strlen(name));
    char *text = take_utf8(json->get_string(json, &key));
    cef_string_clear(&key);
    return text;
}
double json_number(Json *json, const char *name) {
    cef_string_t key = string_of(name, strlen(name));
    const double number = json->get_type(json, &key) == VTYPE_INT ? json->get_int(json, &key) : json->get_double(json, &key);
    cef_string_clear(&key);
    return number;
}
bool json_flag(Json *json, const char *name) {
    cef_string_t key = string_of(name, strlen(name));
    const bool flag = json->get_bool(json, &key);
    cef_string_clear(&key);
    return flag;
}

#include "page.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wincrypt.h>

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
    for (const unsigned char *c = (const unsigned char *)(utf8 ? utf8 : ""); *c; c++) {
        char escaped[8];
        if (*c >= 0x20 && *c != '"' && *c != '\\') put_bytes(t, c, 1);
        else put_bytes(t, escaped, (size_t)snprintf(escaped, sizeof escaped, "\\u%04x", *c));
    }
    put(t, "\"");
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

char *base64_of(const void *bytes, size_t size) {
    DWORD length = 0;
    const DWORD how = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
    if (!CryptBinaryToStringA(bytes, (DWORD)size, how, NULL, &length)) return NULL;
    char *text = malloc(length);
    if (text && !CryptBinaryToStringA(bytes, (DWORD)size, how, text, &length)) { free(text); return NULL; }
    return text;
}
void *bytes_of(const char *base64, size_t length, size_t *size) {
    DWORD count = 0;
    if (!length || !CryptStringToBinaryA(base64, (DWORD)length, CRYPT_STRING_BASE64, NULL, &count, NULL, NULL)) return NULL;
    void *bytes = malloc(count);
    if (bytes && !CryptStringToBinaryA(base64, (DWORD)length, CRYPT_STRING_BASE64, bytes, &count, NULL, NULL)) { free(bytes); return NULL; }
    *size = count;
    return bytes;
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

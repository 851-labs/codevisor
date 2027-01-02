#define _GNU_SOURCE
#include "cargo.h"
#include "pictures.h"
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

enum { PNG_SIDE = 8192 };

// ---- Names

const char *const text_types[] = { TYPE_TEXT, "UTF8_STRING", "text/plain", "STRING", "TEXT", NULL };
bool is_type(const char *type, const char *of) { return strcasecmp(type, of) == 0; }
bool is_text_type(const char *type) {
    for (const char *const *t = text_types; *t; t++) if (is_type(type, *t)) return true;
    return false;
}

static int hex(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }
size_t path_of_uri(const char *uri, size_t len, char *out, size_t cap) {
    static const char scheme[] = "file://";
    if (len < sizeof scheme || strncasecmp(uri, scheme, sizeof scheme - 1u) != 0) return 0u;
    const char *at = uri + sizeof scheme - 1u, *end = uri + len;
    // A name of a computer may stand there, and it is ours.
    at = memchr(at, '/', (size_t)(end - at));
    size_t n = 0u;
    for (; at && at < end; at++) {
        char c = *at;
        if (c == '%') {
            const int high = end - at > 2 ? hex(at[1]) : -1, low = high >= 0 ? hex(at[2]) : -1;
            if (low < 0) return 0u;
            c = (char)(high << 4 | low);
            at += 2;
        }
        if (!c || n + 1u >= cap) return 0u;
        out[n++] = c;
    }
    out[n] = 0;
    return n;
}
bool bytes_add_uri(Bytes *b, const char *path) {
    bool good = bytes_add(b, "file://", 7u);
    for (const char *c = path; good && *c; c++) {
        const bool plain = (*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') || strchr("/-._~!$&'()*+,;=:@", *c);
        char escaped[4];
        (void)snprintf(escaped, sizeof escaped, "%%%02X", (unsigned char)*c);
        good = plain ? bytes_add(b, c, 1u) : bytes_add(b, escaped, 3u);
    }
    return good;
}

// ---- Files that we write for others

static struct { char **all; size_t count; } folders;

static void remove_folders(void) {
    for (size_t i = 0; i < folders.count; i++) {
        // The path of the file, and its folder before the last slash.
        (void)unlink(folders.all[i]);
        *strrchr(folders.all[i], '/') = 0;
        (void)rmdir(folders.all[i]);
        free(folders.all[i]);
    }
    free(folders.all);
    folders = (typeof(folders)){ 0 };
}
bool write_promised(const char *name, const uint8_t *bytes, size_t len, char *out, size_t cap) {
    const char *temporary = getenv("TMPDIR");
    char folder[3072], plain[200];
    const int n = snprintf(folder, sizeof folder, "%s/promised-XXXXXX", temporary && *temporary == '/' ? temporary : "/tmp");
    if (n < 0 || (size_t)n >= sizeof folder || !mkdtemp(folder)) return false;
    while (*name == '.') name++;
    (void)snprintf(plain, sizeof plain, "%s", *name ? name : "File");
    for (char *c = plain; *c; c++) if (*c == '/' || (unsigned char)*c < ' ') *c = '-';
    const int m = snprintf(out, cap, "%s/%s", folder, plain);
    FILE *f = m > 0 && (size_t)m < cap ? fopen(out, "wxe") : NULL;
    bool good = f && fwrite(bytes, 1u, len, f) == len;
    if (f) good = fclose(f) == 0 && good;
    char **grown = good ? realloc(folders.all, (folders.count + 1u) * sizeof *grown) : NULL;
    if (grown) folders.all = grown;
    if (!grown || !(grown[folders.count] = strdup(out))) {
        if (f) (void)unlink(out);
        (void)rmdir(folder);
        return false;
    }
    if (!folders.count++) (void)atexit(remove_folders);
    return true;
}

// ---- The cargo

Cargo *cargo_create(void) {
    Cargo *c = calloc(1, sizeof *c);
    if (c) c->picture = -1;
    return c;
}
void cargo_free(Cargo *c) {
    if (!c) return;
    for (uint32_t i = 0; i < c->count; i++) {
        bytes_free(&c->parts[i].bytes);
        free(c->parts[i].type);
    }
    if (c->picture >= 0) (void)close(c->picture);
    free(c->name);
    free(c);
}
static CargoPart *part_of(Cargo *c, const char *type) {
    const bool text = is_text_type(type);
    for (uint32_t i = 0; i < c->count; i++) if (text ? is_text_type(c->parts[i].type) : is_type(c->parts[i].type, type)) return &c->parts[i];
    return NULL;
}
static CargoPart *add_part(Cargo *c, const char *type, typeof(((CargoPart *)0)->state) state) {
    char *name = c->count < CARGO_PARTS ? strdup(type) : NULL;
    if (!name) return NULL;
    c->parts[c->count] = (CargoPart){ .type = name, .state = state };
    return &c->parts[c->count++];
}
bool cargo_add(Cargo *c, const char *type, const void *bytes, size_t len) {
    CargoPart *p = part_of(c, type);
    const bool first = !p;
    if (first && !(p = add_part(c, type, PART_HERE))) return false;
    if (p->state != PART_HERE) return false;
    if (is_type(type, TYPE_FILES)) return bytes_add(&p->bytes, bytes, len) && bytes_add(&p->bytes, "\r\n", 2u);
    return (first || !is_text_type(type) || bytes_add(&p->bytes, "\n", 1u)) && bytes_add(&p->bytes, bytes, len);
}
bool cargo_add_file(Cargo *c, const char *path) {
    // A relative path after file:// would turn its first directory into the hostname.
    char *absolute = *path == '/' ? NULL : realpath(path, NULL);
    if (*path != '/' && !absolute) return false;
    if (absolute) path = absolute;
    Bytes uri = { 0 };
    const bool good = bytes_add_uri(&uri, path) && cargo_add(c, TYPE_FILES, uri.at, uri.len) && cargo_add(c, TYPE_TEXT, path, strlen(path));
    bytes_free(&uri);
    free(absolute);
    return good;
}
bool cargo_add_picture(Cargo *c, int file, const char *name, PictureForm form) {
    if (c->picture >= 0) (void)close(c->picture);
    c->picture = file;
    free(c->name);
    c->name = name && *name ? strdup(name) : NULL;
    return (form == PICTURE_ALONE || add_part(c, TYPE_FILES, PART_PICTURE_FILE)) && add_part(c, TYPE_PNG, PART_PICTURE);
}

bool cargo_add_content(Cargo *c, const char *name, const void *bytes, size_t len) {
    CargoPart *p = part_of(c, TYPE_FILES) ? NULL : add_part(c, TYPE_FILES, PART_CONTENT);
    free(c->name);
    c->name = strdup(name);
    return p && c->name && bytes_add(&p->bytes, bytes, len);
}

static uint8_t *png_of(const Cargo *c, size_t *len) {
    char path[32];
    (void)snprintf(path, sizeof path, "/proc/self/fd/%d", c->picture);
    return picture_png(path, PNG_SIDE, len);
}
static void make(Cargo *c, CargoPart *p) {
    size_t len = 0u;
    uint8_t *png = c->picture >= 0 ? png_of(c, &len) : NULL;
    const bool alone = p->state == PART_PICTURE;
    p->state = png ? PART_HERE : PART_MISSING;
    if (alone) {
        p->bytes = (Bytes){ .at = png, .len = len, .room = len };
        return;
    }
    // "Sky.jpeg" is a PNG here, and called like one.
    char name[200], path[4096];
    (void)snprintf(name, sizeof name - 4u, "%s", c->name ? c->name : "Image");
    char *dot = strrchr(name, '.');
    if (dot && dot != name && is_picture_name(name)) *dot = 0;
    (void)strcat(name, ".png");
    const bool good = png && write_promised(name, png, len, path, sizeof path) && bytes_add_uri(&p->bytes, path) && bytes_add(&p->bytes, "\r\n", 2u);
    if (!good) p->state = PART_MISSING;
    free(png);
}

static void write_content(const Cargo *c, CargoPart *p) {
    char path[4096];
    Bytes content = p->bytes;
    p->bytes = (Bytes){ 0 };
    const bool good = write_promised(c->name, content.at, content.len, path, sizeof path) && bytes_add_uri(&p->bytes, path) && bytes_add(&p->bytes, "\r\n", 2u);
    p->state = good ? PART_HERE : PART_MISSING;
    bytes_free(&content);
}

uint32_t cargo_types(const Cargo *c, const char *out[CARGO_TYPES]) {
    uint32_t n = 0u;
    for (uint32_t i = 0; i < c->count; i++) {
        if (!is_text_type(c->parts[i].type)) out[n++] = c->parts[i].type;
        else for (const char *const *t = text_types; *t; t++) out[n++] = *t;
    }
    return n;
}
const Bytes *cargo_read(Cargo *c, const char *type) {
    CargoPart *p = part_of(c, type);
    if (!p) return NULL;
    if (p->state == PART_PICTURE || p->state == PART_PICTURE_FILE) make(c, p);
    if (p->state == PART_CONTENT) write_content(c, p);
    return p->state == PART_HERE ? &p->bytes : NULL;
}

// Files, pictures and text from other apps, for ../drop.blood. Nothing is read before the person drops or pastes it, and
// a drag only says what it carries.
#define _GNU_SOURCE
#include "parcels.h"
#include "pictures.h"
#include "../mac/host_numbers_mac.h"
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#define IMAGE_BYTES (64uLL << 20)
// As much text as the server takes in one attachment.
#define TEXT_BYTES (64uLL << 10)
// The most text that is dropped into an editor.
#define WORDS_BYTES (4uLL << 20)
enum { MOST = 64, IMAGE_SIDE = 16384 };
#define TYPE_LINK "text/x-moz-url" // The address and the title of a link, as browsers give it.
#define TYPE_COPIED "x-special/gnome-copied-files" // "copy", and then the files.
#define TYPE_NAMED "application/octet-stream;name=" // A file that Chromium has in memory.

// ---- Reading

uint8_t *source_read(Source from, const char *type, size_t *len) {
    *len = 0u;
    if (from.kind == SOURCE_DESKTOP) return from.desktop->read(from.board, type, len);
    const Bytes *own = from.kind == SOURCE_CARGO ? cargo_read(from.cargo, type) : NULL;
    uint8_t *copy = own ? malloc(own->len + 1u) : NULL;
    if (!copy) return NULL;
    if (own->len) memcpy(copy, own->at, own->len);
    copy[own->len] = 0;
    *len = own->len;
    return copy;
}
typedef struct { const char *names[256]; uint32_t count; } Types;
static Types types_of(Source from) {
    Types t = { 0 };
    if (from.kind == SOURCE_CARGO) t.count = cargo_types(from.cargo, t.names);
    if (from.kind != SOURCE_DESKTOP) return t;
    const char *const *all = from.desktop->types(from.board, &t.count);
    if (t.count > sizeof t.names / sizeof *t.names) t.count = sizeof t.names / sizeof *t.names;
    for (uint32_t i = 0; i < t.count; i++) t.names[i] = all[i];
    return t;
}
static const char *named(const Types *t, const char *type) {
    for (uint32_t i = 0; i < t->count; i++) if (is_type(t->names[i], type)) return t->names[i];
    return NULL;
}
static const char *starting(const Types *t, const char *with) {
    for (uint32_t i = 0; i < t->count; i++) if (strncasecmp(t->names[i], with, strlen(with)) == 0) return t->names[i];
    return NULL;
}
static const char *text_type(const Types *t) {
    for (const char *const *name = text_types; *name; name++) if (named(t, *name)) return named(t, *name);
    return NULL;
}
static uint8_t *text_as(Source from, const char *type, size_t *len) {
    uint8_t *text = type ? source_read(from, type, len) : NULL;
    // Some apps count the zero at its end.
    while (text && *len && !text[*len - 1u]) --*len;
    if (text) *len = ui_utf8_clamp(text, *len, *len);
    return text;
}
uint8_t *source_text(Source from, size_t *len) {
    const Types t = types_of(from);
    *len = 0u;
    return text_as(from, text_type(&t), len);
}

// ---- What a file is

typedef enum { NAMED_PICTURE, NAMED_TEXT, NAMED_OTHER, NAMED_NOTHING } NameKind;
static NameKind name_kind(const char *name) {
    static const char texts[] = " txt text md markdown mdx rst adoc org tex log csv tsv json jsonl json5 yaml yml toml ini conf cfg env properties xml html htm xhtml css scss sass less"
        " js jsx mjs cjs ts tsx mts cts vue svelte astro py pyi rb php pl pm lua r jl go rs zig nim c h cc cpp cxx hh hpp hxx m mm swift kt kts java scala clj cljs groovy gradle dart"
        " cs fs fsx vb hs ml mli ex exs erl elm sh bash zsh fish ps1 bat cmd sql graphql gql proto diff patch srt vtt tf hcl nix cmake mk make dockerfile lock blood wgsl glsl metal asm s ";
    static const char others[] = " pdf zip gz tgz bz2 xz zst tar 7z rar jar mp3 m4a aac flac wav ogg opus mp4 m4v mov mkv webm avi doc docx xls xlsx ppt pptx odt ods odp epub"
        " exe dll so a o dylib bin iso img dmg deb rpm appimage flatpak snap apk class wasm pyc db sqlite sqlite3 ttf otf woff woff2 ";
    if (is_picture_name(name)) return NAMED_PICTURE;
    const char *dot = strrchr(name, '.');
    char word[16];
    const int n = dot && dot != name ? snprintf(word, sizeof word, " %s ", dot + 1) : 0;
    if (n < 3 || (size_t)n >= sizeof word) return NAMED_NOTHING;
    return strcasestr(texts, word) ? NAMED_TEXT : strcasestr(others, word) ? NAMED_OTHER : NAMED_NOTHING;
}
// UTF-8 without control characters other than tabs and line ends.
static bool is_plain(const uint8_t *at, size_t len) {
    if (ui_utf8_clamp(at, len, len) != len) return false;
    for (size_t i = 0; i < len; i++) if ((at[i] < 32u && at[i] != '\n' && at[i] != '\r' && at[i] != '\t') || at[i] == 127u) return false;
    return true;
}
static void measure(const char *path, ParcelHead *p) {
    uint32_t w, h;
    if (!picture_size(path, &w, &h)) return;
    *p = (ParcelHead){ .kind = UI_PARCEL_IMAGE, .state = w > IMAGE_SIDE || h > IMAGE_SIDE ? UI_PARCEL_TOO_LARGE : UI_PARCEL_READY, .width = w, .height = h, .bytes = p->bytes };
}
static uint32_t size_of(uint64_t bytes) { return bytes < UINT32_MAX ? (uint32_t)bytes : UINT32_MAX; }

// Its name says most, and when it is read its content decides.
static ParcelHead look_at_file(const char *path, const char *name, ParcelsHow how) {
    const bool read = how != PARCELS_LISTED;
    ParcelHead p = { .kind = UI_PARCEL_OTHER, .state = read ? UI_PARCEL_UNREADABLE : UI_PARCEL_LISTED };
    struct stat info;
    if (stat(path, &info) != 0) return p;
    if (S_ISDIR(info.st_mode)) return (ParcelHead){ .kind = UI_PARCEL_FOLDER, .state = read ? UI_PARCEL_READY : UI_PARCEL_LISTED };
    if (!S_ISREG(info.st_mode)) return p;
    const uint64_t bytes = (uint64_t)info.st_size;
    const NameKind is = name_kind(name);
    p.bytes = size_of(bytes);
    p.kind = is == NAMED_PICTURE ? UI_PARCEL_IMAGE : is == NAMED_TEXT || (is == NAMED_NOTHING && bytes <= TEXT_BYTES) ? UI_PARCEL_TEXT : UI_PARCEL_OTHER;
    if (!read) return p;
    if (is == NAMED_PICTURE && bytes > IMAGE_BYTES) { p.state = UI_PARCEL_TOO_LARGE; return p; }
    if ((is == NAMED_PICTURE || is == NAMED_NOTHING) && bytes <= IMAGE_BYTES) {
        measure(path, &p);
        if (p.width) return p;
    }
    if (bytes > TEXT_BYTES) {
        p.state = is == NAMED_TEXT ? UI_PARCEL_TOO_LARGE : is == NAMED_PICTURE ? UI_PARCEL_UNREADABLE : UI_PARCEL_READY;
        return p;
    }
    uint8_t text[TEXT_BYTES];
    size_t len = 0u;
    const int file = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    ssize_t n = file < 0 ? -1 : 0;
    while (file >= 0 && len < bytes && (n = pread(file, text + len, bytes - len, (off_t)len)) > 0) len += (size_t)n;
    if (file >= 0) (void)close(file);
    if (n < 0) return p;
    p.state = UI_PARCEL_READY;
    if (is_plain(text, len)) p.kind = UI_PARCEL_TEXT;
    else if (is == NAMED_PICTURE) p.state = UI_PARCEL_UNREADABLE;
    else p.kind = UI_PARCEL_OTHER;
    return p;
}

// ---- Parcels

static void add_parcel(Bytes *out, ParcelHead p, const char *tag, const char *source, size_t source_len, const char *name) {
    const size_t before = out->len, n = strlen(tag);
    const bool good = bytes_add(out, &p, sizeof p) && bytes_add_number(out, size_of(n + source_len)) && bytes_add(out, tag, n) && bytes_add(out, source, source_len)
        && bytes_add_text(out, name, strlen(name));
    if (!good) out->len = before;
}
static const char *name_of(const char *path) {
    const char *slash = strrchr(path, '/');
    return slash && slash[1] ? slash + 1 : path;
}
void parcel_add_path(Bytes *out, const char *path) {
    const char *name = name_of(path);
    const NameKind is = name_kind(name);
    const ParcelHead p = { .kind = is == NAMED_PICTURE ? UI_PARCEL_IMAGE : is == NAMED_TEXT ? UI_PARCEL_TEXT : UI_PARCEL_OTHER, .state = UI_PARCEL_READY };
    add_parcel(out, p, "file:", path, strlen(path), name);
}
static void add_held(Bytes *out, ParcelHead p, uint64_t id, const char *name) {
    char number[24] = "";
    if (id) (void)snprintf(number, sizeof number, "%llu", (unsigned long long)id);
    add_parcel(out, p, id ? "held:" : "", number, strlen(number), name);
}
void parcel_add_own(Bytes *out, uint32_t width, uint32_t height, const char *source, const char *name, ParcelsHow how) {
    ParcelHead p = { .kind = UI_PARCEL_IMAGE, .state = how == PARCELS_LISTED ? UI_PARCEL_LISTED : UI_PARCEL_READY, .width = width, .height = height };
    add_parcel(out, p, "", source, strlen(source), name);
}

// The files in a list of addresses. A slash at the end of a folder isn't a part of its name.
static uint32_t add_files(Bytes *out, const char *list, size_t len, ParcelsHow how) {
    uint32_t n = 0u;
    for (const char *at = list, *end = list + len; at < end && (how == PARCELS_PATHS || n < MOST);) {
        const char *line = memchr(at, '\n', (size_t)(end - at));
        size_t chars = (size_t)((line ? line : end) - at);
        while (chars && (at[chars - 1u] == '\r' || !at[chars - 1u])) chars--;
        char path[4096];
        size_t m = *at == '#' ? 0u : path_of_uri(at, chars, path, sizeof path);
        at = line ? line + 1 : end;
        if (!m) continue;
        while (m > 1u && path[m - 1u] == '/') path[--m] = 0;
        n++;
        if (how == PARCELS_PATHS) parcel_add_path(out, path);
        else add_parcel(out, look_at_file(path, name_of(path), how), "file:", path, m, name_of(path));
    }
    return n;
}
// The first address of a list that isn't a file, or of a link as browsers give it, in UTF-8.
static char *link_on(Source from, const Types *t) {
    size_t len = 0u;
    char *text = named(t, TYPE_FILES) ? (char *)source_read(from, TYPE_FILES, &len) : NULL;
    if (!text && named(t, TYPE_LINK)) {
        // Two bytes for each letter, and only plain ones are in an address.
        uint8_t *wide = source_read(from, TYPE_LINK, &len);
        text = wide ? calloc(len / 2u + 1u, 1u) : NULL;
        for (size_t i = 0; text && i < len / 2u; i++) text[i] = wide[2u * i + 1u] ? 0 : (char)wide[2u * i];
        free(wide);
    }
    if (!text) return NULL;
    text[strcspn(text, "\r\n")] = 0;
    return text;
}

static const char *picture_type(const Types *t) {
    static const char *const best[] = { TYPE_PNG, "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/tiff" };
    for (size_t i = 0; i < sizeof best / sizeof *best; i++) if (named(t, best[i])) return named(t, best[i]);
    return starting(t, "image/");
}
// A picture or text that came without a file.
static void add_content(Bytes *out, Source from, const char *type, uint32_t kind, const char *name, ParcelsHow how) {
    ParcelHead p = { .kind = kind, .state = how == PARCELS_LISTED ? UI_PARCEL_LISTED : UI_PARCEL_UNREADABLE };
    size_t len = 0u;
    uint8_t *bytes = how == PARCELS_LISTED ? NULL : source_read(from, type, &len);
    uint64_t id = 0u;
    p.bytes = size_of(len);
    if (bytes && len > (kind == UI_PARCEL_IMAGE ? IMAGE_BYTES : TEXT_BYTES)) p.state = UI_PARCEL_TOO_LARGE;
    else if (bytes && len) {
        id = picture_hold(bytes, len);
        char path[32], source[32];
        (void)snprintf(source, sizeof source, "held:%llu", (unsigned long long)id);
        const int file = id ? picture_held(source) : -1;
        (void)snprintf(path, sizeof path, "/proc/self/fd/%d", file);
        if (!id) p.state = UI_PARCEL_TOO_LARGE;
        else if (kind == UI_PARCEL_TEXT) p.state = is_plain(bytes, len) ? UI_PARCEL_READY : UI_PARCEL_UNREADABLE;
        else measure(path, &p);
        if (file >= 0) (void)close(file);
        if (id && p.state != UI_PARCEL_READY) {
            (void)picture_release(id);
            id = 0u;
        }
    }
    free(bytes);
    add_held(out, p, id, name);
}
// `application/octet-stream;name="a \"b\".png"`.
static void name_in(const char *type, char *out, size_t cap) {
    const char *at = type + strlen(TYPE_NAMED);
    size_t n = 0u;
    if (*at == '"') at++;
    for (; *at && *at != '"' && n + 1u < cap; at++) {
        if (*at == '\\' && at[1]) at++;
        out[n++] = *at == '/' ? '-' : *at;
    }
    out[n] = 0;
}
static void add_words(Bytes *out, Source from, const Types *t, ParcelsHow how) {
    ParcelHead p = { .kind = UI_PARCEL_WORDS, .state = UI_PARCEL_LISTED };
    size_t len = 0u;
    char *words = NULL;
    if (how != PARCELS_LISTED) {
        words = (char *)text_as(from, text_type(t), &len);
        if (!len) {
            free(words);
            words = link_on(from, t);
            len = words ? strlen(words) : 0u;
        }
        p.state = len > WORDS_BYTES ? UI_PARCEL_TOO_LARGE : len ? UI_PARCEL_READY : UI_PARCEL_UNREADABLE;
        p.bytes = size_of(len);
    }
    add_parcel(out, p, "", words, p.state == UI_PARCEL_READY ? len : 0u, "");
    free(words);
}

// Files come first, then text, then a picture. A browser gives the address of a picture along with it, and other text
// comes with a picture of itself.
bool parcels_of(Source from, ParcelsHow how, Bytes *out) {
    const Types t = types_of(from);
    size_t len = 0u;
    const char *list = named(&t, TYPE_FILES) ? TYPE_FILES : named(&t, TYPE_COPIED);
    char *files = list ? (char *)source_read(from, list, &len) : NULL;
    const uint32_t n = files ? add_files(out, files, len, how) : 0u;
    free(files);
    if (n) return false;
    const bool words = text_type(&t) != NULL, link = named(&t, TYPE_LINK) || named(&t, TYPE_FILES);
    if (how == PARCELS_PASTED && words) return false;
    const char *file = starting(&t, TYPE_NAMED), *picture = link || !words ? picture_type(&t) : NULL;
    char name[256] = "";
    if (file) name_in(file, name, sizeof name);
    if (how == PARCELS_PATHS) {
        char path[4096];
        uint8_t *bytes = file ? source_read(from, file, &len) : NULL;
        if (bytes && write_promised(name, bytes, len, path, sizeof path)) parcel_add_path(out, path);
        free(bytes);
        return false;
    }
    const NameKind is = file ? name_kind(name) : NAMED_NOTHING;
    if (is == NAMED_PICTURE || is == NAMED_TEXT) add_content(out, from, file, is == NAMED_PICTURE ? UI_PARCEL_IMAGE : UI_PARCEL_TEXT, name, how);
    else if (picture) add_content(out, from, picture, UI_PARCEL_IMAGE, "", how);
    else if ((words || link) && how != PARCELS_PASTED) add_words(out, from, &t, how);
    return file != NULL;
}

// ---- What the app asks for

// What the files at `paths` are, each after its length. Without `out` it looks at them and only says how long that is.
uint64_t blood_ui_look_at(const uint8_t *paths, uint64_t len, uint8_t *out, uint64_t cap) {
    static Bytes looked;
    if (!cap) {
        bytes_free(&looked);
        Wire w = wire_of(paths, len);
        for (uint32_t i = 0; i < MOST && w.at < w.end; i++) {
            char *path = words_copy(wire_words(&w));
            if (path && *path == '/') add_parcel(&looked, look_at_file(path, name_of(path), PARCELS_READ), "file:", path, strlen(path), name_of(path));
            free(path);
        }
    } else if (out && cap >= looked.len && looked.len) memcpy(out, looked.at, looked.len);
    return looked.len;
}
uint64_t blood_ui_release_parcel(uint64_t id) { return picture_release(id); }
// Writes a picture that has no file as a PNG, in a folder that only this person can open.
uint64_t blood_ui_save_parcel(uint64_t id, const uint8_t *path, uint64_t len) {
    char source[32], from[32], next[4200];
    char *to = path ? words_copy((Words){ (const char *)path, len }) : NULL;
    (void)snprintf(source, sizeof source, "held:%llu", (unsigned long long)id);
    const int file = to && *to == '/' && strlen(to) < 4096u ? picture_held(source) : -1;
    size_t n = 0u;
    (void)snprintf(from, sizeof from, "/proc/self/fd/%d", file);
    uint8_t *png = file >= 0 ? picture_png(from, IMAGE_SIDE, &n) : NULL;
    if (file >= 0) (void)close(file);
    for (char *at = png ? to + 1 : ""; *at; at++) {
        if (*at != '/') continue;
        *at = 0;
        (void)mkdir(to, 0700);
        *at = '/';
    }
    (void)snprintf(next, sizeof next, "%s.%d.part", to ? to : "", (int)getpid());
    FILE *f = png ? fopen(next, "we") : NULL;
    bool good = f && fwrite(png, 1u, n, f) == n;
    if (f) good = fclose(f) == 0 && good && rename(next, to) == 0;
    if (f && !good) (void)unlink(next);
    free(png);
    free(to);
    return good;
}

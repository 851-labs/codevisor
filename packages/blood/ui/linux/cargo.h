// What we give to another app, over the clipboard or by a drag: one thing as several types, and the best one is first.
// A type is that of MIME, as on Wayland and X11.
#pragma once
#include "wire.h"

#define TYPE_TEXT "text/plain;charset=utf-8"
#define TYPE_FILES "text/uri-list"
#define TYPE_PNG "image/png"
enum { CARGO_PARTS = 8, CARGO_TYPES = CARGO_PARTS + 8 };

typedef struct {
    char *type;
    // A picture becomes a PNG, or the address of a file with that, only once somebody asks for it.
    enum { PART_HERE, PART_PICTURE, PART_PICTURE_FILE, PART_CONTENT, PART_MISSING } state;
    Bytes bytes; // PART_HERE, and PART_CONTENT: of a file that only is one once somebody asks for its address.
} CargoPart;
typedef struct {
    CargoPart parts[CARGO_PARTS];
    uint32_t count;
    int picture; // An open file, or -1. What it came from may go meanwhile.
    char *name;  // Of the picture or the content, as its file gets it.
} Cargo;

Cargo *cargo_create(void);
void cargo_free(Cargo *c);
// Adds to the part of this type. Each text and each address is on a line of its own.
bool cargo_add(Cargo *c, const char *type, const void *bytes, size_t len);
// A file by its path, for apps that take files and for those that only take text.
bool cargo_add_file(Cargo *c, const char *path);
// A picture in an open file, which is the cargo's from now on.
typedef enum { PICTURE_ALONE, PICTURE_WITH_FILE } PictureForm;
bool cargo_add_picture(Cargo *c, int file, const char *name, PictureForm form);

bool cargo_add_content(Cargo *c, const char *name, const void *bytes, size_t len);

// The names of all its types, text with those that older apps ask for.
uint32_t cargo_types(const Cargo *c, const char *out[CARGO_TYPES]);
// It as one of them, which stays the cargo's, or NULL.
const Bytes *cargo_read(Cargo *c, const char *type);

// All names of text, the best one first, and NULL after the last.
extern const char *const text_types[];
bool is_text_type(const char *type);
bool is_type(const char *type, const char *of); // Whatever letters are large.
// The path in `file:///a%20b`, with its length. 0 for anything else.
size_t path_of_uri(const char *uri, size_t len, char *out, size_t cap);
bool bytes_add_uri(Bytes *b, const char *path);
// Writes a file into a new folder that only this person can read. It stays until the app ends, or moves it away.
bool write_promised(const char *name, const uint8_t *bytes, size_t len, char *out, size_t cap);

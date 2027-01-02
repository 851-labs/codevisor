// What the app hears of files, pictures and text from other apps (../drop.blood), and where they are read.
#pragma once
#include "cargo.h"
#include "desktop.h"

// One board: our own cargo, which is read directly, or that of another app.
typedef struct {
    enum { SOURCE_NOTHING, SOURCE_CARGO, SOURCE_DESKTOP } kind;
    Cargo *cargo;           // SOURCE_CARGO
    const Desktop *desktop; // SOURCE_DESKTOP
    Board board;
} Source;
// It as `type`, or NULL. The caller frees it.
uint8_t *source_read(Source from, const char *type, size_t *len);
// Only if it says that it has that. Some apps answer every question with their text.
uint8_t *source_offered(Source from, const char *type, size_t *len);
// Its text in UTF-8, the same way.
bool source_shareable(Source from);
uint8_t *source_text(Source from, size_t *len);

// All of it at once, for a guest: files without their text, which is only their names, or else a link and words. `files` are
// paths, each with a zero after it. source_drop() frees it.
typedef struct { uint8_t *text, *html; char *link; size_t text_len, html_len; Bytes files; } Load;
Load source_load(Source from);
void source_drop(Load *load);

typedef enum {
    PARCELS_LISTED, // Only what they are, while they are over the window.
    PARCELS_READ,
    PARCELS_PASTED, // Read, and nothing when there is text: the app reads that itself.
    PARCELS_PATHS,  // Every path, and no file is read.
} ParcelsHow;
// Returns whether they are files that have no path yet, and only get one with PARCELS_PATHS.
bool parcels_of(Source from, ParcelsHow how, Bytes *out);
// A picture that the app itself gives, as it is there.
void parcel_add_own(Bytes *out, uint32_t width, uint32_t height, const char *source, const char *name, ParcelsHow how);
void parcel_add_path(Bytes *out, const char *path);

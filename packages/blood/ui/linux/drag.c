// Drags over the windows and out of them, for ../drop.blood and ../file_drop.blood. What a desktop has to do for it is in
// wayland_boards.c and x11_boards.c.
#define _GNU_SOURCE
#include "drag.h"
#include "pictures.h"
#include "../mac/host_numbers_mac.h"
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>

// ---- Over a window

// One pointer, so one drag. `takes` is what the app said of the place where the pointer was last, a UI_TAKES.
static struct {
    enum { OVER_NOTHING, OVER_WINDOW, OVER_GUEST } state; // A guest hears of it by itself, and the app doesn't.
    enum { FROM_OTHERS, FROM_US } from;
    uint64_t host;
    int32_t x, y; // In sixteenths of a point.
    uint32_t how, ways, takes;
    Bytes parcels;
} over;
static Bytes landed;

// What we lent to other apps, or to another place in our own windows.
static struct {
    enum { LENT_NOTHING, LENT_PARCEL, LENT_FILES, LENT_GUEST } state;
    uint64_t host;
    uint32_t width, height; // LENT_PARCEL: a picture of this size, with this source and name. Text has no size.
    char *source, *name;
    uint64_t number; // LENT_FILES: that of the drag.
    Bytes files;     // LENT_FILES: their parcels.
    uint32_t slot;   // LENT_GUEST
} lent;

static void tell(Window *w, uint32_t phase) { window_push(w, (HostEvent){ .kind = UI_EV_DROP, .mods = phase | over.how, .a = over.x, .b = over.y, .t_ns = host_now() }); }

// What we lent arrives as it is there. The cargo only has a PNG of a picture.
static bool carry(const Window *w, ParcelsHow how, Bytes *out) {
    bytes_free(out);
    if (over.from == FROM_US && lent.state == LENT_FILES && how != PARCELS_READ) {
        (void)bytes_add(out, lent.files.at, lent.files.len);
        return false;
    }
    if (over.from == FROM_OTHERS || lent.state != LENT_PARCEL || !lent.width || how == PARCELS_PATHS) return parcels_of(board_source(w, BOARD_DRAG), how, out);
    // Whoever lent it may release it before the other place is done with it.
    char again[32];
    const char *source = lent.source;
    const int file = how == PARCELS_READ ? picture_held(source) : -1;
    struct stat info;
    uint8_t *bytes = file >= 0 && fstat(file, &info) == 0 ? malloc((size_t)info.st_size) : NULL;
    if (bytes && pread(file, bytes, (size_t)info.st_size, 0) == info.st_size) {
        (void)snprintf(again, sizeof again, "held:%llu", (unsigned long long)picture_hold(bytes, (size_t)info.st_size));
        source = again;
    }
    free(bytes);
    if (file >= 0) (void)close(file);
    parcel_add_own(out, lent.width, lent.height, source, lent.name ? lent.name : "", how);
    return false;
}

// Returns whether nothing changed, and the last answer of the app still counts.
static bool goes_over(Window *w, float x, float y, uint32_t ways, uint32_t how, typeof(over.from) from) {
    const int32_t x_16 = (int32_t)lroundf(x * 16.0f), y_16 = (int32_t)lroundf(y * 16.0f);
    const bool same = over.state == OVER_WINDOW && over.host == w->handle && over.from == from;
    if (from == FROM_US && lent.host == w->handle) how |= UI_DROP_OWN;
    if (same) how |= over.how & UI_DROP_PROMISED;
    if (same && over.x == x_16 && over.y == y_16 && over.how == how && over.ways == ways) return true;
    if (!same) {
        over.state = OVER_WINDOW;
        over.from = from;
        over.host = w->handle;
        over.takes = UI_TAKES_NOT;
        if (carry(w, PARCELS_LISTED, &over.parcels)) how |= UI_DROP_PROMISED;
    }
    over.how = how;
    over.ways = ways;
    over.x = x_16;
    over.y = y_16;
    tell(w, UI_DROP_OVER);
    return false;
}
static void goes_away(Window *w) {
    if (over.state != OVER_WINDOW || over.host != w->handle) return;
    over.state = OVER_NOTHING;
    over.takes = UI_TAKES_NOT;
    tell(w, UI_DROP_LEAVE);
}
bool drag_over(Window *w, float x, float y, uint32_t ways, DragWish wish) {
    static const uint32_t wished[] = { [ASKS_NOTHING] = WAY_COPY | WAY_MOVE | WAY_LINK, [ASKS_COPY] = WAY_COPY, [ASKS_MOVE] = WAY_MOVE, [ASKS_LINK] = WAY_LINK };
    if (guests_drag(w, x, y, ways & wished[wish], lent.state == LENT_GUEST)) {
        goes_away(w);
        over.state = OVER_GUEST;
        over.host = w->handle;
        return false;
    }
    static const uint32_t keys[] = { [ASKS_NOTHING] = 0u, [ASKS_COPY] = UI_DROP_OPT, [ASKS_MOVE] = UI_DROP_CMD, [ASKS_LINK] = UI_DROP_CTRL };
    if (wish == ASKS_COPY) ways &= WAY_COPY;
    const uint32_t how = keys[wish] | (ways & WAY_MOVE ? 0u : UI_DROP_COPY) | (ways & WAY_LINK ? UI_DROP_LINKS : 0u);
    return goes_over(w, x, y, ways, how, lent.state == LENT_NOTHING || lent.state == LENT_GUEST ? FROM_OTHERS : FROM_US);
}

// How the app takes the drag, or UI_TAKES_NOT when it wants what whoever drags the files doesn't allow. They then don't
// land either: files must never move where the pointer promised a copy.
static uint32_t takes(void) {
    const uint32_t takes = over.takes & ~UI_TAKES_PATHS;
    if (over.state != OVER_WINDOW) return UI_TAKES_NOT;
    if (!(over.takes & UI_TAKES_PATHS)) return takes;
    if (takes == UI_TAKES_MOVE && over.how & UI_DROP_COPY) return UI_TAKES_NOT;
    if (takes == UI_TAKES_LINK && !(over.how & UI_DROP_LINKS)) return UI_TAKES_NOT;
    return takes;
}
DragWay drag_way(void) {
    if (over.state == OVER_GUEST) return guests_drag_way();
    switch (takes()) {
        case UI_TAKES_NOT: return WAY_NONE;
        case UI_TAKES_LINK: return WAY_LINK;
        case UI_TAKES_MOVE: if (!(over.how & UI_DROP_COPY)) return WAY_MOVE; break;
        default: break;
    }
    return over.ways & WAY_COPY ? WAY_COPY : WAY_NONE;
}
static bool ends_over_guest(const Window *w, bool lands) {
    if (over.state != OVER_GUEST || over.host != w->handle) return false;
    over.state = OVER_NOTHING;
    guests_drag_ends(lands);
    return true;
}
void drag_leaves(Window *w) { if (!ends_over_guest(w, false)) goes_away(w); }
DragWay drag_lands(Window *w) {
    const DragWay way = drag_way();
    if (ends_over_guest(w, way != WAY_NONE)) return way;
    if (way == WAY_NONE || over.host != w->handle) {
        goes_away(w);
        return WAY_NONE;
    }
    (void)carry(w, over.takes & UI_TAKES_PATHS ? PARCELS_PATHS : PARCELS_READ, &landed);
    over.state = OVER_NOTHING;
    over.takes = UI_TAKES_NOT;
    tell(w, UI_DROP_LAND);
    return way;
}
uint64_t blood_ui_answer_drop(uint64_t host, uint64_t takes) {
    if (over.state != OVER_WINDOW || over.host != host) return 0;
    over.takes = (takes & ~(uint64_t)UI_TAKES_PATHS) <= UI_TAKES_LINK ? (uint32_t)takes : UI_TAKES_NOT;
    BORROW(w, host);
    if (!w || !w->desktop) return 1;
    const bool words = over.from == FROM_US && lent.state == LENT_PARCEL && !lent.width;
    const uint32_t others = over.takes & UI_TAKES_PATHS ? WAY_COPY | WAY_MOVE | WAY_LINK : words && lent.host == host ? WAY_COPY | WAY_MOVE : 0u;
    w->desktop->answer(w, drag_way(), drag_way() ? (drag_way() | others) & over.ways : 0u);
    return 1;
}
const Bytes *drag_parcels(uint32_t from) { return from == UI_PARCELS_OVER ? &over.parcels : from == UI_PARCELS_LANDED ? &landed : NULL; }

// ---- Out of a window

// How the drags of files ended, the oldest first: their number times 256, and a UI_TAKES.
static struct { uint64_t host, end; } ends[16];
static uint32_t end_count;

static void forget_lent(void) {
    free(lent.source);
    free(lent.name);
    bytes_free(&lent.files);
    lent = (typeof(lent)){ 0 };
}
static void note_end(DragWay way) {
    const uint32_t takes = way == WAY_MOVE ? UI_TAKES_MOVE : way == WAY_LINK ? UI_TAKES_LINK : way == WAY_COPY ? UI_TAKES_COPY : UI_TAKES_NOT;
    BORROW(w, lent.host);
    if (!w || lent.state != LENT_FILES || end_count == sizeof ends / sizeof *ends) return;
    ends[end_count].host = lent.host;
    ends[end_count++].end = lent.number << 8 | takes;
    if (w->desktop) desktop_nudge();
}
void drag_ends(DragWay way) {
    if (lent.state == LENT_NOTHING) return;
    const uint32_t slot = lent.state == LENT_GUEST ? lent.slot : 0u;
    note_end(way);
    forget_lent();
    board_keep(BOARD_DRAG, NULL);
    guests_lent(slot, way);
}
uint64_t blood_ui_lent(uint64_t host) {
    for (uint32_t i = 0; i < end_count; i++) {
        if (ends[i].host != host) continue;
        const uint64_t end = ends[i].end;
        memmove(ends + i, ends + i + 1u, (--end_count - i) * sizeof *ends);
        return end;
    }
    return 0;
}
void drag_forget(uint64_t host) {
    if (over.host == host) over.state = OVER_NOTHING;
    while (blood_ui_lent(host)) {}
}

typedef struct { float x, y, w, h; } Box; // In points of the app.
static Box both(Box a, Box b) {
    if (a.w <= 0.0f || a.h <= 0.0f) return b;
    if (b.w <= 0.0f || b.h <= 0.0f) return a;
    const float x = fminf(a.x, b.x), y = fminf(a.y, b.y);
    return (Box){ x, y, fmaxf(a.x + a.w, b.x + b.w) - x, fmaxf(a.y + a.h, b.y + b.h) - y };
}
static Box within(Box a, Box b) {
    const float x = fmaxf(a.x, b.x), y = fmaxf(a.y, b.y);
    return (Box){ x, y, fminf(a.x + a.w, b.x + b.w) - x, fminf(a.y + a.h, b.y + b.h) - y };
}
// How much of the pixel at this place lies in the box with round corners.
static float covers(Box b, float radius, float x, float y) {
    const float r = fminf(radius, fminf(b.w, b.h) / 2.0f);
    const float dx = fabsf(x - b.x - b.w / 2.0f) - b.w / 2.0f + r, dy = fabsf(y - b.y - b.h / 2.0f) - b.h / 2.0f + r;
    const float out = hypotf(fmaxf(dx, 0.0f), fmaxf(dy, 0.0f)) + fminf(fmaxf(dx, dy), 0.0f) - r;
    return fminf(fmaxf(0.5f - out, 0.0f), 1.0f);
}
// What the window shows in the boxes.
static DragPicture picture_of(Window *w, const Box *boxes, uint32_t count, float radius) {
    const UiExtent e = ui_canvas_extent(w->canvas);
    const float px = window_zoom(w) * w->scale; // The frame is without the margin for the shadow.
    const Box all = { 0.0f, 0.0f, (float)w->w_16 / 16.0f, (float)w->h_16 / 16.0f };
    Box whole = { 0 };
    for (uint32_t i = 0; i < count; i++) whole = both(whole, within(boxes[i], all));
    if (whole.w <= 0.0f || whole.h <= 0.0f) return (DragPicture){ 0 };
    const int32_t x0 = (int32_t)floorf(whole.x * px), y0 = (int32_t)floorf(whole.y * px);
    const int32_t x1 = (int32_t)fminf(ceilf((whole.x + whole.w) * px), (float)e.width_px);
    const int32_t y1 = (int32_t)fminf(ceilf((whole.y + whole.h) * px), (float)e.height_px);
    DragPicture p = {
        .width = (uint32_t)(x1 - x0), .height = (uint32_t)(y1 - y0),
        .x = x0 - (int32_t)lroundf(w->press.x * px), .y = y0 - (int32_t)lroundf(w->press.y * px),
    };
    const size_t size = (size_t)e.width_px * e.height_px * 4u;
    uint8_t *shown = malloc(size);
    p.pixels = calloc((size_t)p.width * p.height, 4u);
    if (!shown || !p.pixels || !ui_renderer_read(ui_canvas_renderer(w->canvas), shown, size)) {
        free(shown);
        free(p.pixels);
        return (DragPicture){ 0 };
    }
    for (uint32_t i = 0; i < count; i++) {
        const Box b = within(boxes[i], all), in = { b.x * px - (float)x0, b.y * px - (float)y0, b.w * px, b.h * px };
        for (uint32_t y = (uint32_t)fmaxf(in.y, 0.0f); b.w > 0.0f && y < p.height && (float)y < in.y + in.h; y++) {
            for (uint32_t x = (uint32_t)fmaxf(in.x, 0.0f); x < p.width && (float)x < in.x + in.w; x++) {
                const uint8_t *from = shown + ((size_t)(y + (uint32_t)y0) * e.width_px + x + (uint32_t)x0) * 4u;
                uint8_t *to = p.pixels + ((size_t)y * p.width + x) * 4u;
                const float a = covers(in, radius * px, (float)x + 0.5f, (float)y + 0.5f);
                for (int c = 0; c < 4; c++) to[c] = (uint8_t)fmaxf(to[c], from[c] * a + 0.5f);
            }
        }
    }
    free(shown);
    return p;
}

static bool hand_over(Window *w, Cargo *cargo, uint32_t ways, DragWay first, const DragPicture *picture) {
    board_keep(BOARD_DRAG, cargo);
    if (!w->desktop->drag(w, ways, first, picture)) {
        board_keep(BOARD_DRAG, NULL);
        return false;
    }
    // The system has the pointer now, and keeps the release of the button.
    w->held = 0u;
    w->press.state = PRESS_NONE;
    touch_taken(w);
    input_leave(w);
    return true;
}
// Hands the cargo to the desktop, or to the board of a test, which only blood_ui_drag_private moves.
static bool lend(Window *w, Cargo *cargo, uint32_t ways, DragWay first, const Box *boxes, uint32_t count, float radius) {
    if (!w->desktop) return board_of_tests() && board_write(w, BOARD_DRAG, cargo);
    DragPicture picture = picture_of(w, boxes, count, radius);
    const bool goes = hand_over(w, cargo, ways, first, &picture);
    free(picture.pixels);
    return goes;
}
// Some pages only drag within themselves, and give no type for others. The desktop needs one all the same.
#define TYPE_WITHIN "application/x-codevisor-page"
bool drag_guest(Window *w, uint32_t slot, const GuestLoan *loan) {
    const GuestLoad *l = &loan->load;
    Cargo *cargo = board_cargo(BOARD_DRAG) ? NULL : cargo_create();
    if (!cargo) return false;
    bool good = true;
    if (*loan->name) good = cargo_add_content(cargo, loan->name, loan->bytes, loan->size);
    else if (l->link_size) good = cargo_add(cargo, TYPE_FILES, l->link, l->link_size);
    if (good && l->html_size) good = cargo_add(cargo, "text/html", l->html, l->html_size);
    if (good && l->text_size) good = cargo_add(cargo, TYPE_TEXT, l->text, l->text_size);
    else if (good && l->link_size) good = cargo_add(cargo, TYPE_TEXT, l->link, l->link_size);
    if (good && !cargo->count) good = cargo_add(cargo, TYPE_WITHIN, "", 0u);
    if (!good) {
        cargo_free(cargo);
        return false;
    }
    const uint32_t ways = loan->ways & (WAY_COPY | WAY_MOVE | WAY_LINK);
    const DragPicture picture = { .width = loan->width, .height = loan->height, .x = loan->x, .y = loan->y, .pixels = (uint8_t *)loan->picture };
    if (!hand_over(w, cargo, ways, ways & WAY_COPY ? WAY_COPY : ways & WAY_MOVE ? WAY_MOVE : WAY_LINK, &picture)) return false;
    forget_lent();
    lent = (typeof(lent)){ .state = LENT_GUEST, .host = w->handle, .slot = slot };
    return true;
}
// Without a pressed button there is nothing to hold on to.
static bool can_lend(const Window *w) { return w && (w->desktop ? (w->held & 1u << UI_BUTTON_LEFT) != 0u && !board_cargo(BOARD_DRAG) : board_of_tests() != NULL); }

typedef struct { CarriedHead head; char *source, *name; Box *lines; uint32_t line_count; } Carried;
static bool read_carried(const uint8_t *bytes, size_t len, Carried *c) {
    Wire w = wire_of(bytes, len);
    *c = (Carried){ 0 };
    (void)wire_struct(&w, &c->head, sizeof c->head);
    c->source = words_copy(wire_words(&w));
    c->name = words_copy(wire_words(&w));
    const uint32_t n = c->head.kind == UI_PARCEL_WORDS && w.at < w.end ? wire_number(&w) : 0u;
    c->lines = n && n <= len / sizeof(DraggedLine) ? calloc(n, sizeof *c->lines) : NULL;
    for (; c->lines && c->line_count < n && w.state == WIRE_GOOD; c->line_count++) {
        DraggedLine line;
        (void)wire_struct(&w, &line, sizeof line);
        c->lines[c->line_count] = (Box){ line.x, line.y, line.w, line.h };
    }
    return c->source && w.state == WIRE_GOOD;
}
static Cargo *cargo_of(const Carried *c, PictureForm form) {
    const bool sized = c->head.width > 0u && c->head.height > 0u;
    Cargo *cargo = cargo_create();
    if (!cargo) return NULL;
    bool good = false;
    if (c->head.kind == UI_PARCEL_WORDS) good = cargo_add(cargo, TYPE_TEXT, c->source, strlen(c->source));
    else if (strncmp(c->source, "file:", 5u) == 0) {
        struct stat info;
        const char *path = c->source + 5;
        good = stat(path, &info) == 0 && S_ISREG(info.st_mode) && cargo_add_file(cargo, path);
        if (good && sized) good = cargo_add_picture(cargo, open(path, O_RDONLY | O_CLOEXEC), c->name, PICTURE_ALONE);
    } else if (sized) {
        // Nobody but our own windows can show a picture that only has a name.
        const int file = picture_held(c->source);
        good = (file >= 0 || (form == PICTURE_WITH_FILE && strncmp(c->source, "held:", 5u) != 0)) && cargo_add_picture(cargo, file, c->name, form);
    }
    if (good) return cargo;
    cargo_free(cargo);
    return NULL;
}
static bool drag_carried(Window *w, Carried *c, Box at, float radius) {
    Cargo *cargo = can_lend(w) ? cargo_of(c, PICTURE_WITH_FILE) : NULL;
    if (!cargo) return false;
    const bool words = c->head.kind == UI_PARCEL_WORDS;
    // Selected text is lifted line by line, as far as it shows.
    for (uint32_t i = 0; i < c->line_count; i++) c->lines[i] = within((Box){ c->lines[i].x + at.x, c->lines[i].y + at.y, c->lines[i].w, c->lines[i].h }, at);
    // Text moves within its editor. For others the desktop can't tell whether it is ours, so they may ask for that too.
    if (!lend(w, cargo, words ? WAY_COPY | WAY_MOVE : WAY_COPY, WAY_COPY, c->line_count ? c->lines : &at, c->line_count ? c->line_count : 1u, words ? 0.0f : radius)) return false;
    forget_lent();
    lent = (typeof(lent)){
        .state = LENT_PARCEL, .host = w->handle, .width = words ? 0u : c->head.width, .height = words ? 0u : c->head.height, .source = c->source, .name = c->name,
    };
    c->source = c->name = NULL;
    return true;
}
// Copies the parcel, or with a `radius` of 0 or more starts to drag it from the box, in points.
uint64_t blood_ui_send_parcel(uint64_t host, float x, float y, float width, float height, float radius, const uint8_t *parcel, uint64_t len) {
    BORROW(w, host);
    Carried c;
    bool good = read_carried(parcel, len, &c) && w;
    if (good && radius >= 0.0f) good = drag_carried(w, &c, (Box){ x, y, width, height }, radius);
    else if (good) {
        Cargo *cargo = cargo_of(&c, PICTURE_ALONE);
        good = cargo && board_write(w, BOARD_CLIPBOARD, cargo);
    }
    free(c.source);
    free(c.name);
    free(c.lines);
    return good;
}

enum { SHOWN = 100 };
typedef struct { Bytes parcels; Box boxes[SHOWN]; uint32_t shown; } FilesSeen;
// The files of `lend_wire`, and with `seen` what the app hears of them when they come back to it.
static Cargo *cargo_of_files(const uint8_t *files, uint64_t len, FilesSeen *seen) {
    Cargo *cargo = files ? cargo_create() : NULL;
    if (!cargo) return NULL;
    Wire wire = wire_of(files, len);
    Bytes list = { 0 }, paths = { 0 };
    for (uint32_t n = wire_number(&wire); n > 0u && wire.state == WIRE_GOOD; n--) {
        LentFile file;
        (void)wire_struct(&wire, &file, sizeof file);
        char *path = words_copy(wire_words_of(&wire, file.path_bytes));
        if (path) {
            if (seen && seen->shown < SHOWN) seen->boxes[seen->shown++] = (Box){ file.x, file.y, file.w, file.h };
            if (seen) parcel_add_path(&seen->parcels, path);
            (void)(bytes_add_uri(&list, path) && bytes_add(&list, "\r\n", 2u) && (!paths.len || bytes_add(&paths, "\n", 1u)) && bytes_add(&paths, path, strlen(path)));
        }
        free(path);
    }
    const bool good = wire.state == WIRE_GOOD && paths.len && cargo_add(cargo, TYPE_FILES, list.at, list.len - 2u) && cargo_add(cargo, TYPE_TEXT, paths.at, paths.len);
    bytes_free(&list);
    bytes_free(&paths);
    if (good) return cargo;
    cargo_free(cargo);
    return NULL;
}
uint64_t blood_ui_copy_files(uint64_t host, const uint8_t *files, uint64_t len) {
    BORROW(w, host);
    Cargo *cargo = w ? cargo_of_files(files, len, NULL) : NULL;
    return cargo && board_write(w, BOARD_CLIPBOARD, cargo);
}
uint64_t blood_ui_lend_files(uint64_t host, uint64_t movable, const uint8_t *files, uint64_t len) {
    static uint64_t last;
    BORROW(w, host);
    FilesSeen seen = { 0 };
    Cargo *cargo = can_lend(w) ? cargo_of_files(files, len, &seen) : NULL;
    if (!cargo || !lend(w, cargo, movable ? WAY_COPY | WAY_MOVE | WAY_LINK : WAY_COPY | WAY_LINK, movable ? WAY_MOVE : WAY_COPY, seen.boxes, seen.shown, 0.0f)) {
        bytes_free(&seen.parcels);
        return 0;
    }
    forget_lent();
    lent = (typeof(lent)){ .state = LENT_FILES, .host = host, .number = ++last, .files = seen.parcels };
    window_push(w, (HostEvent){ .kind = UI_EV_DROP, .mods = UI_DROP_LENT, .t_ns = host_now() });
    return last;
}

// ---- For tests

// What a desktop does with a drag that carries the private board. Returns how the app takes it. With UI_DROP_OWN it is
// what a window lent out last, and with UI_DROP_COPY it can only be copied.
uint64_t blood_ui_drag_private(uint64_t host, uint64_t phase, float x, float y) {
    BORROW(w, host);
    if (!w || !board_of_tests()) return 0;
    const uint32_t how = (uint32_t)phase & (UI_DROP_COPY | UI_DROP_OPT | UI_DROP_CMD | UI_DROP_CTRL | UI_DROP_LINKS);
    if ((phase & 7u) == UI_DROP_OVER) {
        (void)goes_over(w, x, y, WAY_COPY | WAY_MOVE | WAY_LINK, how, phase & UI_DROP_OWN ? FROM_US : FROM_OTHERS);
        return takes();
    }
    DragWay way = WAY_NONE;
    if ((phase & 7u) == UI_DROP_LAND) way = drag_lands(w); else goes_away(w);
    // A parcel can be dragged again and again.
    if (phase & UI_DROP_OWN && lent.state == LENT_FILES) {
        note_end(way);
        forget_lent();
    }
    return way != WAY_NONE;
}
// Puts on the private board what a drag of a picture without a file carries.
uint64_t blood_ui_promise_private(const uint8_t *parcel, uint64_t len) {
    Carried c;
    Cargo *cargo = read_carried(parcel, len, &c) && board_of_tests() ? cargo_of(&c, PICTURE_WITH_FILE) : NULL;
    free(c.source);
    free(c.name);
    free(c.lines);
    return cargo && board_write(NULL, BOARD_DRAG, cargo);
}
// Here files are there once they land, so nothing has to be waited for, and no folder is left.
uint64_t blood_ui_arrive_private(uint64_t wait_ms) { (void)wait_ms; return 1; }

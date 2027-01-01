// The clipboard and the selection on X11. Whoever owns one is asked for what is there, and answers each time.
#define _GNU_SOURCE
#include "x11.h"
#include <poll.h>
#include <stdlib.h>
#include <string.h>

#define PIECE (256u * 1024u) // Of something long that goes from one app to another.
#define WAIT_NS 2000000000uLL

static const xcb_atom_t none = XCB_ATOM_NONE;

// ---- Events that wait

static struct { xcb_generic_event_t **all; size_t count, room; } later;

static bool keep_for_later(xcb_generic_event_t *e) {
    if (later.count == later.room) {
        const size_t room = later.room * 2u + 16u;
        xcb_generic_event_t **grown = realloc(later.all, room * sizeof *grown);
        if (!grown) return false;
        later.all = grown;
        later.room = room;
    }
    later.all[later.count++] = e;
    return true;
}
xcb_generic_event_t *x11_next(void) {
    if (!later.count) return xcb_poll_for_event(x11.c);
    xcb_generic_event_t *first = later.all[0];
    memmove(later.all, later.all + 1, --later.count * sizeof *later.all);
    return first;
}

// ---- Giving

xcb_atom_t x11_selection(Board board) { return board == BOARD_CLIPBOARD ? ATOM(CLIPBOARD) : board == BOARD_SELECTION ? (xcb_atom_t)XCB_ATOM_PRIMARY : ATOM(XdndSelection); }
static Board board_of(xcb_atom_t selection) {
    for (uint32_t b = 0; b < BOARD_COUNT; b++) if (x11_selection((Board)b) == selection) return (Board)b;
    return BOARD_COUNT;
}
xcb_atom_t x11_atom(const char *name) {
    xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(x11.c, xcb_intern_atom(x11.c, 0, (uint16_t)strlen(name), name), NULL);
    const xcb_atom_t atom = r ? r->atom : none;
    free(r);
    return atom;
}
bool x11_write(Board board, const Cargo *cargo) {
    (void)cargo; // board_cargo() has it from now on.
    x11.since[board] = x11.time;
    xcb_set_selection_owner(x11.c, x11.helper, x11_selection(board), x11.time);
    xcb_flush(x11.c);
    return true;
}
void x11_lost(const xcb_selection_clear_event_t *e) {
    const Board board = board_of(e->selection);
    if (board < BOARD_DRAG) board_keep(board, NULL);
}

// Something long that another app takes piece by piece.
typedef struct Sending {
    struct Sending *next;
    xcb_window_t to;
    xcb_atom_t property, type;
    size_t at;
    Bytes bytes;
} Sending;
static Sending *sendings;

// The other app took the last piece when it removes the property. An empty one is the end.
void x11_sent(xcb_window_t to, xcb_atom_t name) {
    for (Sending **at = &sendings; *at; at = &(*at)->next) {
        Sending *s = *at;
        if (s->to != to || s->property != name) continue;
        const size_t left = s->bytes.len - s->at, n = left < PIECE ? left : PIECE;
        x11_set(s->to, s->property, s->type, 8, s->bytes.at + s->at, (uint32_t)n);
        xcb_flush(x11.c);
        s->at += n;
        if (n) return;
        *at = s->next;
        xcb_change_window_attributes(x11.c, s->to, XCB_CW_EVENT_MASK, &(uint32_t){ 0u });
        bytes_free(&s->bytes);
        free(s);
        return;
    }
}
static bool give_types(Cargo *cargo, xcb_window_t to, xcb_atom_t into) {
    const char *names[CARGO_TYPES];
    xcb_atom_t all[CARGO_TYPES + 3] = { ATOM(TARGETS), ATOM(TIMESTAMP), ATOM(MULTIPLE) };
    const uint32_t n = cargo_types(cargo, names);
    for (uint32_t i = 0; i < n; i++) all[i + 3u] = x11_atom(names[i]);
    x11_set(to, into, XCB_ATOM_ATOM, 32, all, n + 3u);
    return true;
}
static bool give(Board board, xcb_window_t to, xcb_atom_t type, xcb_atom_t into) {
    Cargo *cargo = board < BOARD_COUNT ? board_cargo(board) : NULL;
    if (!cargo) return false;
    if (type == ATOM(TARGETS)) return give_types(cargo, to, into);
    if (type == ATOM(TIMESTAMP)) { x11_set(to, into, XCB_ATOM_INTEGER, 32, &x11.since[board], 1u); return true; }
    xcb_get_atom_name_reply_t *r = xcb_get_atom_name_reply(x11.c, xcb_get_atom_name(x11.c, type), NULL);
    char *name = r ? strndup(xcb_get_atom_name_name(r), (size_t)xcb_get_atom_name_name_length(r)) : NULL;
    const Bytes *bytes = name ? cargo_read(cargo, name) : NULL;
    free(name);
    free(r);
    if (!bytes) return false;
    // "TEXT" asks for whatever text there is.
    const xcb_atom_t as = type == ATOM(TEXT) ? ATOM(UTF8_STRING) : type;
    if (bytes->len <= PIECE) { x11_set(to, into, as, 8, bytes->at, (uint32_t)bytes->len); return true; }
    Sending *s = calloc(1, sizeof *s);
    if (!s || !bytes_add(&s->bytes, bytes->at, bytes->len)) { free(s); return false; }
    s->to = to;
    s->property = into;
    s->type = as;
    s->next = sendings;
    sendings = s;
    if (to != x11.helper) xcb_change_window_attributes(x11.c, to, XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_PROPERTY_CHANGE });
    x11_set(to, into, ATOM(INCR), 32, &(uint32_t){ (uint32_t)bytes->len }, 1u);
    return true;
}
// Several at once: pairs of a type and where it goes. What can't be had gets no place.
static bool give_many(const xcb_selection_request_event_t *e) {
    xcb_get_property_reply_t *p = x11_property(e->requestor, e->property, ATOM(ATOM_PAIR), 2u * CARGO_TYPES + 8u);
    xcb_atom_t *pairs = p ? xcb_get_property_value(p) : NULL;
    const uint32_t n = p && p->format == 32 ? (uint32_t)xcb_get_property_value_length(p) / 8u : 0u;
    for (uint32_t i = 0; i < n; i++) if (!give(board_of(e->selection), e->requestor, pairs[2u * i], pairs[2u * i + 1u])) pairs[2u * i + 1u] = none;
    if (n) x11_set(e->requestor, e->property, ATOM(ATOM_PAIR), 32, pairs, 2u * n);
    free(p);
    return n > 0u;
}
void x11_asked(const xcb_selection_request_event_t *e) {
    const xcb_atom_t into = e->property != none ? e->property : e->target;
    const bool given = e->target == ATOM(MULTIPLE) ? e->property != none && give_many(e) : give(board_of(e->selection), e->requestor, e->target, into);
    const xcb_selection_notify_event_t answer = {
        .response_type = XCB_SELECTION_NOTIFY, .time = e->time, .requestor = e->requestor, .selection = e->selection, .target = e->target, .property = given ? into : none,
    };
    xcb_send_event(x11.c, 0, e->requestor, 0u, (const char *)&answer);
    xcb_flush(x11.c);
}

// ---- Taking

// The next event of the helper that fits. Whoever asks us meanwhile gets an answer, and the rest waits its turn: the app
// isn't ready for it.
static xcb_generic_event_t *await(uint8_t type, xcb_atom_t name, uint64_t until) {
    for (;;) {
        xcb_generic_event_t *e;
        while ((e = xcb_poll_for_event(x11.c))) {
            const uint8_t is = e->response_type & 0x7Fu;
            const xcb_selection_notify_event_t *s = (const void *)e;
            const xcb_property_notify_event_t *p = (const void *)e;
            if (is == type && is == XCB_SELECTION_NOTIFY && s->requestor == x11.helper) return e;
            if (is == type && is == XCB_PROPERTY_NOTIFY && p->window == x11.helper && p->atom == name && p->state == XCB_PROPERTY_NEW_VALUE) return e;
            const bool ours = is == XCB_SELECTION_REQUEST || (is == XCB_PROPERTY_NOTIFY && p->state == XCB_PROPERTY_DELETE);
            if (!ours && keep_for_later(e)) continue;
            x11_handle(e);
            free(e);
        }
        const uint64_t now = blood_ui_probe_clock();
        struct pollfd on = { .fd = xcb_get_file_descriptor(x11.c), .events = POLLIN };
        if (now >= until || xcb_connection_has_error(x11.c)) return NULL;
        (void)poll(&on, 1u, (int)((until - now) / 1000000uLL) + 1);
    }
}
typedef enum { PIECE_LAST, PIECE_SOME, PIECE_FIRST, PIECE_BAD } PieceKind;
static PieceKind take_piece(Bytes *all) {
    xcb_get_property_reply_t *p = xcb_get_property_reply(x11.c, xcb_get_property(x11.c, 1, x11.helper, ATOM(CODEVISOR_SELECTION), XCB_ATOM_ANY, 0u, UINT32_MAX / 4u), NULL);
    if (!p) return PIECE_BAD;
    const size_t len = (size_t)xcb_get_property_value_length(p);
    const PieceKind kind = p->type == ATOM(INCR) ? PIECE_FIRST : !bytes_add(all, xcb_get_property_value(p), len) ? PIECE_BAD : len ? PIECE_SOME : PIECE_LAST;
    free(p);
    return kind;
}
uint8_t *x11_ask(xcb_atom_t selection, xcb_atom_t type, xcb_timestamp_t time, size_t *len) {
    xcb_delete_property(x11.c, x11.helper, ATOM(CODEVISOR_SELECTION));
    xcb_convert_selection(x11.c, x11.helper, selection, type, ATOM(CODEVISOR_SELECTION), time);
    xcb_flush(x11.c);
    xcb_selection_notify_event_t *e = (void *)await(XCB_SELECTION_NOTIFY, none, blood_ui_probe_clock() + WAIT_NS);
    const bool good = e && e->property != none;
    free(e);
    Bytes all = { 0 };
    *len = 0u;
    PieceKind kind = good ? take_piece(&all) : PIECE_BAD;
    if (kind == PIECE_FIRST) {
        do {
            xcb_flush(x11.c);
            xcb_generic_event_t *next = await(XCB_PROPERTY_NOTIFY, ATOM(CODEVISOR_SELECTION), blood_ui_probe_clock() + WAIT_NS);
            kind = next ? take_piece(&all) : PIECE_BAD;
            free(next);
        } while (kind == PIECE_SOME);
    }
    if (kind == PIECE_BAD) { bytes_free(&all); return NULL; }
    *len = all.len;
    return all.at;
}

void x11_name_types(TypeList *list, const xcb_atom_t *atoms, uint32_t count) {
    enum { MOST = sizeof list->all / sizeof *list->all };
    xcb_get_atom_name_cookie_t asks[MOST];
    for (uint32_t i = 0; i < list->count; i++) free(list->all[i]);
    list->count = 0u;
    if (count > MOST) count = MOST;
    for (uint32_t i = 0; i < count; i++) asks[i] = xcb_get_atom_name(x11.c, atoms[i]);
    for (uint32_t i = 0; i < count; i++) {
        xcb_get_atom_name_reply_t *r = xcb_get_atom_name_reply(x11.c, asks[i], NULL);
        char *name = r ? strndup(xcb_get_atom_name_name(r), (size_t)xcb_get_atom_name_name_length(r)) : NULL;
        free(r);
        if (name) list->all[list->count++] = name;
    }
}
const char *const *x11_types(Board board, uint32_t *count) {
    static TypeList asked;
    if (board == BOARD_DRAG) {
        const TypeList *dragged = x11_dragged_types();
        *count = dragged->count;
        return (const char *const *)dragged->all;
    }
    size_t len = 0u;
    uint8_t *atoms = x11_ask(x11_selection(board), ATOM(TARGETS), x11.time, &len);
    x11_name_types(&asked, (const void *)atoms, (uint32_t)(len / sizeof(xcb_atom_t)));
    free(atoms);
    *count = asked.count;
    return (const char *const *)asked.all;
}
uint8_t *x11_read(Board board, const char *type, size_t *len) {
    return board == BOARD_DRAG ? x11_dragged(type, len) : x11_ask(x11_selection(board), x11_atom(type), x11.time, len);
}

static bool on_a_screen(void *window, void *context) { (void)context; return ((Window *)window)->desktop == &x11_desktop && ((Window *)window)->native; }
// Asks whoever keeps the clipboard of apps that end to take it over, and waits for that.
void x11_leave_boards(void) {
    Cargo *cargo = board_cargo(BOARD_CLIPBOARD);
    if (!cargo || ui_host_table_for_each(&g_windows, on_a_screen, NULL)) return;
    xcb_get_selection_owner_reply_t *keeper = xcb_get_selection_owner_reply(x11.c, xcb_get_selection_owner(x11.c, ATOM(CLIPBOARD_MANAGER)), NULL);
    const bool some = keeper && keeper->owner != XCB_WINDOW_NONE;
    free(keeper);
    if (!some) return;
    size_t len;
    // The property says what to keep, and x11_ask() leaves it empty: then it is all there is.
    free(x11_ask(ATOM(CLIPBOARD_MANAGER), ATOM(SAVE_TARGETS), x11.time, &len));
}

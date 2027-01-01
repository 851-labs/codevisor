// The clipboard, the selection and drags on Wayland. Each is an offer of types, and a pipe for the one that is wanted.
#define _GNU_SOURCE
#include "wayland.h"
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <string.h>
#include <unistd.h>

#define READ_MS 2000 // Whoever gives or takes may be slow or gone, and we can't wait for them for ever.
enum { ACTION_COPY = WL_DATA_DEVICE_MANAGER_DND_ACTION_COPY, ACTION_MOVE = WL_DATA_DEVICE_MANAGER_DND_ACTION_MOVE };

// ---- What others offer

static void offer_free(Offer *o) {
    if (!o) return;
    if (o->kind == OFFER_DATA) wl_data_offer_destroy(o->data);
    else zwp_primary_selection_offer_v1_destroy(o->selected);
    for (uint32_t i = 0; i < o->count; i++) free(o->types[i]);
    free(o->types);
    free(o);
}
static void add_type(Offer *o, const char *type) {
    char **grown = o->count < 256u ? realloc(o->types, (o->count + 1u) * sizeof *grown) : NULL;
    if (!grown) return;
    o->types = grown;
    if ((o->types[o->count] = strdup(type))) o->count++;
}
static void data_type(void *offer, struct wl_data_offer *data, const char *type) { (void)data; add_type(offer, type); }
static void data_actions(void *offer, struct wl_data_offer *data, uint32_t actions) { (void)data; ((Offer *)offer)->actions = actions; }
static uint32_t ways_of(uint32_t actions) { return (actions & ACTION_COPY ? WAY_COPY : 0u) | (actions & ACTION_MOVE ? WAY_MOVE : 0u); }
static uint32_t actions_of(uint32_t ways) { return (ways & WAY_COPY ? ACTION_COPY : 0u) | (ways & WAY_MOVE ? ACTION_MOVE : 0u); }

static void visit_moves(void) {
    Offer *o = wl.offers[BOARD_DRAG];
    // Before its third version nothing said how a drag may end, and it was a copy.
    const uint32_t ways = wl_data_offer_get_version(o->data) >= 3u ? ways_of(o->actions) : WAY_COPY;
    (void)drag_over(wl.visit.over, wl.visit.x, wl.visit.y, ways, wl.visit.wish);
}
// The system sees the keys, and we don't. When it chose another way than the app, the person asked for that.
static void data_action(void *offer, struct wl_data_offer *data, uint32_t action) {
    (void)data;
    if (offer != wl.offers[BOARD_DRAG] || !wl.visit.over || !wl.visit.natural || !ways_of(action)) return;
    const DragWish wish = ways_of(action) == (uint32_t)wl.visit.natural ? ASKS_NOTHING : action == ACTION_MOVE ? ASKS_MOVE : ASKS_COPY;
    if (wish == wl.visit.wish) return;
    wl.visit.wish = wish;
    visit_moves();
}
static const struct wl_data_offer_listener data_offer_listener = { .offer = data_type, .source_actions = data_actions, .action = data_action };
static void selected_type(void *offer, struct zwp_primary_selection_offer_v1 *selected, const char *type) { (void)selected; add_type(offer, type); }
static const struct zwp_primary_selection_offer_v1_listener selected_offer_listener = { .offer = selected_type };

static void describe(Offer as) {
    offer_free(wl.described);
    wl.described = calloc(1, sizeof as);
    if (wl.described) *wl.described = as;
}
static void data_offer(void *data, struct wl_data_device *device, struct wl_data_offer *offer) {
    (void)data; (void)device;
    describe((Offer){ .kind = OFFER_DATA, .data = offer });
    if (wl.described) wl_data_offer_add_listener(offer, &data_offer_listener, wl.described);
    else wl_data_offer_destroy(offer);
}
static void selected_offer(void *data, struct zwp_primary_selection_device_v1 *device, struct zwp_primary_selection_offer_v1 *offer) {
    (void)data; (void)device;
    describe((Offer){ .kind = OFFER_SELECTED, .selected = offer });
    if (wl.described) zwp_primary_selection_offer_v1_add_listener(offer, &selected_offer_listener, wl.described);
    else zwp_primary_selection_offer_v1_destroy(offer);
}
static void puts_on(Board board, const void *offer) {
    if (board == BOARD_CLIPBOARD) clipboard_changed();
    offer_free(wl.offers[board]);
    wl.offers[board] = NULL;
    if (!offer || !wl.described || wl.described->data != offer) return;
    wl.offers[board] = wl.described;
    wl.described = NULL;
}
static void data_selection(void *data, struct wl_data_device *device, struct wl_data_offer *offer) { (void)data; (void)device; puts_on(BOARD_CLIPBOARD, offer); }
static void selected_selection(void *data, struct zwp_primary_selection_device_v1 *device, struct zwp_primary_selection_offer_v1 *offer) { (void)data; (void)device; puts_on(BOARD_SELECTION, offer); }
static const struct zwp_primary_selection_device_v1_listener selecting_listener = { .data_offer = selected_offer, .selection = selected_selection };

// ---- Reading

static uint64_t ms_after(int ms) { return blood_ui_probe_clock() + (uint64_t)ms * 1000000uLL; }
static bool ready(int fd, short events, uint64_t until) {
    for (;;) {
        const uint64_t now = blood_ui_probe_clock();
        struct pollfd p = { .fd = fd, .events = events };
        const int n = now < until ? poll(&p, 1u, (int)((until - now) / 1000000uLL) + 1) : 0;
        if (n > 0) return true;
        if (n == 0 || errno != EINTR) return false;
    }
}
static uint8_t *read_all(int fd, size_t *len) {
    Bytes all = { 0 };
    uint8_t part[65536];
    for (uint64_t until = ms_after(READ_MS); ready(fd, POLLIN, until);) {
        const ssize_t got = read(fd, part, sizeof part);
        if (got == 0) {
            *len = all.len;
            return bytes_add(&all, "", 0u) ? all.at : NULL;
        }
        if (got < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (got < 0 || all.len > (size_t)1 << 30 || !bytes_add(&all, part, (size_t)got)) break;
        until = ms_after(READ_MS);
    }
    bytes_free(&all);
    return NULL;
}
const char *const *wayland_types(Board board, uint32_t *count) {
    const Offer *o = wl.offers[board];
    *count = o ? o->count : 0u;
    return o ? (const char *const *)o->types : NULL;
}
uint8_t *wayland_read(Board board, const char *type, size_t *len) {
    const Offer *o = wl.offers[board];
    int ends[2];
    if (!o || pipe2(ends, O_CLOEXEC) != 0) return NULL;
    if (o->kind == OFFER_DATA) wl_data_offer_receive(o->data, type, ends[1]);
    else zwp_primary_selection_offer_v1_receive(o->selected, type, ends[1]);
    (void)close(ends[1]);
    (void)wl_display_flush(wl.display);
    (void)fcntl(ends[0], F_SETFL, O_NONBLOCK);
    uint8_t *got = read_all(ends[0], len);
    (void)close(ends[0]);
    return got;
}

// ---- What we offer

static void send(Board board, const char *type, int fd) {
    Cargo *cargo = board_cargo(board);
    const Bytes *bytes = cargo ? cargo_read(cargo, type) : NULL;
    const uint64_t until = ms_after(READ_MS);
    (void)fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    for (size_t at = 0; bytes && at < bytes->len;) {
        const ssize_t n = write(fd, bytes->at + at, bytes->len - at);
        if (n > 0) at += (size_t)n;
        else if (n < 0 && errno == EINTR) continue;
        else if (n == 0 || errno != EAGAIN || !ready(fd, POLLOUT, until)) break;
    }
    (void)close(fd);
}
static void haul_ends(DragWay way) {
    if (wl.sources[BOARD_DRAG]) wl_data_source_destroy(wl.sources[BOARD_DRAG]);
    wl.sources[BOARD_DRAG] = NULL;
    if (wl.haul.viewport) wp_viewport_destroy(wl.haul.viewport);
    if (wl.haul.icon) wl_surface_destroy(wl.haul.icon);
    if (wl.haul.buffer) wl_buffer_destroy(wl.haul.buffer);
    wl.haul = (typeof(wl.haul)){ 0 };
    drag_ends(way);
}
// The pointer is the system's during a drag, and some let whoever drags say how it looks.
static void show_way(void) {
    const uint32_t cursor = wl.haul.target == HAUL_REFUSED || !wl.haul.way ? CURSOR_DROPS_NOT : wl.haul.way == WAY_MOVE ? CURSOR_DROPS_MOVE : CURSOR_DROPS_COPY;
    Window *pointed = wl.pointed;
    wl.pointed = wl.haul.from;
    if (wl.haul.from) wl.haul.from->desktop->point(wl.haul.from, cursor);
    wl.pointed = pointed;
}
static Board board_of(void *board) { return (Board)(uintptr_t)board; }
static void source_target(void *board, struct wl_data_source *source, const char *type) {
    (void)source;
    if (board_of(board) != BOARD_DRAG) return;
    wl.haul.target = type ? HAUL_ACCEPTED : HAUL_REFUSED;
    show_way();
}
static void source_action(void *board, struct wl_data_source *source, uint32_t action) {
    (void)source;
    if (board_of(board) != BOARD_DRAG) return;
    wl.haul.way = (DragWay)ways_of(action);
    show_way();
}
static void source_send(void *board, struct wl_data_source *source, const char *type, int32_t fd) {
    if (source == wl.sources[board_of(board)]) send(board_of(board), type, fd); else (void)close(fd);
}
static void source_cancelled(void *board, struct wl_data_source *source) {
    const Board b = board_of(board);
    if (source != wl.sources[b]) { wl_data_source_destroy(source); return; }
    if (b == BOARD_DRAG) { haul_ends(WAY_NONE); return; }
    wl.sources[b] = NULL;
    wl_data_source_destroy(source);
    board_keep(b, NULL);
}
static void source_dropped(void *board, struct wl_data_source *source) { (void)board; (void)source; }
static void source_finished(void *board, struct wl_data_source *source) { if (board_of(board) == BOARD_DRAG && source == wl.sources[BOARD_DRAG]) haul_ends(wl.haul.way); }
static const struct wl_data_source_listener source_listener = {
    .target = source_target, .send = source_send, .cancelled = source_cancelled, .dnd_drop_performed = source_dropped, .dnd_finished = source_finished, .action = source_action,
};
static void selected_send(void *data, struct zwp_primary_selection_source_v1 *source, const char *type, int32_t fd) {
    (void)data;
    if (source == wl.selected) send(BOARD_SELECTION, type, fd); else (void)close(fd);
}
static void selected_cancelled(void *data, struct zwp_primary_selection_source_v1 *source) {
    (void)data;
    if (source == wl.selected) {
        wl.selected = NULL;
        board_keep(BOARD_SELECTION, NULL);
    }
    zwp_primary_selection_source_v1_destroy(source);
}
static const struct zwp_primary_selection_source_v1_listener selected_listener = { .send = selected_send, .cancelled = selected_cancelled };

static struct wl_data_source *source_of(Board board, const Cargo *cargo) {
    const char *types[CARGO_TYPES];
    const uint32_t n = cargo_types(cargo, types);
    struct wl_data_source *source = wl_data_device_manager_create_data_source(wl.data_manager);
    wl_data_source_add_listener(source, &source_listener, (void *)(uintptr_t)board);
    for (uint32_t i = 0; i < n; i++) wl_data_source_offer(source, types[i]);
    return source;
}
bool wayland_write(Board board, const Cargo *cargo) {
    const char *types[CARGO_TYPES];
    if (board == BOARD_SELECTION) {
        if (!wl.selecting) return false;
        if (wl.selected) zwp_primary_selection_source_v1_destroy(wl.selected);
        wl.selected = zwp_primary_selection_device_manager_v1_create_source(wl.selections);
        zwp_primary_selection_source_v1_add_listener(wl.selected, &selected_listener, NULL);
        for (uint32_t i = 0, n = cargo_types(cargo, types); i < n; i++) zwp_primary_selection_source_v1_offer(wl.selected, types[i]);
        zwp_primary_selection_device_v1_set_selection(wl.selecting, wl.selected, wl.serial);
    } else {
        if (!wl.data) return false;
        if (wl.sources[board]) wl_data_source_destroy(wl.sources[board]);
        wl.sources[board] = source_of(board, cargo);
        wl_data_device_set_selection(wl.data, wl.sources[board], wl.serial);
    }
    (void)wl_display_flush(wl.display);
    return true;
}

// ---- Drags

bool wayland_drag(Window *w, uint32_t ways, DragWay first, const DragPicture *picture) {
    (void)first; // Where it goes decides.
    if (!wl.data || wl.sources[BOARD_DRAG]) return false;
    struct wl_surface *origin = ((Native *)w->native)->surface;
    wl.sources[BOARD_DRAG] = source_of(BOARD_DRAG, board_cargo(BOARD_DRAG));
    if (wl_data_source_get_version(wl.sources[BOARD_DRAG]) >= 3u) wl_data_source_set_actions(wl.sources[BOARD_DRAG], actions_of(ways));
    wl.haul = (typeof(wl.haul)){ .from = w };
    wl.haul.buffer = picture->pixels ? wayland_buffer(picture->pixels, picture->width, picture->height) : NULL;
    if (wl.haul.buffer) wl.haul.icon = wl_compositor_create_surface(wl.compositor);
    wl_data_device_start_drag(wl.data, wl.sources[BOARD_DRAG], origin, wl.haul.icon, wl.press_serial);
    if (wl.haul.icon) {
        // Without the protocol for it a point has whole pixels.
        if (wl.viewporter) {
            wl.haul.viewport = wp_viewporter_get_viewport(wl.viewporter, wl.haul.icon);
            wp_viewport_set_destination(wl.haul.viewport, (int32_t)fmaxf(1.0f, roundf((float)picture->width / w->scale)), (int32_t)fmaxf(1.0f, roundf((float)picture->height / w->scale)));
        }
        wl_surface_attach(wl.haul.icon, wl.haul.buffer, (int32_t)lroundf((float)picture->x / w->scale), (int32_t)lroundf((float)picture->y / w->scale));
        wl_surface_damage(wl.haul.icon, 0, 0, INT32_MAX, INT32_MAX);
        wl_surface_commit(wl.haul.icon);
    }
    (void)wl_display_flush(wl.display);
    return true;
}

static void data_enter(void *data, struct wl_data_device *device, uint32_t serial, struct wl_surface *surface, wl_fixed_t x, wl_fixed_t y, struct wl_data_offer *offer) {
    (void)data; (void)device;
    puts_on(BOARD_DRAG, offer);
    Window *w = surface ? wl_surface_get_user_data(surface) : NULL;
    wl.visit = (typeof(wl.visit)){ .over = w, .serial = serial };
    if (!wl.offers[BOARD_DRAG]) { wl.visit.over = NULL; return; }
    if (!w) { wl_data_offer_accept(offer, serial, NULL); return; }
    wayland_place(w, x, y, &wl.visit.x, &wl.visit.y);
    visit_moves();
}
static void visit_ends(void) {
    wl.visit = (typeof(wl.visit)){ 0 };
    puts_on(BOARD_DRAG, NULL);
}
static void data_leave(void *data, struct wl_data_device *device) {
    (void)data; (void)device;
    if (wl.visit.over) drag_leaves(wl.visit.over);
    visit_ends();
}
static void data_motion(void *data, struct wl_data_device *device, uint32_t ms, wl_fixed_t x, wl_fixed_t y) {
    (void)data; (void)device; (void)ms;
    if (!wl.visit.over) return;
    wayland_place(wl.visit.over, x, y, &wl.visit.x, &wl.visit.y);
    visit_moves();
}
static void data_drop(void *data, struct wl_data_device *device) {
    (void)data; (void)device;
    if (!wl.visit.over) return;
    struct wl_data_offer *offer = wl.offers[BOARD_DRAG]->data;
    if (drag_lands(wl.visit.over) && wl_data_offer_get_version(offer) >= 3u) wl_data_offer_finish(offer);
    visit_ends();
}
static const struct wl_data_device_listener data_listener = {
    .data_offer = data_offer, .enter = data_enter, .leave = data_leave, .motion = data_motion, .drop = data_drop, .selection = data_selection,
};
void wayland_answer(Window *w, DragWay way, uint32_t ways) {
    const Offer *o = wl.offers[BOARD_DRAG];
    if (!o || wl.visit.over != w) return;
    if (wl.visit.wish == ASKS_NOTHING) wl.visit.natural = way;
    wl_data_offer_accept(o->data, wl.visit.serial, way && o->count ? o->types[0] : NULL);
    // What the app does on its own stays the first choice, so that it comes back once the keys are up.
    const uint32_t first = actions_of(wl.visit.natural), all = way ? actions_of(ways) | first : 0u;
    if (wl_data_offer_get_version(o->data) >= 3u) wl_data_offer_set_actions(o->data, all, all ? first : 0u);
    (void)wl_display_flush(wl.display);
}

void wayland_boards_forget(const Window *w) {
    if (wl.visit.over == w) wl.visit.over = NULL;
    if (wl.haul.from == w) wl.haul.from = NULL;
}
void wayland_open_boards(void) {
    if (wl.data_manager) {
        wl.data = wl_data_device_manager_get_data_device(wl.data_manager, wl.seat);
        wl_data_device_add_listener(wl.data, &data_listener, NULL);
    }
    if (wl.selections) {
        wl.selecting = zwp_primary_selection_device_manager_v1_get_device(wl.selections, wl.seat);
        zwp_primary_selection_device_v1_add_listener(wl.selecting, &selecting_listener, NULL);
    }
}

// Drags on X11, by the XDND protocol: whoever drags finds the window under the pointer itself, and both send each other
// messages. Our own windows hear of our own drags that way too.
#define _GNU_SOURCE
#include "x11.h"
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <xcb/shape.h>

enum { OLDEST = 3, NEWEST = 5, KEY_ESCAPE = 9 };
#define FINISH_NS 5000000000uLL // Who took a drop and hasn't read it by then may never say so.

static void send(xcb_window_t to, xcb_window_t window, xcb_atom_t type, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e) {
    const xcb_client_message_event_t m = { .response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = window, .type = type, .data.data32 = { a, b, c, d, e } };
    xcb_send_event(x11.c, 0, to, 0u, (const char *)&m);
    xcb_flush(x11.c);
}
static DragWay way_of(xcb_atom_t action) { return action == ATOM(XdndActionMove) ? WAY_MOVE : action == ATOM(XdndActionLink) ? WAY_LINK : action == XCB_ATOM_NONE ? WAY_NONE : WAY_COPY; }
static xcb_atom_t action_of(DragWay way) { return way == WAY_MOVE ? ATOM(XdndActionMove) : way == WAY_LINK ? ATOM(XdndActionLink) : way == WAY_COPY ? ATOM(XdndActionCopy) : (xcb_atom_t)XCB_ATOM_NONE; }
static DragWish wish_of(bool ctrl, bool shift) { return ctrl && shift ? ASKS_LINK : ctrl ? ASKS_COPY : shift ? ASKS_MOVE : ASKS_NOTHING; }

// ---- A drag over one of our windows

static struct {
    xcb_window_t source; // Who drags, or none.
    Window *over;
    TypeList types;
    xcb_timestamp_t time;
    uint32_t ways; // Those that it said at the start, or 0 when each message has one.
    enum { ANSWER_GIVEN, ANSWER_DUE } answer; // It waits for one after each message.
} visit;

const TypeList *x11_dragged_types(void) { return &visit.types; }

// Some apps have a file that is nowhere yet, and write it to the address that we put on their window, as file-roller does.
static uint8_t *save_directly(size_t *len) {
    char folder[] = "/tmp/dropped-XXXXXX", path[sizeof folder + 8], uri[sizeof path + 8];
    if (!mkdtemp(folder)) return NULL;
    (void)snprintf(path, sizeof path, "%s/file", folder);
    (void)snprintf(uri, sizeof uri, "file://%s", path);
    x11_set(visit.source, ATOM(XdndDirectSave0), x11_atom("text/plain"), 8, uri, (uint32_t)strlen(uri));
    size_t said = 0u;
    uint8_t *answer = x11_ask(ATOM(XdndSelection), ATOM(XdndDirectSave0), visit.time, &said);
    const int file = answer && said && *answer == 'S' ? open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW) : -1;
    Bytes all = { 0 };
    uint8_t part[65536];
    for (ssize_t n; file >= 0 && (n = read(file, part, sizeof part)) > 0 && bytes_add(&all, part, (size_t)n);) {}
    if (file >= 0) (void)close(file);
    (void)unlink(path);
    (void)rmdir(folder);
    free(answer);
    *len = all.len;
    return all.at;
}
uint8_t *x11_dragged(const char *type, size_t *len) {
    const char *named = strstr(type, ";name=");
    uint8_t *saved = named ? save_directly(len) : NULL;
    // Chromium never writes the file itself. It says "F" then, and has the bytes ready as this type.
    return saved ? saved : x11_ask(ATOM(XdndSelection), x11_atom(named ? "application/octet-stream" : type), visit.time, len);
}
// The name of such a file as one of its types, as Chromium says it on Wayland.
static void name_direct(void) {
    bool direct = false;
    for (uint32_t i = 0; i < visit.types.count; i++) {
        if (is_type(visit.types.all[i], TYPE_FILES)) return;
        direct = direct || strcmp(visit.types.all[i], "XdndDirectSave0") == 0;
    }
    xcb_get_property_reply_t *p = direct && visit.types.count < 256u ? x11_property(visit.source, ATOM(XdndDirectSave0), XCB_ATOM_ANY, 256u) : NULL;
    char *type = NULL;
    if (p && xcb_get_property_value_length(p) > 0 && asprintf(&type, "application/octet-stream;name=\"%.*s\"", xcb_get_property_value_length(p), (const char *)xcb_get_property_value(p)) > 0) {
        visit.types.all[visit.types.count++] = type;
    }
    free(p);
}

static void visit_ends(void) {
    visit.source = XCB_WINDOW_NONE;
    visit.over = NULL;
    visit.answer = ANSWER_GIVEN;
}
static void enters(Window *w, const uint32_t *data) {
    visit_ends();
    if (data[1] >> 24 < OLDEST) return;
    visit.source = data[0];
    visit.over = w;
    visit.ways = 0u;
    xcb_get_property_reply_t *p = data[1] & 1u ? x11_property(visit.source, ATOM(XdndTypeList), XCB_ATOM_ATOM, 256u) : NULL;
    if (p) x11_name_types(&visit.types, xcb_get_property_value(p), (uint32_t)xcb_get_property_value_length(p) / 4u);
    else x11_name_types(&visit.types, data + 2, data[4] ? 3u : data[3] ? 2u : data[2] ? 1u : 0u);
    free(p);
    name_direct();
    p = x11_property(visit.source, ATOM(XdndActionList), XCB_ATOM_ATOM, 8u);
    const xcb_atom_t *actions = p ? xcb_get_property_value(p) : NULL;
    for (int i = 0, n = p ? xcb_get_property_value_length(p) / 4 : 0; i < n; i++) visit.ways |= way_of(actions[i]);
    free(p);
    // So that we hear when it is gone. Our own helper stays.
    if (visit.source != x11.helper) xcb_change_window_attributes(x11.c, visit.source, XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_STRUCTURE_NOTIFY });
}
static void moves(Window *w, const uint32_t *data) {
    if (data[0] != visit.source || visit.over != w) return;
    visit.time = data[3];
    visit.answer = ANSWER_DUE;
    const xcb_window_t id = ((const Native *)w->native)->id, root = x11.screen->root;
    xcb_translate_coordinates_cookie_t place = xcb_translate_coordinates(x11.c, root, id, (int16_t)(data[2] >> 16), (int16_t)(data[2] & 0xFFFFu));
    xcb_query_pointer_cookie_t keys = xcb_query_pointer(x11.c, root);
    xcb_translate_coordinates_reply_t *at = xcb_translate_coordinates_reply(x11.c, place, NULL);
    xcb_query_pointer_reply_t *held = xcb_query_pointer_reply(x11.c, keys, NULL);
    const DragWish wish = held ? wish_of((held->mask & XCB_KEY_BUT_MASK_CONTROL) != 0, (held->mask & XCB_KEY_BUT_MASK_SHIFT) != 0) : ASKS_NOTHING;
    if (at && drag_over(w, x11_points(w, at->dst_x), x11_points(w, at->dst_y), visit.ways | way_of(data[4]), wish)) x11_answer(w, drag_way(), 0u);
    free(at);
    free(held);
}
void x11_answer(Window *w, DragWay way, uint32_t ways) {
    (void)ways; // Whoever drags sends the next place, and hears then.
    if (visit.over != w || visit.answer == ANSWER_GIVEN) return;
    visit.answer = ANSWER_GIVEN;
    // 2: it shall tell of each place.
    send(visit.source, visit.source, ATOM(XdndStatus), ((const Native *)w->native)->id, (way ? 1u : 0u) | 2u, 0u, 0u, action_of(way));
}
static void lands(Window *w, const uint32_t *data) {
    if (data[0] != visit.source || visit.over != w) return;
    visit.time = data[2];
    const DragWay way = drag_lands(w);
    send(visit.source, visit.source, ATOM(XdndFinished), ((const Native *)w->native)->id, way ? 1u : 0u, action_of(way), 0u, 0u);
    visit_ends();
}
static void leaves(void) {
    if (visit.over) drag_leaves(visit.over);
    visit_ends();
}

// ---- A drag of ours

static struct {
    enum { HAUL_NONE, HAUL_HELD, HAUL_LET_GO, HAUL_DROPPED } state; // Let go, and the window there hasn't said yet whether it takes it.
    Window *from;
    xcb_window_t icon;
    int32_t icon_x, icon_y; // From the pointer.
    uint32_t ways;
    DragWay first;
    xcb_window_t target, to; // The window under the pointer that takes drags, and who gets its messages.
    enum { TARGET_ANSWERED, TARGET_ASKED, TARGET_ASKED_TWICE } asked; // Something changed since it was asked.
    DragWay way; // How it takes the drag.
    int16_t x, y; // The pointer on the screen.
    xcb_timestamp_t time;
    uint64_t until; // HAUL_DROPPED
} haul;

static void haul_ends(DragWay way) {
    Window *from = haul.from;
    const int16_t x = haul.x, y = haul.y;
    if (haul.icon) xcb_destroy_window(x11.c, haul.icon);
    memset(&haul, 0, sizeof haul);
    drag_ends(way);
    if (!from) return;
    // The pointer is the app's again.
    const Native *n = from->native;
    xcb_translate_coordinates_reply_t *at = xcb_translate_coordinates_reply(x11.c, xcb_translate_coordinates(x11.c, x11.screen->root, n->id, x, y), NULL);
    from->shape = UINT32_MAX;
    if (at && at->dst_x >= 0 && at->dst_y >= 0 && at->dst_x < n->width_px && at->dst_y < n->height_px) input_move(from, x11_points(from, at->dst_x), x11_points(from, at->dst_y));
    else from->desktop->point(from, UI_CURSOR_DEFAULT);
    free(at);
    xcb_flush(x11.c);
}
static void show_way(void) {
    static const uint32_t cursors[] = { [WAY_NONE] = CURSOR_DROPS_NOT, [WAY_COPY] = CURSOR_DROPS_COPY, [WAY_MOVE] = CURSOR_DROPS_MOVE, [WAY_LINK] = CURSOR_DROPS_LINK };
    if (haul.from) haul.from->desktop->point(haul.from, cursors[haul.way]);
}
static DragWay wanted(void) {
    const uint32_t mods = keys_mods();
    const DragWish wish = wish_of((mods & UI_MOD_CMD) != 0u, (mods & UI_MOD_SHIFT) != 0u);
    const DragWay way = wish == ASKS_COPY ? WAY_COPY : wish == ASKS_MOVE ? WAY_MOVE : wish == ASKS_LINK ? WAY_LINK : haul.first;
    return haul.ways & way ? way : haul.first;
}
static void ask_target(void) {
    if (!haul.target) return;
    if (haul.asked != TARGET_ANSWERED) { haul.asked = TARGET_ASKED_TWICE; return; }
    haul.asked = TARGET_ASKED;
    send(haul.to, haul.target, ATOM(XdndPosition), x11.helper, 0u, (uint32_t)(uint16_t)haul.x << 16 | (uint16_t)haul.y, haul.time, action_of(wanted()));
}
static uint32_t card_of(xcb_window_t window, xcb_atom_t name, xcb_atom_t type) {
    xcb_get_property_reply_t *p = x11_property(window, name, type, 1u);
    const uint32_t value = p && p->format == 32 && xcb_get_property_value_length(p) >= 4 ? *(const uint32_t *)xcb_get_property_value(p) : 0u;
    free(p);
    return value;
}
// The outermost window under the pointer that takes drags. The icon lets everything through.
static xcb_window_t find_target(xcb_window_t *to, uint32_t *version) {
    xcb_window_t window = x11.screen->root;
    for (int depth = 0; depth < 32; depth++) {
        xcb_translate_coordinates_reply_t *at = xcb_translate_coordinates_reply(x11.c, xcb_translate_coordinates(x11.c, x11.screen->root, window, haul.x, haul.y), NULL);
        window = at ? at->child : XCB_WINDOW_NONE;
        free(at);
        if (!window) return XCB_WINDOW_NONE;
        const xcb_window_t proxy = card_of(window, ATOM(XdndProxy), XCB_ATOM_WINDOW);
        *to = proxy && card_of(proxy, ATOM(XdndProxy), XCB_ATOM_WINDOW) == proxy ? proxy : window;
        *version = card_of(*to, ATOM(XdndAware), XCB_ATOM_ATOM);
        if (*version >= OLDEST) return window;
    }
    return XCB_WINDOW_NONE;
}
static void leave_target(void) { if (haul.target) send(haul.to, haul.target, ATOM(XdndLeave), x11.helper, 0u, 0u, 0u, 0u); }
static void haul_moves(void) {
    xcb_window_t to = XCB_WINDOW_NONE;
    uint32_t version = 0u;
    const int32_t place[] = { haul.x + haul.icon_x, haul.y + haul.icon_y };
    if (haul.icon) xcb_configure_window(x11.c, haul.icon, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y, place);
    const xcb_window_t target = find_target(&to, &version);
    if (target != haul.target) {
        leave_target();
        haul.target = target;
        haul.to = to;
        haul.asked = TARGET_ANSWERED;
        haul.way = WAY_NONE;
        show_way();
        // The list has all types.
        if (target) send(to, target, ATOM(XdndEnter), x11.helper, (version < NEWEST ? version : NEWEST) << 24 | 1u, 0u, 0u, 0u);
    }
    ask_target();
    xcb_flush(x11.c);
}
static void let_go(void) {
    haul.state = HAUL_LET_GO;
    if (haul.icon) xcb_unmap_window(x11.c, haul.icon);
    if (haul.target && haul.asked != TARGET_ANSWERED) return;
    if (haul.target && haul.way) {
        haul.state = HAUL_DROPPED;
        haul.until = blood_ui_probe_clock() + FINISH_NS;
        send(haul.to, haul.target, ATOM(XdndDrop), x11.helper, 0u, haul.time, 0u, 0u);
        return;
    }
    leave_target();
    haul_ends(WAY_NONE);
}
static void hears_status(const uint32_t *data) {
    if (data[0] != haul.target || (haul.state != HAUL_HELD && haul.state != HAUL_LET_GO)) return;
    const bool again = haul.asked == TARGET_ASKED_TWICE;
    haul.way = data[1] & 1u ? way_of(data[4]) : WAY_NONE;
    haul.asked = TARGET_ANSWERED;
    show_way();
    if (again) ask_target();
    else if (haul.state == HAUL_LET_GO) let_go();
}
static void hears_finish(const uint32_t *data) {
    if (data[0] != haul.target || haul.state != HAUL_DROPPED) return;
    haul_ends(data[1] & 1u ? way_of(data[2]) : WAY_NONE);
}

static xcb_window_t show_icon(const DragPicture *p) {
    if (!p->pixels || p->width > 16384u || p->height > 16384u) return XCB_WINDOW_NONE;
    const xcb_window_t icon = xcb_generate_id(x11.c);
    const xcb_pixmap_t pixmap = xcb_generate_id(x11.c);
    const xcb_gcontext_t context = xcb_generate_id(x11.c);
    const xcb_colormap_t colors = xcb_generate_id(x11.c);
    const uint16_t w = (uint16_t)p->width, h = (uint16_t)p->height;
    xcb_create_pixmap(x11.c, x11.depth, pixmap, x11.screen->root, w, h);
    xcb_create_gc(x11.c, context, pixmap, 0u, NULL);
    // As many rows at once as a message holds.
    const uint32_t most = (xcb_get_maximum_request_length(x11.c) - 16u) / w;
    for (uint32_t y = 0; most && y < h; y += most) {
        const uint32_t rows = h - y < most ? h - y : most;
        xcb_put_image(x11.c, XCB_IMAGE_FORMAT_Z_PIXMAP, pixmap, context, w, (uint16_t)rows, 0, (int16_t)y, 0, x11.depth, rows * w * 4u, p->pixels + (size_t)y * w * 4u);
    }
    xcb_create_colormap(x11.c, XCB_COLORMAP_ALLOC_NONE, colors, x11.screen->root, x11.visual);
    const uint32_t values[] = { pixmap, 0u, 1u, colors };
    xcb_create_window(x11.c, x11.depth, icon, x11.screen->root, (int16_t)(haul.x + p->x), (int16_t)(haul.y + p->y), w, h, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, x11.visual,
        XCB_CW_BACK_PIXMAP | XCB_CW_BORDER_PIXEL | XCB_CW_OVERRIDE_REDIRECT | XCB_CW_COLORMAP, values);
    xcb_shape_rectangles(x11.c, XCB_SHAPE_SO_SET, XCB_SHAPE_SK_INPUT, XCB_CLIP_ORDERING_UNSORTED, icon, 0, 0, 0u, NULL);
    x11_set(icon, ATOM(_NET_WM_WINDOW_TYPE), XCB_ATOM_ATOM, 32, &ATOM(_NET_WM_WINDOW_TYPE_DND), 1u);
    xcb_map_window(x11.c, icon);
    xcb_free_colormap(x11.c, colors);
    xcb_free_gc(x11.c, context);
    xcb_free_pixmap(x11.c, pixmap);
    return icon;
}
bool x11_drag(Window *w, uint32_t ways, DragWay first, const DragPicture *picture) {
    if (haul.state != HAUL_NONE) return false;
    const char *names[CARGO_TYPES];
    xcb_atom_t types[CARGO_TYPES], actions[3];
    uint32_t n = cargo_types(board_cargo(BOARD_DRAG), names), allowed = 0u;
    for (uint32_t i = 0; i < n; i++) types[i] = x11_atom(names[i]);
    for (uint32_t way = WAY_COPY; way <= WAY_LINK; way *= 2u) if (ways & way) actions[allowed++] = action_of((DragWay)way);
    x11_set(x11.helper, ATOM(XdndTypeList), XCB_ATOM_ATOM, 32, types, n);
    x11_set(x11.helper, ATOM(XdndActionList), XCB_ATOM_ATOM, 32, actions, allowed);
    (void)x11_write(BOARD_DRAG, NULL);
    xcb_query_pointer_reply_t *at = xcb_query_pointer_reply(x11.c, xcb_query_pointer(x11.c, x11.screen->root), NULL);
    if (!at) return false;
    haul = (typeof(haul)){
        .state = HAUL_HELD, .from = w, .icon_x = picture->x, .icon_y = picture->y, .ways = ways, .first = first, .x = at->root_x, .y = at->root_y, .time = x11.time,
    };
    free(at);
    (void)x11_finger_drags(w, &haul.x, &haul.y);
    haul.icon = show_icon(picture);
    haul_moves();
    return true;
}

// ---- What happens meanwhile

bool x11_drag_message(Window *w, const xcb_client_message_event_t *e) {
    const uint32_t *data = e->data.data32;
    if (w && e->type == ATOM(XdndEnter)) enters(w, data);
    else if (w && e->type == ATOM(XdndPosition)) moves(w, data);
    else if (w && e->type == ATOM(XdndDrop)) lands(w, data);
    else if (w && e->type == ATOM(XdndLeave)) { if (data[0] == visit.source) leaves(); }
    else if (e->type == ATOM(XdndStatus)) hears_status(data);
    else if (e->type == ATOM(XdndFinished)) hears_finish(data);
    else return false;
    return true;
}
bool x11_drags_pointer(const xcb_ge_generic_event_t *g) {
    const xcb_input_button_press_event_t *e = (const void *)g;
    const bool moves = g->event_type == XCB_INPUT_MOTION || g->event_type == XCB_INPUT_TOUCH_UPDATE, lifts = g->event_type == XCB_INPUT_TOUCH_END;
    const bool up = g->event_type == XCB_INPUT_BUTTON_RELEASE, down = g->event_type == XCB_INPUT_BUTTON_PRESS;
    if (haul.state == HAUL_DROPPED && down && blood_ui_probe_clock() > haul.until) haul_ends(WAY_NONE);
    if (haul.state != HAUL_HELD) return false;
    if (moves || lifts || up || down) {
        x11.time = haul.time = e->time;
        haul.x = (int16_t)(e->root_x >> 16);
        haul.y = (int16_t)(e->root_y >> 16);
    }
    if (moves) haul_moves();
    if (lifts || (up && e->detail == 1u)) let_go();
    return moves || lifts || up || down || g->event_type == XCB_INPUT_ENTER || g->event_type == XCB_INPUT_LEAVE;
}
bool x11_drags_key(const xcb_key_press_event_t *e) {
    if (haul.state != HAUL_HELD) return false;
    if (e->detail != KEY_ESCAPE) return true;
    leave_target();
    haul_ends(WAY_NONE);
    return true;
}
void x11_drags_keys_changed(void) { if (haul.state == HAUL_HELD) ask_target(); }
void x11_drags_gone(xcb_window_t window) {
    if (window == visit.source && window) leaves();
}
void x11_drags_forget(const Window *w) {
    if (visit.over == w) leaves();
    if (haul.from != w) return;
    haul.from = NULL;
    if (haul.state == HAUL_DROPPED) return;
    leave_target();
    haul_ends(WAY_NONE);
}

// Drags on X11 from an app that has a file which is nowhere yet: this program is that app too, on a thread and a connection
// of its own. And who gets what somebody types behind a shortcut while a guest has the keyboard, and what a finger on the
// window does. Run it with test.sh, which starts a screen without a monitor for it.
#define _GNU_SOURCE
#include "x11.h"
#include "parcels.h"
#include "pictures.h"
#include "../mac/host_numbers_mac.h"
#include <assert.h>
#include <xcb/randr.h>
#include <xcb/shape.h>
#include <xcb/xcbext.h>
#include <sys/uio.h>
#include <fcntl.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define WAIT_NS 10000000000uLL
#define CONTENT "- [ ] buy milk\n"

// Chromium leaves the file to us, and file-roller writes it where we say.
typedef enum { HAS_THE_BYTES, WRITES_THE_FILE } Habit;
typedef struct { Habit habit; xcb_window_t over; atomic_bool finished; } OtherApp;

static xcb_atom_t atom(xcb_connection_t *c, const char *name) {
    xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(c, xcb_intern_atom(c, 0, (uint16_t)strlen(name), name), NULL);
    assert(r);
    const xcb_atom_t is = r->atom;
    free(r);
    return is;
}
static void tell(xcb_connection_t *c, xcb_window_t to, const char *type, const uint32_t *data) {
    xcb_client_message_event_t m = { .response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = to, .type = atom(c, type) };
    memcpy(m.data.data32, data, sizeof m.data.data32);
    xcb_send_event(c, 0, to, 0u, (const char *)&m);
    xcb_flush(c);
}
// Puts the file at the address that the other side wrote on our window.
static void write_file(xcb_connection_t *c, xcb_window_t own) {
    xcb_get_property_reply_t *p = xcb_get_property_reply(c, xcb_get_property(c, 0, own, atom(c, "XdndDirectSave0"), XCB_ATOM_ANY, 0u, 1024u), NULL);
    char uri[1024] = "";
    assert(p && xcb_get_property_value_length(p) < (int)sizeof uri);
    memcpy(uri, xcb_get_property_value(p), (size_t)xcb_get_property_value_length(p));
    free(p);
    assert(!strncmp(uri, "file:///", 8u));
    FILE *f = fopen(uri + 7, "wx");
    assert(f && fputs(CONTENT, f) >= 0 && fclose(f) == 0);
}
static void hand_over(xcb_connection_t *c, Habit habit, const xcb_selection_request_event_t *e) {
    const xcb_atom_t text = atom(c, "text/plain"), save = atom(c, "XdndDirectSave0"), bytes = atom(c, "application/octet-stream");
    xcb_selection_notify_event_t answer = { .response_type = XCB_SELECTION_NOTIFY, .time = e->time, .requestor = e->requestor, .selection = e->selection, .target = e->target };
    const char *gives = e->target == save ? (habit == WRITES_THE_FILE ? "S" : "F") : e->target == bytes && habit == HAS_THE_BYTES ? CONTENT : NULL;
    if (e->target == save && habit == WRITES_THE_FILE) write_file(c, e->owner);
    if (gives) {
        xcb_change_property(c, XCB_PROP_MODE_REPLACE, e->requestor, e->property, text, 8, (uint32_t)strlen(gives), gives);
        answer.property = e->property;
    }
    xcb_send_event(c, 0, e->requestor, 0u, (const char *)&answer);
    xcb_flush(c);
}
static void *other_app(void *context) {
    OtherApp *const app = context;
    xcb_connection_t *const c = xcb_connect(NULL, NULL);
    assert(!xcb_connection_has_error(c));
    const xcb_screen_t *const screen = xcb_setup_roots_iterator(xcb_get_setup(c)).data;
    const xcb_window_t own = xcb_generate_id(c);
    xcb_create_window(c, XCB_COPY_FROM_PARENT, own, screen->root, 0, 0, 10, 10, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, screen->root_visual, 0u, NULL);
    const xcb_atom_t save = atom(c, "XdndDirectSave0"), copy = atom(c, "XdndActionCopy");
    xcb_change_property(c, XCB_PROP_MODE_REPLACE, own, save, atom(c, "text/plain"), 8, 8u, "list.txt");
    xcb_set_selection_owner(c, own, atom(c, "XdndSelection"), XCB_CURRENT_TIME);
    tell(c, app->over, "XdndEnter", (uint32_t[5]){ own, 5u << 24, save, atom(c, "application/octet-stream"), 0u });
    tell(c, app->over, "XdndPosition", (uint32_t[5]){ own, 0u, 60u << 16 | 60u, XCB_CURRENT_TIME, copy });
    const xcb_atom_t status = atom(c, "XdndStatus"), finished = atom(c, "XdndFinished");
    enum { HOVERS, DROPPED } state = HOVERS;
    for (xcb_generic_event_t *e; !atomic_load(&app->finished) && (e = xcb_wait_for_event(c)); free(e)) {
        const xcb_client_message_event_t *const m = (const void *)e;
        const uint8_t is = e->response_type & 0x7Fu;
        if (is == XCB_SELECTION_REQUEST) hand_over(c, app->habit, (const void *)e);
        else if (is != XCB_CLIENT_MESSAGE) continue;
        else if (m->type == finished) atomic_store(&app->finished, true);
        else if (m->type != status || state == DROPPED) continue;
        else if (m->data.data32[1] & 1u) {
            tell(c, app->over, "XdndDrop", (uint32_t[5]){ own, 0u, XCB_CURRENT_TIME, 0u, 0u });
            state = DROPPED;
        } else tell(c, app->over, "XdndPosition", (uint32_t[5]){ own, 0u, 60u << 16 | 60u, XCB_CURRENT_TIME, copy });
    }
    xcb_disconnect(c);
    return NULL;
}

// The only file that came, as the app hears of it.
static void check_landed(uint64_t host) {
    uint8_t wire[1024];
    const uint64_t len = blood_ui_parcels(host, UI_PARCELS_LANDED, wire, sizeof wire);
    ParcelHead p = { 0 };
    Wire w = wire_of(wire, len);
    assert(len && len <= sizeof wire && wire_struct(&w, &p, sizeof p));
    char *const source = words_copy(wire_words(&w)), *const name = words_copy(wire_words(&w));
    assert(p.kind == UI_PARCEL_TEXT && p.state == UI_PARCEL_READY && !strcmp(name, "list.txt") && !strncmp(source, "held:", 5u));
    char text[64] = "";
    const int file = picture_held(source);
    assert(file >= 0 && pread(file, text, sizeof text - 1u, 0) == (ssize_t)strlen(CONTENT) && !strcmp(text, CONTENT));
    (void)close(file);
    assert(picture_release(strtoull(source + 5, NULL, 10)));
    free(source);
    free(name);
}
static void test_file_from(Habit habit, uint64_t host) {
    OtherApp app = { .habit = habit };
    {
        BORROW(w, host);
        app.over = ((const Native *)w->native)->id;
    }
    pthread_t thread;
    assert(pthread_create(&thread, NULL, other_app, &app) == 0);
    uint32_t landed = 0u;
    for (const uint64_t until = blood_ui_probe_clock() + WAIT_NS; !atomic_load(&app.finished) && blood_ui_probe_clock() < until;) {
        HostEvent all[64];
        const uint64_t n = blood_ui_poll(host, 20u, all, 64u);
        for (uint64_t i = 0; i < n; i++) {
            if (all[i].kind != UI_EV_DROP) continue;
            if ((all[i].mods & 7u) == UI_DROP_OVER) (void)blood_ui_answer_drop(host, UI_TAKES_COPY);
            if ((all[i].mods & 7u) != UI_DROP_LAND) continue;
            check_landed(host);
            landed++;
        }
    }
    assert(atomic_load(&app.finished) && pthread_join(thread, NULL) == 0 && landed == 1u);
}

// A guest that writes down what it gets, with ^ before a letter that Ctrl was held for.
typedef struct { char typed[32]; GuestKey last; } Page;
static void page_hears(void *self, const GuestKey *key) {
    Page *const page = self;
    if (!key->down) return;
    if (key->held & HELD_CONTROL) strcat(page->typed, "^");
    strncat(page->typed, &(char){ (char)key->plain }, 1u);
    page->last = *key;
}
static void page_lies(void *self, uint32_t width, uint32_t height, float scale, float each_second) { (void)self; (void)width; (void)height; (void)scale; (void)each_second; }
static void page_shows(void *self, bool shows) { (void)self; (void)shows; }
static void page_has_keyboard(void *self, bool has) { (void)self; (void)has; }

enum { PAGE = 7, CODE_A = 38, CODE_B = 56, CODE_L = 46 };
static void press(uint64_t host, uint32_t code, uint32_t mods) {
    BORROW(w, host);
    keys_set_mods(w, mods, 0u, 0u, 0u);
    keys_press(w, code, false);
    keys_release(w, code);
    keys_set_mods(w, 0u, 0u, 0u, 0u);
}
// What the app hears within a moment, written down in the same way.
static void app_hears(uint64_t host, char *typed) {
    for (const uint64_t until = blood_ui_probe_clock() + 60000000uLL; blood_ui_probe_clock() < until;) {
        HostEvent all[64];
        const uint64_t n = blood_ui_poll(host, 5u, all, 64u);
        for (uint64_t i = 0; i < n; i++) {
            if (all[i].kind == UI_INBOX_EV_KEY && all[i].mods & UI_MOD_CMD) strcat(typed, "^");
            if (all[i].kind == UI_INBOX_EV_KEY) strncat(typed, &(char){ (char)all[i].a }, 1u);
            if (all[i].kind == UI_INBOX_EV_TEXT) strncat(typed, &(char){ (char)all[i].b }, 1u);
        }
    }
}
// A shortcut and an arrow end for the app as they began, also when Ctrl goes up first. A letter is text, and has no end.
static void test_keys_go_up(uint64_t host) {
    enum { CODE_DOWN = 116, CTRL = 4 };
    {
        BORROW(w, host);
        keys_set_mods(w, CTRL, 0u, 0u, 0u);
        keys_press(w, CODE_A, false);
        keys_set_mods(w, 0u, 0u, 0u, 0u);
        keys_release(w, CODE_A);
        keys_press(w, CODE_DOWN, false);
        keys_release(w, CODE_DOWN);
        keys_press(w, CODE_B, false);
        keys_release(w, CODE_B);
    }
    int32_t down[2] = { 0 }, up[2] = { 0 };
    size_t pressed = 0, released = 0;
    for (const uint64_t until = blood_ui_probe_clock() + 60000000uLL; blood_ui_probe_clock() < until;) {
        HostEvent all[64];
        const uint64_t n = blood_ui_poll(host, 5u, all, 64u);
        for (uint64_t i = 0; i < n; i++) {
            if (all[i].kind == UI_INBOX_EV_KEY) { assert(pressed < 2u); down[pressed++] = all[i].a; }
            if (all[i].kind == UI_EV_KEY_UP) { assert(released < 2u); up[released++] = all[i].a; }
        }
    }
    assert(pressed == 2u && released == 2u && down[0] == 'a' && down[1] == UI_KEY_DOWN);
    assert(up[0] == down[0] && up[1] == down[1]);
}
static void type_address(uint64_t host) {
    press(host, CODE_L, 4u);
    press(host, CODE_A, 0u);
    press(host, CODE_B, 0u);
}
static void test_keys_behind_a_shortcut(uint64_t host) {
    static const GuestCalls calls = { .lies = page_lies, .shows = page_shows, .presses = page_hears, .has_keyboard = page_has_keyboard };
    Page page = { 0 };
    char app[32] = "";
    assert(guest_arrives(host, PAGE, &calls, &page));
    guest_has_keyboard(PAGE, true);
    // There is nothing of the page yet.
    type_address(host);
    app_hears(host, app);
    assert(!strcmp(app, "^lab") && !*page.typed);
    // The app gives the keyboard to something else for the shortcut.
    guest_appears(PAGE);
    *app = 0;
    type_address(host);
    assert(!strcmp(page.typed, "^l"));
    guest_returns_key(PAGE, &page.last);
    guest_has_keyboard(PAGE, false);
    app_hears(host, app);
    assert(!strcmp(page.typed, "^l") && !strcmp(app, "^lab"));
    // It does something else for it, and the page goes on.
    *app = 0;
    page.typed[0] = 0;
    guest_has_keyboard(PAGE, true);
    type_address(host);
    guest_returns_key(PAGE, &page.last);
    app_hears(host, app);
    assert(!strcmp(page.typed, "^lab") && !strcmp(app, "^l"));
    // The page keeps the shortcut.
    *app = 0;
    page.typed[0] = 0;
    type_address(host);
    assert(!strcmp(page.typed, "^l"));
    for (int i = 0; i < 4; i++) app_hears(host, app);
    assert(!strcmp(page.typed, "^lab") && !*app);
    guest_leaves(PAGE);
}

// A finger on the window, at a place on the screen. The screen of this test has none, so these are made up.
static void finger(xcb_window_t on, uint16_t type, uint32_t id, int x, int y) {
    xcb_translate_coordinates_reply_t *at = xcb_translate_coordinates_reply(x11.c, xcb_translate_coordinates(x11.c, x11.screen->root, on, (int16_t)x, (int16_t)y), NULL);
    assert(at);
    const xcb_input_touch_begin_event_t e = {
        .response_type = XCB_GE_GENERIC, .extension = x11.xinput, .event_type = type, .detail = id, .event = on,
        .root_x = x << 16, .root_y = y << 16, .event_x = at->dst_x * 65536, .event_y = at->dst_y * 65536,
    };
    free(at);
    x11_handle((const void *)&e);
}
static bool has_rect(uint64_t host, int left, int top, int width, int height) {
    for (const uint64_t until = blood_ui_probe_clock() + WAIT_NS; blood_ui_probe_clock() < until;) {
        HostEvent all[64];
        (void)blood_ui_poll(host, 5u, all, 64u);
        BORROW(w, host);
        const Native *n = w->native;
        if (n->x == left && n->y == top && n->width_px == width && n->height_px == height) return true;
    }
    return false;
}
// The window goes along with a finger on its bar, and with one on its edge it grows and shrinks, but not below its smallest.
static void test_fingers(uint64_t host) {
    enum { BEGIN = XCB_INPUT_TOUCH_BEGIN, MOVES = XCB_INPUT_TOUCH_UPDATE, END = XCB_INPUT_TOUCH_END };
    assert(x11.finger_events && !touch_works());
    xcb_window_t id;
    {
        BORROW(w, host);
        id = ((const Native *)w->native)->id;
    }
    (void)blood_ui_set_min_size(host, 200.0f, 120.0f);
    xcb_configure_window(x11.c, id, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y, (const uint32_t[]){ 100u, 80u });
    assert(has_rect(host, 100, 80, 300, 200));

    // The pointer goes along with a finger, and the window hears only of the finger.
    enum { TOUCHSCREEN = 77 };
    x11.pointers[x11.pointer_count++] = (Pointer){ TOUCHSCREEN, DEVICE_TOUCHSCREEN };
    for (uint16_t device = TOUCHSCREEN - 1; device <= TOUCHSCREEN; device++) {
        const xcb_input_motion_event_t e = {
            .response_type = XCB_GE_GENERIC, .extension = x11.xinput, .event_type = XCB_INPUT_MOTION, .event = id, .sourceid = device,
            .event_x = device << 16, .event_y = 90 << 16,
        };
        x11_handle((const void *)&e);
        BORROW(w, host);
        assert(w->at_x == TOUCHSCREEN - 1);
    }
    x11.pointer_count--;

    finger(id, BEGIN, 1u, 250, 100);
    finger(id, MOVES, 1u, 256, 100);
    assert(blood_ui_move_window(host) == 1u);
    finger(id, MOVES, 1u, 270, 130);
    finger(id, BEGIN, 2u, 200, 200); // Another one changes nothing.
    finger(id, MOVES, 1u, 300, 150);
    finger(id, END, 1u, 300, 150);
    assert(has_rect(host, 150, 130, 300, 200));
    {
        BORROW(w, host);
        assert(!w->held && !w->touch.fingers && !touch_window(1u) && !touch_window(2u));
    }

    finger(id, BEGIN, 3u, 150, 230);
    finger(id, MOVES, 3u, 130, 230);
    assert(has_rect(host, 130, 130, 320, 200));
    finger(id, MOVES, 3u, 400, 230);
    finger(id, END, 3u, 400, 230);
    assert(has_rect(host, 250, 130, 200, 200));

    // In the frame of a window manager, which tells it a new size and no place.
    const xcb_window_t frame = xcb_generate_id(x11.c);
    xcb_create_window(x11.c, XCB_COPY_FROM_PARENT, frame, x11.screen->root, 40, 50, 400, 300, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, x11.screen->root_visual, 0u, NULL);
    xcb_reparent_window(x11.c, id, frame, 5, 20);
    xcb_configure_window(x11.c, id, XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, (const uint32_t[]){ 300u, 200u });
    assert(has_rect(host, 45, 70, 300, 200));
    xcb_reparent_window(x11.c, id, x11.screen->root, 0, 0);
    xcb_destroy_window(x11.c, frame);
}

// A panel in parts: there is nothing of it between them, and a part that goes leaves nothing behind.
static bool covers(const xcb_rectangle_t *r, int n, int x, int y) {
    for (int i = 0; i < n; i++) if (x >= r[i].x && x < r[i].x + r[i].width && y >= r[i].y && y < r[i].y + r[i].height) return true;
    return false;
}
static void expect_parts(xcb_connection_t *c, xcb_window_t id, bool upper, bool lower) {
    xcb_shape_get_rectangles_reply_t *r = xcb_shape_get_rectangles_reply(c, xcb_shape_get_rectangles(c, id, XCB_SHAPE_SK_BOUNDING), NULL);
    assert(r);
    const xcb_rectangle_t *rows = xcb_shape_get_rectangles_rectangles(r);
    const int n = xcb_shape_get_rectangles_rectangles_length(r);
    assert(covers(rows, n, 100, 40) == upper);
    assert(covers(rows, n, 100, 110) == lower);
    assert(!covers(rows, n, 100, 75));                       // Between them.
    assert(!covers(rows, n, 21, 86));                        // The corner of the lower one.
    assert(!covers(rows, n, 5, 110) && !covers(rows, n, 100, 145)); // Its shadow.
    free(r);
}
static void test_panel_in_parts(void) {
    const uint64_t host = blood_ui_open(200u, 150u, (const uint8_t *)"Parts", 5u, UI_WINDOW_FLOATING_PANEL | UI_WINDOW_IN_PARTS);
    BORROW(w, host);
    assert(w && w->scale == 1.0f);
    const xcb_window_t id = ((const Native *)w->native)->id;
    xcb_connection_t *const c = xcb_connect(NULL, NULL);
    const float both[] = { 20, 85, 160, 50, 25, 20, 20, 160, 50, 16 };
    assert(blood_ui_set_panel_parts(host, both, 10u));
    (void)blood_ui_set_visible(host, 1u);
    expect_parts(c, id, true, true);
    assert(blood_ui_set_panel_parts(host, both, 5u));
    expect_parts(c, id, false, true);
    assert(!blood_ui_set_panel_parts(host, both, 7u) && !blood_ui_set_panel_parts(host, both, 1000u));
    xcb_disconnect(c);
    (void)blood_ui_close(host);
}

// xcb_randr_set_monitor gives up on a monitor that has no output.
static void add_monitor(const char *name, int16_t x, const xcb_randr_output_t *output) {
    struct { uint8_t major, minor; uint16_t length; xcb_window_t window; xcb_randr_monitor_info_t is; xcb_randr_output_t output; } m = {
        .window = x11.screen->root,
        .is = { .name = atom(x11.c, name), .nOutput = output ? 1u : 0u, .x = x, .width = 400u, .height = 600u, .width_in_millimeters = 100u, .height_in_millimeters = 150u },
        .output = output ? *output : 0u,
    };
    const xcb_protocol_request_t set = { .count = 1u, .ext = &xcb_randr_id, .opcode = XCB_RANDR_SET_MONITOR, .isvoid = 1u };
    struct iovec parts[3] = { [2] = { &m, output ? sizeof m : sizeof m - sizeof m.output } };
    const xcb_void_cookie_t sent = { xcb_send_request(x11.c, XCB_REQUEST_CHECKED, parts + 2, &set) };
    assert(!xcb_request_check(x11.c, sent));
}
// A window can go to any display, but not across two of them or under a panel.
static void test_fits_a_display(void) {
    const double s = x11.scale, across[] = { 300 / s, 0, 300 / s, 500 / s }, right[] = { 410 / s, 50 / s, 380 / s, 500 / s }, top[] = { 410 / s, 0, 380 / s, 500 / s };
    assert(x11_fits_a_display(across) && x11_fits_a_display(top));
    xcb_randr_get_monitors_reply_t *all = xcb_randr_get_monitors_reply(x11.c, xcb_randr_get_monitors(x11.c, x11.screen->root, 1), NULL);
    assert(all && all->nMonitors == 1u && all->nOutputs == 1u);
    add_monitor("left", 0, xcb_randr_monitor_info_outputs(xcb_randr_get_monitors_monitors_iterator(all).data));
    add_monitor("right", 400, NULL);
    free(all);
    assert(!x11_fits_a_display(across) && x11_fits_a_display(right) && x11_fits_a_display(top));
    x11_set(x11.screen->root, atom(x11.c, "_NET_WORKAREA"), XCB_ATOM_CARDINAL, 32, (const uint32_t[]){ 0, 30, 800, 570 }, 4);
    assert(!x11_fits_a_display(top) && x11_fits_a_display(right));
}

int main(void) {
    const uint64_t host = blood_ui_open(300u, 200u, (const uint8_t *)"Test", 4u, 0u);
    assert(host);
    test_file_from(HAS_THE_BYTES, host);
    test_file_from(WRITES_THE_FILE, host);
    test_keys_go_up(host);
    test_keys_behind_a_shortcut(host);
    test_fingers(host);
    test_fits_a_display();
    (void)blood_ui_close(host);
    test_panel_in_parts();
    (void)puts("x11: ok");
    return 0;
}

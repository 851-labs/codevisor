// The pointer, the keys and the input methods, which reach a page over the socket here.
#include "linux.h"

#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <xkbcommon/xkbcommon-keysyms.h>

// ---- The pointer

static uint32_t flags_of(uint32_t held) {
    static const struct { uint32_t held, flag; } all[] = {
        {HELD_SHIFT, EVENTFLAG_SHIFT_DOWN}, {HELD_CONTROL, EVENTFLAG_CONTROL_DOWN}, {HELD_ALT, EVENTFLAG_ALT_DOWN}, {HELD_LOGO, EVENTFLAG_COMMAND_DOWN},
        {HELD_LEFT, EVENTFLAG_LEFT_MOUSE_BUTTON}, {HELD_MIDDLE, EVENTFLAG_MIDDLE_MOUSE_BUTTON}, {HELD_RIGHT, EVENTFLAG_RIGHT_MOUSE_BUTTON},
    };
    uint32_t flags = 0;
    for (size_t i = 0; i < COUNT_OF(all); i++) if (held & all[i].held) flags |= all[i].flag;
    return flags;
}
// A wheel event has whole points, and the rest counts for the next one.
static int whole_of(float by, float *rest) {
    *rest += by;
    const int whole = (int)truncf(*rest);
    *rest -= (float)whole;
    return whole;
}
static void scroll(cef_browser_host_t *host, cef_mouse_event_t at, const GuestPointer *to) {
    static float across, down;
    if (to->precise) at.modifiers |= EVENTFLAG_PRECISION_SCROLLING_DELTA;
    const int x = whole_of(to->across, &across), y = whole_of(to->down, &down);
    if (x || y) host->send_mouse_wheel_event(host, &at, x, y);
}
static void click(Page *page, cef_browser_host_t *host, const cef_mouse_event_t *at, const GuestPointer *to) {
    static const cef_mouse_button_type_t buttons[] = {[GUEST_LEFT] = MBT_LEFT, [GUEST_MIDDLE] = MBT_MIDDLE, [GUEST_RIGHT] = MBT_RIGHT};
    if (to->act == GUEST_DOWN) {
        begin_clipboard();
        drop_menus(page);
    }
    if (to->button == GUEST_LEFT && to->act == GUEST_DOWN) select_by_pointer(page, true);
    if (to->button < COUNT_OF(buttons)) host->send_mouse_click_event(host, at, buttons[to->button], to->act == GUEST_UP, (int)to->clicks);
    else if (to->act == GUEST_DOWN && to->button == GUEST_BACK) page->browser->go_back(page->browser);
    else if (to->act == GUEST_DOWN) page->browser->go_forward(page->browser);
    if (to->button == GUEST_LEFT && to->act == GUEST_UP) select_by_pointer(page, false);
    if (to->button == GUEST_MIDDLE && to->act == GUEST_UP) release_middle(page, at);
}
void point(Page *page, const GuestPointer *to) {
    const Corner corner = corner_of(page);
    const double scale = scale_of(page);
    const cef_mouse_event_t at = {(int)floor(to->x - corner.x / scale), (int)floor(to->y - corner.y / scale), flags_of(to->held)};
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    switch ((GuestAct)to->act) {
    case GUEST_MOVES: host->send_mouse_move_event(host, &at, 0); break;
    case GUEST_LEAVES: host->send_mouse_move_event(host, &at, 1); break;
    case GUEST_DOWN: hide_hint(page); [[fallthrough]];
    case GUEST_UP: click(page, host, &at, to); break;
    case GUEST_SCROLLS: scroll(host, at, to); break;
    }
    RELEASE(host);
    if (to->act == GUEST_UP || to->act == GUEST_SCROLLS) touch_page(page);
}
// Chromium makes a tap, a scroll, a zoom or a menu of it, if the page has no use for it.
void touch(Page *page, const GuestFinger *is) {
    static const cef_touch_event_type_t types[] = {
        [GUEST_FINGER_DOWN] = CEF_TET_PRESSED, [GUEST_FINGER_MOVES] = CEF_TET_MOVED, [GUEST_FINGER_UP] = CEF_TET_RELEASED, [GUEST_FINGER_LOST] = CEF_TET_CANCELLED,
    };
    if (is->act >= COUNT_OF(types)) return;
    const Corner corner = corner_of(page);
    const float scale = (float)scale_of(page);
    // A grip is smaller than a finger.
    const float reach = has_grips(page) ? GUEST_GRIP_REACH : 0;
    const cef_touch_event_t event = {
        .id = (int)(is->id & INT32_MAX), .x = is->x - (float)corner.x / scale, .y = is->y - (float)corner.y / scale, .type = types[is->act], .modifiers = flags_of(is->held),
        .pointer_type = CEF_POINTER_TYPE_TOUCH, .radius_x = reach, .radius_y = reach,
    };
    if (is->act == GUEST_FINGER_DOWN) {
        hide_hint(page);
        begin_clipboard();
        drop_menus(page);
    }
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->send_touch_event(host, &event);
    RELEASE(host);
    if (is->act != GUEST_FINGER_DOWN) touch_page(page);
}

int CEF_CALLBACK cursor_changed(cef_display_handler_t *self, cef_browser_t *browser, cef_cursor_handle_t handle, cef_cursor_type_t type, const cef_cursor_info_t *own) {
    (void)self;
    (void)handle;
    (void)own;
    static const int32_t cursors[CT_NUM_VALUES] = {
        [CT_HAND] = GUEST_HAND, [CT_IBEAM] = GUEST_TEXT, [CT_VERTICALTEXT] = GUEST_TEXT, [CT_EASTRESIZE] = GUEST_ACROSS, [CT_WESTRESIZE] = GUEST_ACROSS,
        [CT_EASTWESTRESIZE] = GUEST_ACROSS, [CT_COLUMNRESIZE] = GUEST_ACROSS, [CT_NORTHRESIZE] = GUEST_UPRIGHT, [CT_SOUTHRESIZE] = GUEST_UPRIGHT,
        [CT_NORTHSOUTHRESIZE] = GUEST_UPRIGHT, [CT_ROWRESIZE] = GUEST_UPRIGHT, [CT_NORTHWESTRESIZE] = GUEST_NWSE, [CT_SOUTHEASTRESIZE] = GUEST_NWSE,
        [CT_NORTHWESTSOUTHEASTRESIZE] = GUEST_NWSE, [CT_NORTHEASTRESIZE] = GUEST_NESW, [CT_SOUTHWESTRESIZE] = GUEST_NESW, [CT_NORTHEASTSOUTHWESTRESIZE] = GUEST_NESW,
        [CT_NODROP] = GUEST_NOTHING, [CT_NOTALLOWED] = GUEST_NOTHING, [CT_COPY] = GUEST_COPIES, [CT_MOVE] = GUEST_MOVING, [CT_GRABBING] = GUEST_MOVING,
        [CT_GRAB] = GUEST_HAND, [CT_ALIAS] = GUEST_LINKS,
    };
    const Page *page = page_of(browser);
    const int32_t cursor = type < CT_NUM_VALUES ? cursors[type] : GUEST_ARROW;
    if (page) say(page->slot, SAY_CURSOR, &cursor, sizeof cursor, NULL, 0);
    RELEASE(browser);
    return 1;
}

// ---- Keys

// As Chromium counts keys on every system: a key has the number of the letter or the sign on it, in the American layout.
static int number_of(uint32_t sym) {
    if (sym >= XKB_KEY_a && sym <= XKB_KEY_z) return (int)(sym - XKB_KEY_a) + 'A';
    if ((sym >= XKB_KEY_A && sym <= XKB_KEY_Z) || (sym >= XKB_KEY_0 && sym <= XKB_KEY_9) || sym == XKB_KEY_space) return (int)sym;
    if (sym >= XKB_KEY_F1 && sym <= XKB_KEY_F24) return (int)(sym - XKB_KEY_F1) + 0x70;
    if (sym >= XKB_KEY_KP_0 && sym <= XKB_KEY_KP_9) return (int)(sym - XKB_KEY_KP_0) + 0x60;
    static const struct { uint32_t sym; int number; } all[] = {
        {XKB_KEY_BackSpace, 0x08}, {XKB_KEY_Tab, 0x09}, {XKB_KEY_ISO_Left_Tab, 0x09}, {XKB_KEY_Return, 0x0D}, {XKB_KEY_KP_Enter, 0x0D}, {XKB_KEY_Shift_L, 0x10},
        {XKB_KEY_Shift_R, 0x10}, {XKB_KEY_Control_L, 0x11}, {XKB_KEY_Control_R, 0x11}, {XKB_KEY_Alt_L, 0x12}, {XKB_KEY_Alt_R, 0x12}, {XKB_KEY_Pause, 0x13},
        {XKB_KEY_Caps_Lock, 0x14}, {XKB_KEY_Escape, 0x1B}, {XKB_KEY_Page_Up, 0x21}, {XKB_KEY_KP_Page_Up, 0x21}, {XKB_KEY_Page_Down, 0x22}, {XKB_KEY_KP_Page_Down, 0x22},
        {XKB_KEY_End, 0x23}, {XKB_KEY_KP_End, 0x23}, {XKB_KEY_Home, 0x24}, {XKB_KEY_KP_Home, 0x24}, {XKB_KEY_Left, 0x25}, {XKB_KEY_KP_Left, 0x25}, {XKB_KEY_Up, 0x26},
        {XKB_KEY_KP_Up, 0x26}, {XKB_KEY_Right, 0x27}, {XKB_KEY_KP_Right, 0x27}, {XKB_KEY_Down, 0x28}, {XKB_KEY_KP_Down, 0x28}, {XKB_KEY_Print, 0x2C},
        {XKB_KEY_Insert, 0x2D}, {XKB_KEY_KP_Insert, 0x2D}, {XKB_KEY_Delete, 0x2E}, {XKB_KEY_KP_Delete, 0x2E}, {XKB_KEY_Super_L, 0x5B}, {XKB_KEY_Super_R, 0x5C},
        {XKB_KEY_Menu, 0x5D}, {XKB_KEY_KP_Multiply, 0x6A}, {XKB_KEY_KP_Add, 0x6B}, {XKB_KEY_KP_Subtract, 0x6D}, {XKB_KEY_KP_Decimal, 0x6E}, {XKB_KEY_KP_Divide, 0x6F},
        {XKB_KEY_Num_Lock, 0x90}, {XKB_KEY_Scroll_Lock, 0x91}, {XKB_KEY_semicolon, 0xBA}, {XKB_KEY_equal, 0xBB}, {XKB_KEY_plus, 0xBB}, {XKB_KEY_comma, 0xBC},
        {XKB_KEY_minus, 0xBD}, {XKB_KEY_period, 0xBE}, {XKB_KEY_slash, 0xBF}, {XKB_KEY_grave, 0xC0}, {XKB_KEY_bracketleft, 0xDB}, {XKB_KEY_backslash, 0xDC},
        {XKB_KEY_bracketright, 0xDD}, {XKB_KEY_apostrophe, 0xDE},
    };
    for (size_t i = 0; i < COUNT_OF(all); i++) if (all[i].sym == sym) return all[i].number;
    return 0;
}
static uint32_t key_flags(const GuestKey *key) {
    const uint32_t side = key->sym == XKB_KEY_Shift_L || key->sym == XKB_KEY_Control_L || key->sym == XKB_KEY_Alt_L ? EVENTFLAG_IS_LEFT
        : key->sym == XKB_KEY_Shift_R || key->sym == XKB_KEY_Control_R || key->sym == XKB_KEY_Alt_R ? EVENTFLAG_IS_RIGHT : 0;
    const bool is_pad = key->sym >= XKB_KEY_KP_Space && key->sym <= XKB_KEY_KP_9;
    return flags_of(key->held) | side | (is_pad ? EVENTFLAG_IS_KEY_PAD : 0) | (key->repeats ? EVENTFLAG_IS_REPEAT : 0);
}
enum { MOST_CODES = 256, TAB_CODE = 23 };
static GuestKey pressed[MOST_CODES]; // By its code, for one that comes back.
void press(Page *page, const GuestKey *key) {
    select_by_key(page);
    if (key->down) {
        begin_clipboard();
        drop_menus(page);
        hide_hint(page);
    }
    if (key->down && key->code < MOST_CODES) pressed[key->code] = *key;
    const bool is_enter = key->sym == XKB_KEY_Return || key->sym == XKB_KEY_KP_Enter;
    const uint32_t text = is_enter ? '\r' : key->text;
    cef_key_event_t event = {
        .size = sizeof event, .type = key->down ? KEYEVENT_RAWKEYDOWN : KEYEVENT_KEYUP, .modifiers = key_flags(key), .windows_key_code = number_of(key->plain),
        .native_key_code = (int)key->code, .is_system_key = (key->held & HELD_ALT) != 0, .character = (char16_t)(text <= 0xFFFF ? text : 0),
        .unmodified_character = (char16_t)(is_enter ? '\r' : key->plain <= 0xFF ? key->plain : text <= 0xFFFF ? text : 0),
    };
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->send_key_event(host, &event);
    const bool types = key->down && (text >= ' ' || is_enter) && text != 0x7F && !(key->held & (HELD_CONTROL | HELD_ALT | HELD_LOGO));
    if (types && text > 0xFFFF) {
        char16_t both[] = {(char16_t)(0xD800 + ((text - 0x10000) >> 10)), (char16_t)(0xDC00 + ((text - 0x10000) & 0x3FF))};
        const cef_string_t letter = {both, 2, NULL};
        host->ime_commit_text(host, &letter, &(cef_range_t){UINT32_MAX, UINT32_MAX}, 0);
    } else if (types) {
        event.type = KEYEVENT_CHAR;
        event.windows_key_code = (int)text;
        host->send_key_event(host, &event);
    }
    RELEASE(host);
    if (!key->down) touch_page(page);
}
// The client gets it as it gave it. Nobody waits for its release.
void hand_over(Page *page, const cef_key_event_t *key, cef_event_handle_t event) {
    (void)event;
    const int code = key->native_key_code;
    if (key->type == KEYEVENT_RAWKEYDOWN && code >= 0 && code < MOST_CODES) say(page->slot, SAY_KEY, &pressed[code], sizeof pressed[code], NULL, 0);
}

static uint32_t keyed; // The page that has the keyboard, or 0.
static void set_focus(const Page *page, bool has) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->set_focus(host, has);
    RELEASE(host);
}
void key_page(Page *page, bool has) {
    keyed = has ? page->slot : keyed == page->slot ? 0 : keyed;
    // A page without the keyboard forgets its menu, which the client has open then.
    if (!has && menu_takes_keyboard(page)) return;
    if (!has) drop_menus(page);
    set_focus(page, has);
}
// Another site is another process of Chromium, which doesn't know yet that the page has the keyboard.
static void CEF_CALLBACK main_frame_changed(cef_frame_handler_t *self, cef_browser_t *browser, cef_frame_t *before, cef_frame_t *now) {
    (void)self;
    const Page *page = page_of(browser);
    if (now && page && page->browser && page->slot == keyed) set_focus(page, true);
    // What the new one selects is its own doing, also right after a click on a link.
    if (now && page) drop_selected(page);
    if (before) RELEASE(before);
    if (now) RELEASE(now);
    RELEASE(browser);
}
cef_frame_handler_t frames = {.base = BASE(cef_frame_handler_t), .on_main_frame_changed = main_frame_changed};
void CEF_CALLBACK keyboard_left(cef_focus_handler_t *self, cef_browser_t *browser, int next) {
    (void)self;
    const Page *page = page_of(browser);
    const GuestKey key = {.down = 1, .code = TAB_CODE, .sym = XKB_KEY_Tab, .plain = XKB_KEY_Tab, .text = '\t', .held = next ? 0 : HELD_SHIFT};
    if (page) say(page->slot, SAY_KEY, &key, sizeof key, NULL, 0);
    RELEASE(browser);
}

// ---- Input methods

void type_text(Page *page, const void *text, size_t size) {
    cef_string_t letters = string_of(text, size);
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->ime_commit_text(host, &letters, &(cef_range_t){UINT32_MAX, UINT32_MAX}, 0);
    RELEASE(host);
    cef_string_clear(&letters);
    touch_page(page);
}
static uint32_t letters_before(const char *text, size_t size, int32_t at) {
    cef_string_t part = string_of(text, at < 0 ? size : (size_t)at < size ? (size_t)at : size);
    const uint32_t count = (uint32_t)part.length;
    cef_string_clear(&part);
    return count;
}
void mark_text(Page *page, const void *bytes, size_t size) {
    Marked marked;
    if (size < sizeof marked) return;
    memcpy(&marked, bytes, sizeof marked);
    const char *text = (const char *)bytes + sizeof marked;
    size -= sizeof marked;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    if (!size) host->ime_cancel_composition(host);
    else {
        cef_string_t letters = string_of(text, size);
        const cef_range_t none = {UINT32_MAX, UINT32_MAX}, chosen = {letters_before(text, size, marked.from), letters_before(text, size, marked.to)};
        const cef_composition_underline_t line = {.size = sizeof line, .range = {0, (uint32_t)letters.length}, .style = CEF_CUS_SOLID};
        host->ime_set_composition(host, &letters, 1, &line, &none, &chosen);
        cef_string_clear(&letters);
    }
    RELEASE(host);
}

// Where the input method may show its list. Chromium says a place only while something is marked.
static struct { uint32_t slot; GuestCaret caret; } writing;
static void say_caret(const Page *page, GuestCaret caret) {
    writing.slot = page->slot;
    writing.caret = caret;
    say(page->slot, SAY_CARET, &caret, sizeof caret, NULL, 0);
}
void CEF_CALLBACK writing_changed(cef_render_handler_t *self, cef_browser_t *browser, cef_text_input_mode_t mode) {
    (void)self;
    const Page *page = page_of(browser);
    if (page && mode == CEF_TEXT_INPUT_MODE_NONE) say_caret(page, (GuestCaret){.writing = GUEST_WRITES_NOTHING});
    else if (page) ask_page(page, PAGE_WRITES);
    RELEASE(browser);
}
// An input method learns what somebody writes, so it has to know a password.
void writes_there(const Page *page, bool is_secret) { say_caret(page, (GuestCaret){.writing = is_secret ? GUEST_WRITES_SECRETS : GUEST_WRITES}); }
void CEF_CALLBACK composition_moved(cef_render_handler_t *self, cef_browser_t *browser, const cef_range_t *selected, size_t count, const cef_rect_t *places) {
    (void)self;
    (void)selected;
    const Page *page = page_of(browser);
    if (page && count && writing.slot == page->slot) {
        const Corner corner = corner_of(page);
        const float scale = (float)scale_of(page);
        GuestCaret caret = writing.caret;
        caret.x = (float)places[0].x + (float)corner.x / scale;
        caret.y = (float)places[0].y + (float)corner.y / scale;
        caret.width = 1;
        caret.height = (float)places[0].height;
        if (memcmp(&caret, &writing.caret, sizeof caret)) say_caret(page, caret);
    }
    RELEASE(browser);
}

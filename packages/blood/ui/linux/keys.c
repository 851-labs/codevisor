// The keyboard, as xkbcommon reads it. Ctrl stands for the Command of a Mac: an app hears of Ctrl+N what it hears of ⌘N
// there. What needs Control itself, such as a terminal, asks ui.key_style(), since only it knows what a key is for.
#define _GNU_SOURCE
#include "ibus.h"
#include <locale.h>
#include <string.h>
#include <xkbcommon/xkbcommon.h>
#include <xkbcommon/xkbcommon-compose.h>
#include <xkbcommon/xkbcommon-keysyms.h>

// ui.IME_ON, IME_READ_ONLY, IME_HOLDS_KEYS and IME_COMMANDS in ImeCursor.active, and ui.SECRET_INPUT in its `pad`.
enum { CARET_IN_TEXT = 1u, CARET_READS = 8u, CARET_HOLDS_KEYS = 16u, CARET_TAKES_COMMANDS = 32u, CARET_IN_TERMINAL = 256u };
#define CARET_IS_SECRET UINT32_MAX

static struct {
    struct xkb_context *context;
    struct xkb_keymap *map;
    struct xkb_state *state;
    struct xkb_compose_state *compose;
    bool composes; // The key that is down belongs to a sequence, so it doesn't repeat.
    // By its code: whether the person holds it, and what the app was told when it went down, which it hears again when it
    // goes up. A key that types is text for the app, and has no end.
    struct { bool held; int32_t told; } down[256];
    int32_t each_second, delay_ms;
    struct {
        enum { REPEAT_NONE, REPEAT_RUNS } state;
        Window *window;
        uint32_t code;
        uint64_t due;
    } repeat;
} keys = { .each_second = 25, .delay_ms = 400 };

struct xkb_context *keys_context(void) {
    if (!keys.context) keys.context = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
    return keys.context;
}

static void open_compose(void) {
    if (keys.compose || !keys_context()) return;
    const char *locale = setlocale(LC_CTYPE, NULL);
    const char *const from[] = { getenv("LC_ALL"), getenv("LC_CTYPE"), getenv("LANG") };
    for (size_t i = 0; i < 3u; i++) if (from[i] && *from[i]) { locale = from[i]; break; }
    const bool plain = !locale || !strcmp(locale, "C") || !strcmp(locale, "POSIX");
    struct xkb_compose_table *table = plain ? NULL : xkb_compose_table_new_from_locale(keys.context, locale, XKB_COMPOSE_COMPILE_NO_FLAGS);
    if (!table) table = xkb_compose_table_new_from_locale(keys.context, "en_US.UTF-8", XKB_COMPOSE_COMPILE_NO_FLAGS);
    if (!table) return;
    keys.compose = xkb_compose_state_new(table, XKB_COMPOSE_STATE_NO_FLAGS);
    xkb_compose_table_unref(table);
}

void keys_take_map(struct xkb_keymap *map) {
    struct xkb_state *state = map ? xkb_state_new(map) : NULL;
    if (!state) { xkb_keymap_unref(map); return; }
    xkb_state_unref(keys.state);
    xkb_keymap_unref(keys.map);
    keys.map = map;
    keys.state = state;
    open_compose();
}

uint32_t keys_mods(void) {
    static const struct { const char *name; uint32_t mod; } all[] = {
        { XKB_MOD_NAME_CTRL, UI_MOD_CMD }, { XKB_MOD_NAME_SHIFT, UI_MOD_SHIFT }, { XKB_MOD_NAME_ALT, UI_MOD_OPT }, { XKB_MOD_NAME_LOGO, UI_MOD_CTRL },
    };
    uint32_t mods = 0u;
    for (size_t i = 0; keys.state && i < 4u; i++) if (xkb_state_mod_name_is_active(keys.state, all[i].name, XKB_STATE_MODS_EFFECTIVE) > 0) mods |= all[i].mod;
    return mods;
}
void keys_set_mods(Window *w, uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group) {
    if (!keys.state) return;
    const uint32_t before = keys_mods();
    const xkb_layout_index_t layout = xkb_state_serialize_layout(keys.state, XKB_STATE_LAYOUT_EFFECTIVE);
    xkb_state_update_mask(keys.state, depressed, latched, locked, 0u, 0u, group);
    if (w && xkb_state_serialize_layout(keys.state, XKB_STATE_LAYOUT_EFFECTIVE) != layout) window_push(w, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
    if (w && keys_mods() != before) window_push(w, (HostEvent){ .kind = UI_EV_MODS, .mods = keys_mods(), .t_ns = host_now() });
}
void keys_set_repeat(int32_t each_second, int32_t delay_ms) {
    keys.each_second = each_second < 0 ? 0 : each_second > 200 ? 200 : each_second;
    keys.delay_ms = delay_ms > 0 ? delay_ms : 400;
    if (!keys.each_second) keys.repeat.state = REPEAT_NONE;
}

static int32_t named(xkb_keysym_t sym) {
    if (sym >= XKB_KEY_F1 && sym <= XKB_KEY_F12) return UI_KEY_F1 + (int32_t)(sym - XKB_KEY_F1);
    switch (sym) {
        case XKB_KEY_Tab: case XKB_KEY_ISO_Left_Tab: return UI_KEY_TAB;
        case XKB_KEY_Return: case XKB_KEY_KP_Enter: return UI_KEY_ENTER;
        case XKB_KEY_Escape: return UI_KEY_ESCAPE;
        case XKB_KEY_BackSpace: return UI_KEY_BACKSPACE;
        case XKB_KEY_space: return UI_KEY_SPACE;
        case XKB_KEY_Up: case XKB_KEY_KP_Up: return UI_KEY_UP;
        case XKB_KEY_Down: case XKB_KEY_KP_Down: return UI_KEY_DOWN;
        case XKB_KEY_Left: case XKB_KEY_KP_Left: return UI_KEY_LEFT;
        case XKB_KEY_Right: case XKB_KEY_KP_Right: return UI_KEY_RIGHT;
        case XKB_KEY_Insert: case XKB_KEY_KP_Insert: return UI_KEY_INSERT;
        case XKB_KEY_Delete: case XKB_KEY_KP_Delete: return UI_KEY_DELETE;
        case XKB_KEY_Home: case XKB_KEY_KP_Home: return UI_KEY_HOME;
        case XKB_KEY_End: case XKB_KEY_KP_End: return UI_KEY_END;
        case XKB_KEY_Page_Up: case XKB_KEY_KP_Page_Up: return UI_KEY_PAGE_UP;
        case XKB_KEY_Page_Down: case XKB_KEY_KP_Page_Down: return UI_KEY_PAGE_DOWN;
        default: return 0;
    }
}
// What a key types, where an accent that waits for its letter stands for itself.
static uint32_t text_of(xkb_keysym_t sym) {
    static const struct { xkb_keysym_t dead; uint32_t sign; } accents[] = {
        { XKB_KEY_dead_grave, '`' }, { XKB_KEY_dead_acute, 0xB4u }, { XKB_KEY_dead_circumflex, '^' }, { XKB_KEY_dead_tilde, '~' },
        { XKB_KEY_dead_diaeresis, 0xA8u }, { XKB_KEY_dead_abovering, 0x2DAu }, { XKB_KEY_dead_doubleacute, 0x2DDu },
        { XKB_KEY_dead_caron, 0x2C7u }, { XKB_KEY_dead_cedilla, 0xB8u }, { XKB_KEY_dead_breve, 0x2D8u },
    };
    for (size_t i = 0; i < sizeof accents / sizeof *accents; i++) if (accents[i].dead == sym) return accents[i].sign;
    return xkb_keysym_to_utf32(sym);
}
static bool is_text(uint32_t ch) { return ch >= 32u && ch != 127u && (ch < 0xD800u || ch > 0xDFFFu) && (ch < 0xF700u || ch > 0xF8FFu) && ch <= 0x10FFFFu; }
static bool is_letter(xkb_keysym_t sym) { return (sym >= 'a' && sym <= 'z') || (sym >= 'A' && sym <= 'Z'); }

// ---- Chords

typedef struct { xkb_layout_index_t layout; uint32_t letters; } LatinScan;
static void scan_key(struct xkb_keymap *map, xkb_keycode_t code, void *context) {
    LatinScan *scan = context;
    const xkb_keysym_t *syms;
    if (scan->layout >= xkb_keymap_num_layouts_for_key(map, code)) return;
    if (xkb_keymap_key_get_syms_by_level(map, code, scan->layout, 0u, &syms) == 1 && is_letter(syms[0])) scan->letters |= 1u << ((syms[0] | 32u) - 'a');
}
static bool is_latin(xkb_layout_index_t layout) {
    LatinScan scan = { .layout = layout };
    xkb_keymap_key_for_each(keys.map, scan_key, &scan);
    return __builtin_popcount(scan.letters) >= 20;
}
static xkb_keysym_t sym_without_shift(uint32_t code, xkb_layout_index_t layout) {
    const xkb_keysym_t *syms;
    if (layout >= xkb_keymap_num_layouts_for_key(keys.map, code)) return XKB_KEY_NoSymbol;
    return xkb_keymap_key_get_syms_by_level(keys.map, code, layout, 0u, &syms) == 1 ? syms[0] : XKB_KEY_NoSymbol;
}
// For a keyboard without any Latin letters, the key at the same place of an American one.
static xkb_keysym_t american(uint32_t code) {
    static const char places[] = {
        [10] = '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', [24] = 'q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '[', ']',
        [38] = 'a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', '\'', '`', [51] = '\\', 'z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '/',
    };
    return code < sizeof places && places[code] ? (xkb_keysym_t)places[code] : XKB_KEY_NoSymbol;
}
// The key that a chord names: the one that is printed on it, without what Shift makes of it. On a keyboard with other
// letters it is that of the Latin layout beside it, so Ctrl+C copies with a Russian one too.
static xkb_keysym_t chord_sym(uint32_t code, xkb_keysym_t sym) {
    const xkb_layout_index_t layout = xkb_state_key_get_layout(keys.state, code);
    if (named(sym) || layout == XKB_LAYOUT_INVALID || xkb_state_key_get_level(keys.state, code, layout) >= 2u) return sym;
    const xkb_keysym_t printed = sym_without_shift(code, layout);
    if (is_text(text_of(printed))) sym = printed;
    if (is_latin(layout)) return sym;
    for (xkb_layout_index_t i = 0; i < xkb_keymap_num_layouts(keys.map); i++) {
        if (i == layout || !is_latin(i)) continue;
        const xkb_keysym_t latin = sym_without_shift(code, i);
        return is_text(text_of(latin)) ? latin : sym;
    }
    const xkb_keysym_t place = american(code);
    return place != XKB_KEY_NoSymbol ? place : sym;
}

// ---- The layout, for ui.KeyLayout

// The layout that shortcuts go by while the keyboard is in `group`, as in chord_sym().
static xkb_layout_index_t shortcut_layout(xkb_layout_index_t group) {
    for (xkb_layout_index_t i = 0; !is_latin(group) && i < xkb_keymap_num_layouts(keys.map); i++) if (is_latin(i)) return i;
    return group;
}
bool keys_layout(uint32_t *out, size_t count) {
    // The keys in the order of ui.KEY_PLACES.
    static const uint8_t places[] = {
        10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 34, 35, 51, 47, 48, 59, 60, 61, 49,
        24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 38, 39, 40, 41, 42, 43, 44, 45, 46, 52, 53, 54, 55, 56, 57, 58, 94, 132, 97,
    };
    enum { PLACES = sizeof places };
    if (!keys.state || count <= PLACES) return false;
    const xkb_layout_index_t layout = shortcut_layout(xkb_state_serialize_layout(keys.state, XKB_STATE_LAYOUT_EFFECTIVE));
    if (!is_latin(layout)) return false; // Shortcuts go by the places of an American keyboard then.
    out[PLACES] = 0u;
    for (size_t i = 0; i < PLACES; i++) {
        const uint32_t ch = text_of(xkb_keysym_to_lower(sym_without_shift(places[i], layout)));
        out[i] = ch > 32u && is_text(ch) ? ch : 0u;
        const xkb_keysym_t *syms;
        if (layout >= xkb_keymap_num_layouts_for_key(keys.map, places[i])) continue;
        const int n = xkb_keymap_key_get_syms_by_level(keys.map, places[i], layout, 1u, &syms);
        if (!out[PLACES] && n == 1 && syms[0] == XKB_KEY_plus) out[PLACES] = out[i];
    }
    return true;
}

Letters keys_letters(const Window *w) {
    const UiImeCursor caret = window_caret(w);
    const uint32_t a = caret.active;
    if (!(a & CARET_IN_TEXT) || a & (CARET_READS | CARET_HOLDS_KEYS | CARET_TAKES_COMMANDS)) return LETTERS_ARE_KEYS;
    return caret.pad == CARET_IS_SECRET ? LETTERS_ARE_SECRET : LETTERS_ARE_TEXT;
}

// ---- Presses

static void type(Window *w, uint32_t ch, uint32_t mods) {
    if (is_text(ch)) window_push(w, (HostEvent){ .kind = UI_INBOX_EV_TEXT, .mods = mods, .b = (int32_t)ch, .t_ns = host_now() });
}
// Dead keys, and sequences after the Compose key. True when the key was part of one.
static bool composed(Window *w, xkb_keysym_t sym, uint32_t mods, bool repeats) {
    if (!keys.compose) return false;
    if (repeats) return keys.composes;
    if (xkb_compose_state_feed(keys.compose, sym) == XKB_COMPOSE_FEED_IGNORED) return false;
    const enum xkb_compose_status status = xkb_compose_state_get_status(keys.compose);
    const bool chord = mods & (UI_MOD_CMD | UI_MOD_OPT | UI_MOD_CTRL);
    if (status == XKB_COMPOSE_COMPOSED && !chord) {
        char out[256];
        const int n = xkb_compose_state_get_utf8(keys.compose, out, sizeof out);
        const size_t len = ui_utf8_clamp((const uint8_t *)out, n > 0 ? strnlen(out, sizeof out) : 0u, sizeof out);
        if (guests_type(w, (const uint8_t *)out, len)) { xkb_compose_state_reset(keys.compose); return keys.composes = true; }
        for (size_t i = 0; i < len; i++) if (((uint8_t)out[i] & 0xC0u) != 0x80u) type(w, ui_utf8_scalar_at((const uint8_t *)out, len, i), mods);
    }
    if (chord || status == XKB_COMPOSE_COMPOSED || status == XKB_COMPOSE_CANCELLED) xkb_compose_state_reset(keys.compose);
    return keys.composes = !chord && status != XKB_COMPOSE_NOTHING;
}

static Key key_of(uint32_t code, typeof(((Key *)0)->how) how) {
    const xkb_keysym_t sym = xkb_state_key_get_one_sym(keys.state, code);
    return (Key){ .sym = sym, .chord = chord_sym(code, sym), .text = xkb_state_key_get_utf32(keys.state, code), .mods = keys_mods(), .code = code, .how = how };
}
Key keys_named(uint32_t sym, uint32_t mods) {
    return (Key){ .sym = sym, .chord = xkb_keysym_to_lower(sym), .text = xkb_keysym_to_utf32(sym), .mods = mods, .how = KEY_PRESSED };
}
static void push_release(Window *w, uint32_t code) {
    const int32_t told = keys.down[code].told;
    keys.down[code].told = 0;
    if (told) window_push(w, (HostEvent){ .kind = UI_EV_KEY_UP, .mods = keys_mods(), .a = told, .t_ns = host_now() });
}
static void push_press(Window *w, Key key, HostEvent e) {
    window_push(w, e);
    if (!key.code || key.code >= 256u) return;
    keys.down[key.code].told = e.a;
    // An input method may have looked at it for longer than it was held.
    if (!keys.down[key.code].held) push_release(w, key.code);
}
// A letter with Control, Alt or the key with the logo is a shortcut, and types nothing. With Alt the program in a terminal
// wants to know what it would have typed, such as the > of Alt+Shift+period.
static void shortcut(Window *w, Key key, uint32_t mods) {
    uint32_t ch = text_of(key.chord);
    if (ch >= 'A' && ch <= 'Z') ch += 32u;
    if (!is_text(ch)) return;
    HostEvent e = { .kind = UI_INBOX_EV_KEY, .mods = mods, .a = (int32_t)ch, .t_ns = host_now() };
    if (w->caret.active & CARET_IN_TERMINAL && !(mods & (UI_MOD_CMD | UI_MOD_CTRL)) && is_text(key.text)) {
        e.kind = UI_INBOX_EV_TEXT;
        e.b = (int32_t)key.text;
        window_push(w, e);
        return;
    }
    push_press(w, key, e);
}
bool keys_is_insert(uint32_t sym) { return named(sym) == UI_KEY_INSERT; }
bool keys_is_shortcut(Key key) {
    const int32_t name = named(key.sym);
    if (name >= UI_KEY_F1 && name <= UI_KEY_F12) return true;
    const uint32_t chord = key.mods & (UI_MOD_CMD | UI_MOD_OPT | UI_MOD_CTRL), ch = text_of(key.chord);
    if (!chord || (name && name != UI_KEY_TAB)) return false;
    return name || (is_text(ch) && !(key.mods == UI_MOD_CMD && ch < 128u && strchr("acvxyz", (int)(ch | 32u))));
}
void keys_enter(Window *w, Key key) {
    if (!composed(w, key.sym, key.mods, key.how == KEY_REPEATS) && !guests_press(w, key)) keys_reach_app(w, key);
}
void keys_reach_app(Window *w, Key key) {
    const bool repeats = key.how == KEY_REPEATS;
    const xkb_keysym_t sym = key.mods & (UI_MOD_CMD | UI_MOD_CTRL) ? key.chord : key.sym;
    // The menu key asks for what ⇧F10 asks for.
    const bool menu = sym == XKB_KEY_Menu;
    const uint32_t mods = key.mods | (menu ? UI_MOD_SHIFT : 0u), all = mods | (repeats ? UI_MOD_REPEAT : 0u);
    const int32_t name = menu ? UI_KEY_F10 : named(sym);
    const bool ours = !(w->caret.active & CARET_HOLDS_KEYS);
    if (ours && name == UI_KEY_F11 && !mods) {
        if (!repeats) (void)blood_ui_toggle_fullscreen(w->handle);
    } else if (name) {
        push_press(w, key, (HostEvent){ .kind = UI_INBOX_EV_KEY, .mods = all, .a = name, .t_ns = host_now() });
    } else if (mods & (UI_MOD_CMD | UI_MOD_CTRL | UI_MOD_OPT)) {
        shortcut(w, key, all);
    } else {
        type(w, key.text, all);
    }
}
// The modifiers as X11 numbers them: the real ones come first in every layout.
static uint32_t held_mods(void) { return xkb_state_serialize_mods(keys.state, XKB_STATE_MODS_EFFECTIVE) & 0xFFu; }
static void press(Window *w, uint32_t code, typeof(((Key *)0)->how) how, bool confirmed) {
    Key key = key_of(code, how);
    if (confirmed) key.mods |= UI_MOD_CONFIRMED;
    if (!ibus_sees(w, code, held_mods(), key)) keys_enter(w, key);
}

void keys_press(Window *w, uint32_t code, bool confirmed) {
    if (!keys.state) return;
    w->glide.state = GLIDE_NONE;
    if (code < 256u) keys.down[code].held = true;
    press(w, code, KEY_PRESSED, confirmed);
    if (!keys.each_second || !xkb_keymap_key_repeats(keys.map, code)) return;
    keys.repeat = (typeof(keys.repeat)){ .state = REPEAT_RUNS, .window = w, .code = code, .due = blood_ui_probe_clock() + (uint64_t)keys.delay_ms * 1000000uLL };
}
void keys_release(Window *w, uint32_t code) {
    if (keys.repeat.code == code) keys.repeat.state = REPEAT_NONE;
    if (!keys.state) return;
    if (code < 256u) {
        keys.down[code].held = false;
        push_release(w, code);
    }
    ibus_sees_release(w, code, held_mods(), xkb_state_key_get_one_sym(keys.state, code));
    guests_release(w, key_of(code, KEY_PRESSED));
}
void keys_drop(void) {
    keys.repeat.state = REPEAT_NONE;
    memset(keys.down, 0, sizeof keys.down);
    if (keys.compose) xkb_compose_state_reset(keys.compose);
    if (keys.state) xkb_state_update_mask(keys.state, 0u, 0u, 0u, 0u, 0u, 0u);
}
uint64_t keys_due(void) { return keys.repeat.state == REPEAT_RUNS ? keys.repeat.due : UINT64_MAX; }
void keys_run(uint64_t now) {
    if (now < keys_due()) return;
    const uint64_t each = 1000000000uLL / (uint64_t)keys.each_second;
    // One at a time, also when the app was busy for long: nobody wants the rest after letting go.
    keys.repeat.due = now - keys.repeat.due > each ? now + each : keys.repeat.due + each;
    press(keys.repeat.window, keys.repeat.code, KEY_REPEATS, false);
}

// Both come within a moment, also when the app is busy. A system with another clock can't hold back a later key for longer.
#define GIVES_BACK_NS 500000000uLL
void marks_change(Marks *m, bool shows, bool commits, uint64_t now) {
    // Some clear what is marked first and commit it next.
    const bool had = m->state == MARKS_SHOWN || (m->state == MARKS_CLEARED && now - m->since < GIVES_BACK_NS);
    if (shows) *m = (Marks){ .state = MARKS_SHOWN };
    else if (had && commits) *m = (Marks){ .state = MARKS_COMMITTED, .since = now };
    else if (m->state == MARKS_SHOWN) *m = (Marks){ .state = MARKS_CLEARED, .since = now };
}
bool marks_confirmed(Marks *m, uint32_t pressed_ms, uint64_t now) {
    const Marks before = *m;
    if (before.state != MARKS_SHOWN) *m = (Marks){ .state = MARKS_NONE };
    // The time of a key is that of the clock of `now`, in its last 32 bits.
    return before.state == MARKS_COMMITTED && now - before.since < GIVES_BACK_NS && (int32_t)(pressed_ms - (uint32_t)(before.since / 1000000uLL)) <= 0;
}

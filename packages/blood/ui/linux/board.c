// The clipboards of the system, and what we gave them. drag.c has the board of a drag.
#include "board.h"
#include "drag.h"
#include "portal.h"
#include "../mac/host_numbers_mac.h"
#include <string.h>

// What is ours, until another app puts something else there.
static Cargo *ours[BOARD_COUNT];
static uint64_t revision = 1u;
void clipboard_changed(void) { revision++; }
// For tests: a board of the app alone, so that they never touch the person's clipboard.
static struct { enum { BOARD_OF_SYSTEM, BOARD_PRIVATE } which; Cargo *cargo, *selected; } tests;

static Cargo **of_tests(Board board) { return board == BOARD_SELECTION ? &tests.selected : &tests.cargo; }
Cargo *board_cargo(Board board) { return ours[board]; }
void board_keep(Board board, Cargo *cargo) {
    if (ours[board] != cargo) cargo_free(ours[board]);
    ours[board] = cargo;
    if (board == BOARD_CLIPBOARD && cargo) clipboard_changed();
}
Source board_source(const Window *w, Board board) {
    if (tests.which == BOARD_PRIVATE) return (Source){ .kind = SOURCE_CARGO, .cargo = *of_tests(board) };
    if (ours[board]) return (Source){ .kind = SOURCE_CARGO, .cargo = ours[board] };
    return w->desktop ? (Source){ .kind = SOURCE_DESKTOP, .desktop = w->desktop, .board = board } : (Source){ 0 };
}
bool board_write(const Window *w, Board board, Cargo *cargo) {
    if (tests.which == BOARD_PRIVATE) {
        Cargo **const kept = of_tests(board);
        cargo_free(*kept);
        *kept = cargo;
        if (board == BOARD_CLIPBOARD) clipboard_changed();
        return true;
    }
    if (!w->desktop || !w->desktop->write(board, cargo)) {
        cargo_free(cargo);
        return false;
    }
    board_keep(board, cargo);
    return true;
}

// ---- Boards of tests

Cargo *board_of_tests(void) { return tests.which == BOARD_PRIVATE ? tests.cargo : NULL; }

// They name types as the Mac does.
static const char *type_of(const char *name) {
    static const char *const names[][2] = {
        { "public.utf8-plain-text", TYPE_TEXT }, { "public.file-url", TYPE_FILES }, { "public.url", TYPE_FILES }, { "public.png", TYPE_PNG },
    };
    for (size_t i = 0; i < sizeof names / sizeof *names; i++) if (strcmp(name, names[i][0]) == 0) return names[i][1];
    return name;
}
uint64_t blood_ui_private_board(const uint8_t *type, uint64_t type_len, const uint8_t *bytes, uint64_t len, uint64_t more) {
    if ((type_len && !type) || (len && !bytes)) return 0;
    Cargo *cargo = more && tests.cargo ? tests.cargo : type_len ? cargo_create() : NULL;
    if (cargo != tests.cargo) cargo_free(tests.cargo);
    cargo_free(tests.selected);
    clipboard_changed();
    tests = (typeof(tests)){ .which = type_len ? BOARD_PRIVATE : BOARD_OF_SYSTEM, .cargo = cargo };
    char *name = words_copy((Words){ (const char *)type, type_len });
    const bool good = !type_len || (name && cargo && cargo_add(cargo, type_of(name), bytes, len));
    free(name);
    return good;
}

// ---- The clipboard, and what was selected last

static uint64_t read_text(uint64_t host, Board board, uint8_t *out, uint64_t cap) {
    static struct { uint8_t *text; size_t len; } read;
    BORROW(w, host);
    if (!w) return 0;
    // The app asks for the length first and then for the text, which is the same one.
    if (!(out && cap)) {
        free(read.text);
        read.text = source_text(board_source(w, board), &read.len);
        return read.len;
    }
    if (read.len > cap) return 0;
    if (read.len) memcpy(out, read.text, read.len);
    return read.len;
}
static uint64_t write_text(uint64_t host, Board board, const uint8_t *text, uint64_t len) {
    BORROW(w, host);
    if (!w || (len && !text) || ui_utf8_clamp(text, len, len) != len) return 0;
    Cargo *cargo = cargo_create();
    if (!cargo) return 0;
    if (cargo_add(cargo, TYPE_TEXT, text, len)) return board_write(w, board, cargo);
    cargo_free(cargo);
    return 0;
}
uint64_t blood_ui_clipboard_shareable(uint64_t host) {
    BORROW(w, host);
    return w && source_shareable(board_source(w, BOARD_CLIPBOARD));
}
uint64_t blood_ui_clipboard_revision(uint64_t host) {
    BORROW(w, host);
    if (!w) return 0;
    return tests.which == BOARD_PRIVATE || (w->desktop && w->desktop->clipboard_changes && w->desktop->clipboard_changes()) ? revision : 0;
}
uint64_t blood_ui_clipboard_read(uint64_t host, uint8_t *out, uint64_t cap) { return read_text(host, BOARD_CLIPBOARD, out, cap); }
uint64_t blood_ui_clipboard_write(uint64_t host, const uint8_t *text, uint64_t len) { return write_text(host, BOARD_CLIPBOARD, text, len); }
// A person can switch the pasting off. Others still get what is selected here, as from every app.
uint64_t blood_ui_selected_read(uint64_t host, uint8_t *out, uint64_t cap) {
    return settings()->middle_in_text == MIDDLE_PASTES ? read_text(host, BOARD_SELECTION, out, cap) : 0;
}
uint64_t blood_ui_selected_write(uint64_t host, const uint8_t *text, uint64_t len) { return write_text(host, BOARD_SELECTION, text, len); }

uint64_t blood_ui_parcels(uint64_t host, uint64_t from, uint8_t *out, uint64_t cap) {
    static Bytes pasted;
    BORROW(w, host);
    if (!w) return 0;
    if (from == UI_PARCELS_CLIPBOARD && !cap) {
        bytes_free(&pasted);
        (void)parcels_of(board_source(w, BOARD_CLIPBOARD), PARCELS_PASTED, &pasted);
    }
    const Bytes *wire = from == UI_PARCELS_CLIPBOARD ? &pasted : drag_parcels((uint32_t)from);
    if (!wire) return 0;
    if (out && cap >= wire->len && wire->len) memcpy(out, wire->at, wire->len);
    return wire->len;
}

// ---- Menus and dialogs

// The window draws its menus itself.
uint64_t blood_ui_popup_menu(uint64_t host, uint64_t token, uint64_t style, float x, float y, float w, float h, const uint8_t *menu, uint64_t len) {
    (void)host; (void)token; (void)style; (void)x; (void)y; (void)w; (void)h; (void)menu; (void)len;
    return 0;
}
uint64_t blood_ui_pick_menu_item(uint64_t host, uint64_t id) { (void)host; (void)id; return 0; }
uint64_t blood_ui_ask(uint64_t host, uint64_t kind, uint64_t token, const uint8_t *wire, uint64_t len) {
    enum { ASK_NOTICE = 8, ASK_BEEP = 16 }; // ../window/desktop.blood and ../menu_host.blood.
    BORROW(w, host);
    if (!w || !w->desktop || (len && !wire)) return 0;
    if (kind == ASK_BEEP) return w->desktop->beep && w->desktop->beep();
    if (kind == UI_ASK_FILES) return portal_files(w, (uint32_t)token, wire, len);
    if (kind >= ASK_BANNER && kind <= ASK_SENT) return portal_alert(w, kind, token, wire, len);
    return kind == ASK_NOTICE && portal_notice(w, wire, len);
}
uint64_t blood_ui_answers(uint64_t host, uint64_t token, uint8_t *out, uint64_t cap) { return portal_chosen(host, (uint32_t)token, out, cap); }

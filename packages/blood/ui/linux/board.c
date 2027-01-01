// The clipboard, what other apps drag here or get from us, and menus and dialogs of the system.
#include "portal.h"
#include <string.h>

// For tests: a board of the app alone, so that they never touch the person's clipboard.
static struct {
    enum { BOARD_OF_SYSTEM, BOARD_PRIVATE } which;
    uint8_t *text; // BOARD_PRIVATE
    size_t len;
} board;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static const char plain_text[] = "public.utf8-plain-text";

static bool keep(const uint8_t *text, size_t len) {
    uint8_t *copy = malloc(len + 1u);
    if (!copy) return false;
    if (len) memcpy(copy, text, len);
    free(board.text);
    board.text = copy;
    board.len = len;
    return true;
}
uint64_t blood_ui_private_board(const uint8_t *type, uint64_t type_len, const uint8_t *bytes, uint64_t len, uint64_t more) {
    if ((type_len && !type) || (len && !bytes)) return 0;
    pthread_mutex_lock(&mu);
    board.which = type_len ? BOARD_PRIVATE : BOARD_OF_SYSTEM;
    const bool text = type_len == sizeof plain_text - 1u && memcmp(type, plain_text, type_len) == 0;
    const bool kept = text ? keep(bytes, len) : (more && type_len) || keep(NULL, 0u);
    pthread_mutex_unlock(&mu);
    return kept;
}

uint64_t blood_ui_clipboard_read(uint64_t host, uint8_t *out, uint64_t cap) {
    BORROW(w, host);
    if (!w) return 0;
    pthread_mutex_lock(&mu);
    // The app asks for the length first and then for the text, which is the same one.
    if (board.which == BOARD_OF_SYSTEM && w->desktop && !(out && cap)) {
        free(board.text);
        board.len = 0u;
        board.text = w->desktop->read(NULL, &board.len);
        board.len = board.text ? ui_utf8_clamp(board.text, board.len, board.len) : 0u;
    }
    uint64_t n = board.len;
    if (out && cap) {
        if (n > cap) n = 0u;
        if (n) memcpy(out, board.text, n);
    }
    pthread_mutex_unlock(&mu);
    return n;
}
uint64_t blood_ui_clipboard_write(uint64_t host, const uint8_t *text, uint64_t len) {
    BORROW(w, host);
    if (!w || (len && !text) || ui_utf8_clamp(text, len, len) != len) return 0;
    pthread_mutex_lock(&mu);
    const bool kept = board.which == BOARD_PRIVATE ? keep(text, len) : w->desktop && w->desktop->write(text, len);
    pthread_mutex_unlock(&mu);
    return kept;
}

uint64_t blood_ui_popup_menu(uint64_t host, uint64_t token, uint64_t style, float x, float y, float w, float h, const uint8_t *menu, uint64_t len) {
    (void)host; (void)token; (void)style; (void)x; (void)y; (void)w; (void)h; (void)menu; (void)len;
    return 0;
}
uint64_t blood_ui_pick_menu_item(uint64_t host, uint64_t id) { (void)host; (void)id; return 0; }
uint64_t blood_ui_ask(uint64_t host, uint64_t kind, uint64_t token, const uint8_t *wire, uint64_t len) {
    enum { ASK_FILES = 3, ASK_NOTICE = 8 }; // ../menu_host.blood and ../window/desktop.blood.
    BORROW(w, host);
    if (!w || !w->desktop || (len && !wire)) return 0;
    if (kind == ASK_FILES) return portal_files(w, (uint32_t)token, wire, len);
    return kind == ASK_NOTICE && portal_notice(w, wire, len);
}
uint64_t blood_ui_answers(uint64_t host, uint64_t token, uint8_t *out, uint64_t cap) { return portal_chosen(host, (uint32_t)token, out, cap); }

uint64_t blood_ui_parcels(uint64_t host, uint64_t from, uint8_t *out, uint64_t cap) { (void)host; (void)from; (void)out; (void)cap; return 0; }
uint64_t blood_ui_look_at(const uint8_t *paths, uint64_t len, uint8_t *out, uint64_t cap) { (void)paths; (void)len; (void)out; (void)cap; return 0; }
uint64_t blood_ui_answer_drop(uint64_t host, uint64_t takes) { (void)host; (void)takes; return 0; }
uint64_t blood_ui_send_parcel(uint64_t host, float x, float y, float w, float h, float radius, const uint8_t *parcel, uint64_t len) {
    (void)host; (void)x; (void)y; (void)w; (void)h; (void)radius; (void)parcel; (void)len;
    return 0;
}
uint64_t blood_ui_lend_files(uint64_t host, uint64_t movable, const uint8_t *files, uint64_t len) { (void)host; (void)movable; (void)files; (void)len; return 0; }
uint64_t blood_ui_lent(uint64_t host) { (void)host; return 0; }
uint64_t blood_ui_save_parcel(uint64_t id, const uint8_t *path, uint64_t len) { (void)id; (void)path; (void)len; return 0; }
uint64_t blood_ui_release_parcel(uint64_t id) { (void)id; return 0; }
uint64_t blood_ui_drag_private(uint64_t host, uint64_t phase, float x, float y) { (void)host; (void)phase; (void)x; (void)y; return 0; }
uint64_t blood_ui_promise_private(const uint8_t *parcel, uint64_t len) { (void)parcel; (void)len; return 0; }
uint64_t blood_ui_arrive_private(uint64_t wait_ms) { (void)wait_ms; return 0; }

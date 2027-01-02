// The guests of the windows: see guests.h. Where they lie, their pictures in the frames of the window, and the pointer
// and the keys that go to them instead of the app.
#include "board.h"
#include "drag.h"
#include "grips.h"
#include "printing.h"
#include "../ui_clips.h"
#include <math.h>
#include <string.h>

enum { NUMBERS = 37, PARTS_FROM = 13 }; // For each surface, as in ../window/surface_views.blood.
#define UNSEEN_LONG_NS 1000000000uLL
#define CLICK_REACH 4.0f
#define HIGHEST_BAND 229u // Under the buttons of the window.

typedef struct Guest Guest;
struct Guest {
    Guest *next;
    uint64_t host;
    uint32_t slot, image;
    const GuestCalls *calls;
    void *self;
    enum { GUEST_COMES, GUEST_THERE } stage;
    bool is_fresh, is_drawn; // It has another picture than the one that the renderer has, if that one has any.
    // `COVERED`: the app drew something over it, somewhere.
    enum { LIES_NOWHERE, LIES_COVERED, LIES_OPEN } lies;
    float at[NUMBERS];
    bool shows;
    struct { uint32_t width, height; float scale, each_second; } told;
    struct { uint32_t width, height; int32_t x, y; } drawn; // In pixels.
    uint32_t cursor;
    GuestCaret caret;
    GuestGrips grips;
};
static Guest *guests;

typedef struct { void *at; size_t room; } Room;
enum { KEPT_QUADS, KEPT_TRIS, KEPT_IMAGES, KEPT_STROKES, KEPT_ICONS, KEPT_RUNS, KEPT_CLIPS, KEPT_TEXT, KEPT_COUNT };
struct WindowGuests {
    uint32_t *slots;
    float *places;
    uint64_t place_count;
    Guest *over, *holds; // `holds` has the pointer until every button is up.
    Guest *touched; // Has the fingers until the last one is gone.
    uint32_t buttons;
    struct { uint32_t button, count; float x, y; uint64_t ns; } click;
    Guest *keyed; // Has the keyboard, if any.
    // The last frame of the app, for another one in which only a guest changed.
    enum { FRAME_NONE, FRAME_KEPT } frame;
    Room rooms[KEPT_COUNT];
    UiScene scene;
    uint64_t flags;
};

static Guest *guest_in(uint32_t slot) {
    Guest *g = guests;
    while (g && g->slot != slot) g = g->next;
    return g;
}
static WindowGuests *guests_of(Window *w) {
    if (!w->guests) w->guests = calloc(1, sizeof *w->guests);
    return w->guests;
}
static float pixels(const Window *w) { return w->scale * window_zoom(w); }
static bool reserve(Room *r, size_t size) {
    if (r->room >= size) return true;
    const size_t room = (size * 3u / 2u + 63u) & ~(size_t)63u;
    void *grown = aligned_alloc(64u, room);
    if (!grown) return false;
    free(r->at);
    *r = (Room){ grown, room };
    return true;
}
static void *keep(Room *r, const void *from, size_t size) {
    if (!size) return NULL;
    return reserve(r, size) ? memcpy(r->at, from, size) : NULL;
}

// ---- The keyboard

static void tell_caret(Window *w, CaretNews news) { if (w->desktop) w->desktop->caret(w, news); }
static void keys_to(Window *w, Guest *g) {
    WindowGuests *all = guests_of(w);
    if (!all) return;
    Guest *before = all->keyed;
    if (before == g) return;
    if (before) before->calls->has_keyboard(before->self, false);
    all->keyed = g;
    if (g) g->calls->has_keyboard(g->self, w->focus == WINDOW_FOCUSED);
    tell_caret(w, CARET_ANEW);
    behind_ends(w);
}
static Guest *keyed(const Window *w) { return w->guests ? w->guests->keyed : NULL; }
// Whom the keys are for. While nothing of a page is there the app has them, as its program may still be starting.
static Guest *typed_into(const Window *w) {
    Guest *g = keyed(w);
    return g && g->stage == GUEST_THERE ? g : NULL;
}
void guests_focus(Window *w) {
    Guest *g = keyed(w);
    if (w->focus != WINDOW_FOCUSED) behind_forget(w);
    if (g) g->calls->has_keyboard(g->self, w->focus == WINDOW_FOCUSED);
}
UiImeCursor window_caret(const Window *w) {
    const Guest *g = keyed(w);
    if (!g) return w->caret;
    const float zoom = window_zoom(w);
    return (UiImeCursor){
        .active = g->caret.writing != GUEST_WRITES_NOTHING, .pad = g->caret.writing == GUEST_WRITES_SECRETS ? UINT32_MAX : 0u,
        .x = g->at[0] + g->caret.x / zoom, .y = g->at[1] + g->caret.y / zoom, .w = g->caret.width / zoom, .h = g->caret.height / zoom,
    };
}

static uint32_t held_of(uint32_t mods, uint32_t buttons) {
    return (mods & UI_MOD_SHIFT ? HELD_SHIFT : 0u) | (mods & UI_MOD_CMD ? HELD_CONTROL : 0u) | (mods & UI_MOD_OPT ? HELD_ALT : 0u) | (mods & UI_MOD_CTRL ? HELD_LOGO : 0u) | buttons;
}
// What the guests have as the clipboard. They share one.
static struct {
    enum { GIVEN_NOTHING, GIVEN_CLIPBOARD, GIVEN_SELECTED } what;
    uint64_t revision; // GIVEN_CLIPBOARD
} given;
static void have_given(Window *w) { given = (typeof(given)){ GIVEN_CLIPBOARD, blood_ui_clipboard_revision(w->handle) }; }
static void give(Window *w, Guest *g, Board board, void (*to)(void *guest, const GuestCopy *copy)) {
    const Source from = board_source(w, board);
    GuestCopy copy = { 0 };
    uint8_t *text = source_text(from, &copy.text_size), *html = source_offered(from, "text/html", &copy.html_size), *png = source_offered(from, TYPE_PNG, &copy.png_size);
    if (ui_utf8_clamp(html, copy.html_size, copy.html_size) != copy.html_size) copy.html_size = 0u;
    copy.text = text;
    copy.html = html;
    copy.png = png;
    if (board == BOARD_CLIPBOARD || copy.text_size || copy.html_size || copy.png_size) to(g->self, &copy);
    free(text);
    free(html);
    free(png);
}
static void give_clipboard(Window *w, Guest *g) {
    if (given.what == GIVEN_CLIPBOARD && given.revision && given.revision == blood_ui_clipboard_revision(w->handle)) return;
    have_given(w);
    give(w, g, BOARD_CLIPBOARD, g->calls->finds);
}
// A link has another use for the middle button.
static void give_selected(Window *w, Guest *g) {
    if (settings()->middle_in_text != MIDDLE_PASTES || g->cursor == GUEST_HAND) return;
    given.what = GIVEN_SELECTED;
    give(w, g, BOARD_SELECTION, g->calls->pastes);
}
bool guests_press(Window *w, Key key) {
    Guest *g = typed_into(w);
    if (!g) return false;
    if (behind_waits(w, BEHIND_PRESS, key, NULL, 0u)) return true;
    const bool pastes = (key.mods & UI_MOD_CMD && (key.chord | 32u) == 'v') || (key.mods & UI_MOD_SHIFT && keys_is_insert(key.sym));
    if (pastes) give_clipboard(w, g);
    const GuestKey k = {
        .down = 1u, .repeats = key.how == KEY_REPEATS, .code = key.code, .sym = key.sym, .plain = key.chord, .text = key.text, .held = held_of(key.mods, 0u),
    };
    g->calls->presses(g->self, &k);
    if (w->desktop && keys_is_shortcut(key)) behind_sent(w);
    return true;
}
void guests_release(Window *w, Key key) {
    Guest *g = typed_into(w);
    if (!g || behind_waits(w, BEHIND_RELEASE, key, NULL, 0u)) return;
    const GuestKey k = { .code = key.code, .sym = key.sym, .plain = key.chord, .held = held_of(key.mods, 0u) };
    g->calls->presses(g->self, &k);
}
bool guests_type(Window *w, const uint8_t *text, size_t len) {
    Guest *g = typed_into(w);
    if (g && behind_waits(w, BEHIND_TEXT, (Key){ 0 }, text, len)) return true;
    if (g) g->calls->types(g->self, (const char *)text, len);
    return g;
}
bool guests_mark(Window *w, const uint8_t *text, size_t len, int32_t from, int32_t to) {
    Guest *g = typed_into(w);
    if (g) g->calls->marks(g->self, (const char *)text, len, from, to);
    return g;
}

// ---- The pointer

static bool is_in(const float *rect, float x, float y) { return x >= rect[0] && y >= rect[1] && x < rect[0] + rect[2] && y < rect[1] + rect[3]; }
static Guest *guest_at(const Window *w, float x, float y) {
    Guest *g = guests;
    while (g && !(g->host == w->handle && g->stage == GUEST_THERE && g->lies != LIES_NOWHERE && is_in(g->at + 4, x, y))) g = g->next;
    for (uint32_t i = PARTS_FROM; g && i < NUMBERS; i += 4u) if (is_in(g->at + i, x, y)) return NULL;
    return g;
}
static GuestPointer pointer_of(const Window *w, const Guest *g, GuestAct act) {
    const float zoom = window_zoom(w);
    return (GuestPointer){ .act = act, .held = held_of(keys_mods(), w->guests->buttons), .x = (w->at_x - g->at[0]) * zoom, .y = (w->at_y - g->at[1]) * zoom };
}
static void leave(Window *w) {
    Guest *g = w->guests ? w->guests->over : NULL;
    if (!g) return;
    w->guests->over = NULL;
    const GuestPointer out = pointer_of(w, g, GUEST_LEAVES);
    g->calls->points(g->self, &out);
}
static void tell_app(Window *w, uint32_t kind, uint32_t mods, float x, float y) {
    window_push(w, (HostEvent){ .kind = kind, .mods = mods, .a = (int32_t)lroundf(x * 16.0f), .b = (int32_t)lroundf(y * 16.0f), .t_ns = host_now() });
}
uint32_t guests_cursor(const Window *w) {
    static const uint32_t shapes[] = {
        [GUEST_ARROW] = UI_CURSOR_DEFAULT, [GUEST_HAND] = UI_CURSOR_POINTER, [GUEST_TEXT] = UI_CURSOR_TEXT, [GUEST_ACROSS] = UI_CURSOR_RESIZE_EW,
        [GUEST_UPRIGHT] = UI_CURSOR_RESIZE_NS, [GUEST_NWSE] = CURSOR_NWSE, [GUEST_NESW] = CURSOR_NESW, [GUEST_NOTHING] = CURSOR_DROPS_NOT,
        [GUEST_COPIES] = CURSOR_DROPS_COPY, [GUEST_MOVING] = CURSOR_DROPS_MOVE, [GUEST_LINKS] = CURSOR_DROPS_LINK,
    };
    const Guest *g = !w->guests ? NULL : w->guests->holds ? w->guests->holds : w->guests->over;
    return g ? shapes[g->cursor] : GUESTS_HAVE_NO_CURSOR;
}
bool guests_hold(const Window *w) { return w->guests && w->guests->holds; }
// The pointer moved to where the app has it. True when a guest has it there.
bool guests_move(Window *w, bool may) {
    if (!w->guests) return false;
    Guest *g = w->guests->holds ? w->guests->holds : may ? guest_at(w, w->at_x, w->at_y) : NULL;
    if (g != w->guests->over) {
        leave(w);
        w->guests->over = g;
    }
    if (!g) return false;
    // The app has nothing but the guest there, so what it drew under the pointer before doesn't stay lit.
    if (is_in(g->at + 4, w->at_x, w->at_y)) tell_app(w, UI_INBOX_EV_MOVE, keys_mods() | UI_MOVE_FREE, w->at_x, w->at_y);
    const GuestPointer to = pointer_of(w, g, GUEST_MOVES);
    g->calls->points(g->self, &to);
    return true;
}
void guests_leave(Window *w) {
    if (!w->guests) return;
    leave(w);
    w->guests->holds = NULL;
    w->guests->buttons = 0u;
}
static uint32_t count_click(Window *w, uint32_t button) {
    typeof(w->guests->click) *c = &w->guests->click;
    const uint64_t now = blood_ui_probe_clock();
    const bool again = c->button == button && now - c->ns < settings()->double_click_ms * 1000000uLL && hypotf(w->at_x - c->x, w->at_y - c->y) < CLICK_REACH;
    *c = (typeof(*c)){ .button = button, .count = again ? c->count % 3u + 1u : 1u, .x = w->at_x, .y = w->at_y, .ns = now };
    return c->count;
}
// The app has to know, as after a click beside a field: that field lets go, and the pane of the guest is the chosen one.
// With any button, or the app wouldn't take the keyboard back for the menu of the page.
static void tell_pressed(Window *w, float x, float y) {
    tell_app(w, UI_INBOX_EV_DOWN, UI_BUTTON_LEFT << UI_BUTTON_SHIFT, x, y);
    tell_app(w, UI_INBOX_EV_UP, UI_BUTTON_LEFT << UI_BUTTON_SHIFT, x, y);
    tell_app(w, UI_INBOX_EV_MOVE, UI_MOVE_FREE, -1.0f, -1.0f);
}
bool guests_button(Window *w, uint32_t button, bool down) {
    static const struct { uint32_t is, held; } buttons[] = {
        [UI_BUTTON_LEFT] = { GUEST_LEFT, HELD_LEFT }, [UI_BUTTON_RIGHT] = { GUEST_RIGHT, HELD_RIGHT }, [UI_BUTTON_MIDDLE] = { GUEST_MIDDLE, HELD_MIDDLE },
    };
    WindowGuests *all = w->guests;
    if (!all) return false;
    Guest *g = all->holds ? all->holds : down ? guest_at(w, w->at_x, w->at_y) : NULL;
    if (!g) return false;
    if (down) {
        all->holds = g;
        keys_to(w, g);
        if (button == UI_BUTTON_MIDDLE) give_selected(w, g);
        // A page can have a button of its own that pastes.
        else if (button == UI_BUTTON_RIGHT || given.what == GIVEN_SELECTED) give_clipboard(w, g);
    }
    GuestPointer to = pointer_of(w, g, down ? GUEST_DOWN : GUEST_UP);
    to.button = buttons[button].is;
    to.clicks = down ? count_click(w, button) : all->click.count;
    all->buttons = down ? all->buttons | buttons[button].held : all->buttons & ~buttons[button].held;
    if (!all->buttons) all->holds = NULL;
    g->calls->points(g->self, &to);
    if (down) tell_pressed(w, w->at_x, w->at_y);
    return true;
}
void guests_turn(Window *w, bool forward) {
    Guest *g = w->guests ? guest_at(w, w->at_x, w->at_y) : NULL;
    if (!g) return;
    GuestPointer to = pointer_of(w, g, GUEST_DOWN);
    to.button = forward ? GUEST_FORWARD : GUEST_BACK;
    g->calls->points(g->self, &to);
}
bool guests_scroll(Window *w, bool precise, float dx, float dy) {
    Guest *g = w->guests ? w->guests->over : NULL;
    if (!g) return false;
    const float zoom = window_zoom(w);
    GuestPointer by = pointer_of(w, g, GUEST_SCROLLS);
    by.across = dx * zoom;
    by.down = dy * zoom;
    by.precise = precise;
    if (dx != 0.0f || dy != 0.0f) g->calls->points(g->self, &by);
    return true;
}

// ---- Fingers

bool guests_have_fingers(const Window *w) { return w->guests && w->guests->touched; }
// One whose menu is open, where the app has the pointer then, but not the grips.
static Guest *gripped_at(const Window *w, float x, float y) {
    Guest *g = guests;
    while (g && !(g->host == w->handle && g->stage == GUEST_THERE && g->lies != LIES_NOWHERE && g->grips.has_menu && is_in(g->at + 4, x, y) &&
                  grips_feel(&g->grips, window_zoom(w), x - g->at[0], y - g->at[1]))) g = g->next;
    return g;
}
bool guests_take_fingers(Window *w, float x, float y) {
    if (!w->guests) return false;
    const bool is_app = frame_at(w, x, y).part == PART_APP;
    w->guests->touched = is_app ? guest_at(w, x, y) : NULL;
    if (is_app && !w->guests->touched && (w->guests->touched = gripped_at(w, x, y))) tell_pressed(w, x, y);
    return w->guests->touched;
}
void guests_lose_fingers(Window *w) { if (w->guests) w->guests->touched = NULL; }
void guests_touch(Window *w, GuestFingerAct act, uint32_t id, float x, float y) {
    Guest *g = w->guests ? w->guests->touched : NULL;
    if (!g) return;
    const float zoom = window_zoom(w);
    const GuestFinger what = { .act = act, .id = id, .held = held_of(keys_mods(), 0u), .x = (x - g->at[0]) * zoom, .y = (y - g->at[1]) * zoom };
    g->calls->touches(g->self, &what);
}
void guests_greet(Window *w, float x, float y) {
    keys_to(w, w->guests->touched);
    give_clipboard(w, w->guests->touched);
    tell_pressed(w, x, y);
}

// ---- Drags over them

// One pointer, so one drag. `way` is the last answer, and the place is where it was last, from the corner of the guest.
static struct { Guest *guest; uint32_t way, ways; float x, y; } dragged;
static void tell_drag(GuestDragAct act, bool is_own, const Load *load) {
    Guest *g = dragged.guest;
    const GuestDrag over = { .act = act, .ways = dragged.ways, .is_own = is_own, .x = dragged.x, .y = dragged.y };
    if (!load) {
        g->calls->drags(g->self, &over, NULL);
        return;
    }
    const GuestLoad what = {
        .text = load->text, .html = load->html, .link = (const uint8_t *)load->link, .files = load->files.at, .text_size = load->text_len,
        .html_size = load->html_len, .link_size = load->link ? strlen(load->link) : 0u, .files_size = load->files.len,
    };
    g->calls->drags(g->self, &over, &what);
}
void guests_drag_ends(bool lands) {
    if (dragged.guest) tell_drag(lands ? GUEST_DRAG_LANDS : GUEST_DRAG_LEAVES, false, NULL);
    dragged.guest = NULL;
}
bool guests_drag(Window *w, float x, float y, uint32_t ways, bool is_own) {
    Guest *g = w->guests ? guest_at(w, x, y) : NULL;
    const bool comes = g != dragged.guest;
    if (comes) guests_drag_ends(false);
    if (!g) return false;
    const float zoom = window_zoom(w);
    dragged = (typeof(dragged)){ .guest = g, .way = comes ? 0u : dragged.way, .ways = ways, .x = (x - g->at[0]) * zoom, .y = (y - g->at[1]) * zoom };
    Load load = comes && !is_own ? source_load(board_source(w, BOARD_DRAG)) : (Load){ 0 };
    tell_drag(comes ? GUEST_DRAG_COMES : GUEST_DRAG_MOVES, is_own, comes && !is_own ? &load : NULL);
    source_drop(&load);
    return true;
}
DragWay guests_drag_way(void) {
    // Wayland has no links, and a guest may take what it lent itself as one.
    const uint32_t ways = !dragged.guest || !dragged.way ? 0u : dragged.way & dragged.ways ? dragged.way & dragged.ways : dragged.ways;
    return ways & WAY_COPY ? WAY_COPY : ways & WAY_MOVE ? WAY_MOVE : ways & WAY_LINK ? WAY_LINK : WAY_NONE;
}
void guest_takes(uint32_t slot, uint32_t way) {
    const Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (!w || !w->desktop || dragged.guest != g) return;
    dragged.way = way;
    w->desktop->answer(w, guests_drag_way(), guests_drag_way() ? dragged.ways : 0u);
}
void guests_lent(uint32_t slot, DragWay way) {
    const Guest *g = slot ? guest_in(slot) : NULL;
    if (g) g->calls->lent(g->self, way, dragged.x, dragged.y);
}
bool guest_lends(uint32_t slot, const GuestLoan *loan) {
    const Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    return w && w->desktop && w->guests && w->guests->holds == g && w->guests->buttons & HELD_LEFT && drag_guest(w, slot, loan);
}

// ---- Where they lie

static void tell_shows(const Window *w, Guest *g) {
    const bool unseen = (w->pace.state == PACE_UNSEEN || w->pace.state == PACE_UNSEEN_STALE) && blood_ui_probe_clock() - w->pace.since > UNSEEN_LONG_NS;
    const bool shows = g->lies != LIES_NOWHERE && w->shown == WINDOW_SHOWN && !unseen;
    if (g->shows == shows) return;
    g->shows = shows;
    g->calls->shows(g->self, shows);
}
static void tell_size(const Window *w, Guest *g) {
    if (g->lies == LIES_NOWHERE) return;
    const float k = pixels(w), hz = w->desktop ? w->desktop->refresh_hz(w) : 0.0f;
    const typeof(g->told) now = {
        .width = (uint32_t)fmaxf(1.0f, roundf((g->at[0] + g->at[2]) * k) - roundf(g->at[0] * k)),
        .height = (uint32_t)fmaxf(1.0f, roundf((g->at[1] + g->at[3]) * k) - roundf(g->at[1] * k)), .scale = w->scale, .each_second = hz,
    };
    if (!memcmp(&now, &g->told, sizeof now)) return;
    g->told = now;
    g->calls->lies(g->self, now.width, now.height, now.scale, now.each_second);
}
static void place_guest(const Window *w, Guest *g) {
    const WindowGuests *all = w->guests;
    const float *at = NULL;
    for (uint64_t i = 0; all && i < all->place_count; i++) if (all->slots[i] == g->slot) at = all->places + i * NUMBERS;
    g->lies = !at ? LIES_NOWHERE : at[12] > 0.5f ? LIES_OPEN : LIES_COVERED;
    if (at) memcpy(g->at, at, sizeof g->at);
    tell_size(w, g);
    tell_shows(w, g);
}
// Something came or went under a pointer that rests.
static void look_under_pointer(Window *w) {
    if (!w->desktop || w->held || w->at_x < 0.0f || (!w->guests->over && !guest_at(w, w->at_x, w->at_y))) return;
    input_move(w, w->at_x, w->at_y);
}
uint64_t blood_ui_place_surfaces(uint64_t host, const uint32_t *slots, uint64_t slot_count, const float *geometry, uint64_t len) {
    BORROW(w, host);
    if (!w || slot_count > UINT32_MAX || len < slot_count * NUMBERS || (slot_count && !(slots && geometry))) return 0;
    WindowGuests *all = guests_of(w);
    uint32_t *kept_slots = all && slot_count ? realloc(all->slots, slot_count * sizeof *slots) : NULL;
    if (kept_slots) all->slots = kept_slots;
    float *places = kept_slots ? realloc(all->places, slot_count * NUMBERS * sizeof *places) : NULL;
    if (places) all->places = places;
    if (!all || (slot_count && !places)) return 0;
    if (slot_count) {
        memcpy(all->slots, slots, slot_count * sizeof *slots);
        memcpy(all->places, geometry, slot_count * NUMBERS * sizeof *geometry);
    }
    all->place_count = slot_count;
    for (Guest *g = guests; g; g = g->next) if (g->host == host) place_guest(w, g);
    if (keyed(w) && keyed(w)->lies == LIES_NOWHERE) keys_to(w, NULL);
    look_under_pointer(w);
    return 1;
}

// ---- Their pictures in a frame

static void upload(const Window *w, Guest *g) {
    GuestPicture p;
    UiRenderer *r = ui_canvas_renderer(w->canvas);
    g->is_fresh = false;
    if (!g->calls->draws(g->self, !g->is_drawn, &p)) return;
    const bool is_other = !g->is_drawn || p.width != g->drawn.width || p.height != g->drawn.height;
    const GuestPart whole = { 0, 0, (int32_t)p.width, (int32_t)p.height }, part = is_other ? whole : p.changed;
    g->is_drawn = ui_renderer_upload_part(r, (UiTextureKey){ UI_EXTERNAL, g->image }, p.pixels, p.width, p.height, p.row, PixelOrder_Bgra8,
        (UiTexturePart){ (uint32_t)part.x, (uint32_t)part.y, (uint32_t)part.width, (uint32_t)part.height });
    g->drawn = (typeof(g->drawn)){ p.width, p.height, p.x, p.y };
}
// Pixel for pixel, whatever size the app believes it has.
static blood_f32x4 rect_of(const Window *w, const Guest *g, float x, float y) {
    const float k = pixels(w);
    return (blood_f32x4){ (roundf(x * k) + (float)g->drawn.x) / k, (roundf(y * k) + (float)g->drawn.y) / k, (float)g->drawn.width / k, (float)g->drawn.height / k };
}
static uint32_t add_clip(const Guest *g, UiScene *scene, ClipRect *clips) {
    clips[scene->clip_count] = (ClipRect){ .rect = { g->at[4], g->at[5], g->at[6], g->at[7] }, .radii = { g->at[8], g->at[9], g->at[10], g->at[11] } };
    return scene->clip_count++;
}
// One that the app has no image of yet lies over what it drew.
static void add_guest(const Window *w, const Guest *g, UiScene *scene, ImageInst *images, ClipRect *clips) {
    const uint32_t clip = add_clip(g, scene, clips);
    const _Float16 one = (_Float16)1.0f;
    images[scene->image_count++] = (ImageInst){
        .rect = rect_of(w, g, g->at[0], g->at[1]), .uv = { 0.0f, 0.0f, 1.0f, 1.0f }, .tint = { one, one, one, one }, .image = UI_IMAGE_EXTERNAL | g->image,
        .flags = UI_FLAG_OVERLAY | UI_FLAG_CLIP_INDEX | clip << 16u | HIGHEST_BAND << UI_FLAG_DRAW_BAND_SHIFT,
    };
}
void guests_draw(Window *w, UiScene *scene) {
    static Room image_room, clip_room;
    uint32_t count = 0u;
    for (Guest *g = guests; g; g = g->next) count += g->host == w->handle && g->stage == GUEST_THERE;
    if (!count || !reserve(&image_room, (scene->image_count + count) * sizeof(ImageInst)) || !reserve(&clip_room, (scene->clip_count + count * 2u) * sizeof(ClipRect))) return;
    ImageInst *images = image_room.at;
    ClipRect *clips = clip_room.at;
    if (scene->image_count) memcpy(images, scene->images, scene->image_count * sizeof *images);
    if (scene->clip_count) memcpy(clips, scene->clips, scene->clip_count * sizeof *clips);
    scene->images = images;
    scene->clips = clips;
    for (Guest *g = guests; g; g = g->next) {
        if (g->host != w->handle || g->stage != GUEST_THERE) continue;
        tell_size(w, g);
        if (g->is_fresh || !g->is_drawn) upload(w, g);
        const ImageInst *placed = NULL;
        for (uint32_t i = 0; i < scene->image_count; i++) {
            if (images[i].image != (UI_IMAGE_EXTERNAL | g->image)) continue;
            images[i].rect = rect_of(w, g, images[i].rect[0], images[i].rect[1]);
            placed = &images[i];
        }
        if (!placed && g->is_drawn && g->lies == LIES_OPEN) {
            add_guest(w, g, scene, images, clips);
            placed = &images[scene->image_count - 1u];
        }
        if (placed && g->grips.count) grips_draw(&g->grips, scene, g->at[0], g->at[1], window_zoom(w), placed->flags, add_clip(g, scene, clips));
    }
}

void guests_keep(Window *w, const UiScene *s, uint64_t flags) {
    WindowGuests *all = w->guests;
    if (!all) return;
    bool any = false;
    for (const Guest *g = guests; g && !any; g = g->next) any = g->host == w->handle;
    all->frame = FRAME_NONE;
    if (!any) return;
    all->flags = flags;
    all->scene = *s;
    UiScene *k = &all->scene;
    Room *r = all->rooms;
    k->quads = keep(&r[KEPT_QUADS], s->quads, s->quad_count * sizeof *s->quads);
    k->tris = keep(&r[KEPT_TRIS], s->tris, s->tri_count * sizeof *s->tris);
    k->images = keep(&r[KEPT_IMAGES], s->images, s->image_count * sizeof *s->images);
    k->strokes = keep(&r[KEPT_STROKES], s->strokes, s->stroke_count * sizeof *s->strokes);
    k->icons = keep(&r[KEPT_ICONS], s->icons, s->icon_count * sizeof *s->icons);
    k->runs = keep(&r[KEPT_RUNS], s->runs, s->run_count * sizeof *s->runs);
    k->clips = keep(&r[KEPT_CLIPS], s->clips, s->clip_count * sizeof *s->clips);
    k->text = keep(&r[KEPT_TEXT], s->text, (size_t)s->text_len);
    const bool whole = (k->quads || !k->quad_count) && (k->tris || !k->tri_count) && (k->images || !k->image_count) && (k->strokes || !k->stroke_count) &&
        (k->icons || !k->icon_count) && (k->runs || !k->run_count) && (k->clips || !k->clip_count) && (k->text || !k->text_len);
    if (whole) all->frame = FRAME_KEPT;
}
static bool draw_again(void *window, void *context) {
    Window *w = window;
    const bool app_was_first = *(const bool *)context;
    if (!w->desktop || !w->guests) return false;
    bool fresh = false;
    for (Guest *g = guests; g; g = g->next) {
        if (g->host != w->handle) continue;
        tell_shows(w, g);
        fresh = fresh || (g->is_fresh && g->stage == GUEST_THERE);
    }
    // What the app has to do comes first, since its frame has the new picture too.
    const bool may = w->shown == WINDOW_SHOWN && w->pace.state == PACE_FREE && (app_was_first || !window_has_events(w));
    if (fresh && may && w->guests->frame == FRAME_KEPT) (void)window_present(w, &w->guests->scene, w->guests->flags);
    return false;
}
void guests_run(bool app_was_first) { if (guests) (void)ui_host_table_for_each(&g_windows, draw_again, &app_was_first); }

void guests_forget(Window *w) {
    WindowGuests *all = w->guests;
    if (!all) return;
    behind_forget(w);
    for (Guest *g = guests; g; g = g->next) {
        if (g->host != w->handle) continue;
        if (dragged.guest == g) dragged.guest = NULL;
        g->host = 0u;
        g->lies = LIES_NOWHERE;
        g->is_drawn = false;
    }
    for (uint32_t i = 0; i < KEPT_COUNT; i++) free(all->rooms[i].at);
    free(all->slots);
    free(all->places);
    free(all);
    w->guests = NULL;
}

// ---- What a guest calls

static uint32_t free_image(void) {
    for (uint32_t n = UI_MAX_EXTERNAL; n; n--) {
        const Guest *g = guests;
        while (g && g->image != n) g = g->next;
        if (!g) return n;
    }
    return 0u;
}
// Out of the window that it is in.
static void let_go(Guest *g) {
    BORROW(w, g->host);
    if (!w || !w->guests) return;
    if (w->guests->keyed == g) keys_to(w, NULL);
    if (w->guests->over == g) w->guests->over = NULL;
    if (w->guests->holds == g) w->guests->holds = NULL;
    if (w->guests->touched == g) touch_forget(w);
    if (dragged.guest == g) dragged.guest = NULL;
    if (w->canvas) ui_renderer_release(ui_canvas_renderer(w->canvas), (UiTextureKey){ UI_EXTERNAL, g->image });
    g->is_drawn = false;
    window_repaint(w);
}
bool guest_arrives(uint64_t host, uint32_t slot, const GuestCalls *calls, void *self) {
    BORROW(w, host);
    if (!w || !w->canvas || !slot || !guests_of(w)) return false;
    Guest *g = guest_in(slot);
    if (g && g->host == host) return true;
    if (g) let_go(g);
    const uint32_t image = g ? g->image : free_image();
    if (!g && (!image || !(g = calloc(1, sizeof *g)))) return false;
    if (!g->slot) {
        *g = (Guest){ .next = guests, .slot = slot, .image = image, .calls = calls, .self = self, .shows = true };
        guests = g;
        given.what = GIVEN_NOTHING;
    }
    g->host = host;
    g->told = (typeof(g->told)){ 0 };
    place_guest(w, g);
    window_repaint(w);
    return true;
}
void guest_leaves(uint32_t slot) {
    Guest **at = &guests;
    while (*at && (*at)->slot != slot) at = &(*at)->next;
    Guest *g = *at;
    if (!g) return;
    printing_ends(slot);
    let_go(g);
    *at = g->next;
    free(g);
}
void guest_appears(uint32_t slot) {
    Guest *g = guest_in(slot);
    if (g) g->stage = GUEST_THERE;
    BORROW(w, g ? g->host : 0u);
    if (w) window_repaint(w);
}
void guest_redraws(uint32_t slot) {
    Guest *g = guest_in(slot);
    if (g) g->is_fresh = true;
}
uint32_t guest_image(uint32_t slot, double *scale) {
    const Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (!w) return 0u;
    *scale = (double)pixels(w);
    return g->image;
}
void guest_has_keyboard(uint32_t slot, bool has) {
    Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (w && (has || (w->guests && w->guests->keyed == g))) keys_to(w, has ? g : NULL);
}
void guest_returns_key(uint32_t slot, const GuestKey *k) {
    const Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (!w || !w->guests) return;
    const uint32_t held = k->held;
    const uint32_t mods = (held & HELD_SHIFT ? UI_MOD_SHIFT : 0u) | (held & HELD_CONTROL ? UI_MOD_CMD : 0u) | (held & HELD_ALT ? UI_MOD_OPT : 0u) | (held & HELD_LOGO ? UI_MOD_CTRL : 0u);
    if (w->desktop && keyed(w) == g) behind_returned(w);
    keys_reach_app(w, (Key){ .sym = k->sym, .chord = k->plain, .text = k->text, .mods = mods, .code = k->code, .how = k->repeats ? KEY_REPEATS : KEY_PRESSED });
}
void guest_points_as(uint32_t slot, GuestCursor cursor) {
    Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (!g) return;
    g->cursor = cursor;
    if (w && w->desktop) input_cursor(w);
}
void guest_writes_at(uint32_t slot, const GuestCaret *caret) {
    Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (!g) return;
    const bool other = g->caret.writing != caret->writing;
    g->caret = *caret;
    if (w && keyed(w) == g) tell_caret(w, other ? CARET_ANEW : CARET_MOVED);
}
void guest_grips(uint32_t slot, const GuestGrips *grips) {
    Guest *g = guest_in(slot);
    if (!g || grips->count > MOST_GUEST_GRIPS) return;
    g->grips = *grips;
    g->is_fresh = true;
}
void guest_copies(uint32_t slot, const GuestCopy *copy) {
    const Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    Cargo *cargo = w ? cargo_create() : NULL;
    if (!cargo) return;
    const bool has = (!copy->text_size || cargo_add(cargo, TYPE_TEXT, copy->text, copy->text_size)) &&
        (!copy->html_size || cargo_add(cargo, "text/html", copy->html, copy->html_size)) && (!copy->png_size || cargo_add(cargo, TYPE_PNG, copy->png, copy->png_size));
    if (!has || !cargo->count) cargo_free(cargo);
    else if (board_write(w, BOARD_CLIPBOARD, cargo)) have_given(w);
}

void guest_selects(uint32_t slot, const char *text, size_t size) {
    const Guest *g = guest_in(slot);
    if (g) (void)blood_ui_selected_write(g->host, (const uint8_t *)text, size);
}

void guest_prints(uint32_t slot, uint32_t number, const char *title, const GuestPaper *usual, bool has_selected) {
    const Guest *g = guest_in(slot);
    BORROW(w, g ? g->host : 0u);
    if (w && w->desktop) printing_asks(w, &(Printing){ .slot = slot, .number = number, .usual = *usual }, title, has_selected);
    else if (g) g->calls->prints(g->self, number, &(GuestPrint){ .what = GUEST_PRINTS_NOTHING });
}
void guests_print(uint32_t slot, uint32_t number, const GuestPrint *how) {
    const Guest *g = guest_in(slot);
    if (g) g->calls->prints(g->self, number, how);
}
void guest_printed(uint32_t number, const char *title, int file) { printing_sends(number, title, file); }
void guest_stops_printing(uint32_t slot) { printing_ends(slot); }

static struct { int file; void (*ready)(void); } listens = { .file = -1 };
void guests_listen(int file, void (*ready)(void)) { listens = (typeof(listens)){ file, ready }; }
int guests_file(void) { return listens.file; }
void guests_ready(void) { if (listens.ready) listens.ready(); }
void guests_wake(void) { blood_linux_wake(); }
bool guests_have_dark_desktop(void) { return settings()->scheme == SCHEME_DARK; }
bool guests_feel_fingers(void) { return touch_works(); }

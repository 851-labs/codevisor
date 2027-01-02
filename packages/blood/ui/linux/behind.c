// What somebody types right behind a shortcut while a guest has the keyboard. The page looks at the shortcut first, in a
// program of its own, and the app at what the page leaves over. The app may then give the keyboard to something else, as
// Ctrl+L does, so what comes meanwhile waits here, in order, until it is known who gets it.
#include "desktop.h"
#include <string.h>

#define LOOKS_NS 150000000uLL // A page that keeps a shortcut doesn't say so.
// The app says what has the keyboard a few turns after the key: it has to draw in between. With nothing to do it takes
// none, and moments in which it could have count instead.
enum { TURNS = 4, MOST = 64 };
#define MOMENT_NS 4000000uLL

typedef struct Kept Kept;
struct Kept { Kept *next; BehindWhat what; Key key; size_t size; uint8_t text[]; };
static struct {
    enum { SHORTCUT_NOWHERE, SHORTCUT_WITH_GUEST, SHORTCUT_WITH_APP } at;
    uint64_t window, due;
    uint32_t turns, count;
    Kept *first;
} behind;

static uint64_t clock_now(void) { return blood_ui_probe_clock(); }

void behind_sent(const Window *w) {
    behind.at = SHORTCUT_WITH_GUEST;
    behind.window = w->handle;
    behind.due = clock_now() + LOOKS_NS;
}
void behind_returned(const Window *w) {
    behind.at = SHORTCUT_WITH_APP;
    behind.window = w->handle;
    behind.turns = TURNS;
    behind.due = clock_now() + MOMENT_NS;
}
bool behind_waits(const Window *w, BehindWhat what, Key key, const uint8_t *text, size_t size) {
    if (behind.at == SHORTCUT_NOWHERE || behind.window != w->handle || behind.count >= MOST) return false;
    Kept *k = malloc(sizeof *k + size);
    if (!k) return false;
    *k = (Kept){ .what = what, .key = key, .size = size };
    if (size) memcpy(k->text, text, size);
    Kept **end = &behind.first;
    while (*end) end = &(*end)->next;
    *end = k;
    behind.count++;
    return true;
}
static Kept *take(void) {
    Kept *k = behind.first;
    if (!k) return NULL;
    behind.first = k->next;
    behind.count--;
    return k;
}
void behind_ends(Window *w) {
    if (behind.at == SHORTCUT_NOWHERE || behind.window != w->handle) return;
    behind.at = SHORTCUT_NOWHERE;
    // Another shortcut among them makes the rest wait again.
    for (Kept *k; behind.at == SHORTCUT_NOWHERE && (k = take()); free(k)) {
        switch (k->what) {
            case BEHIND_PRESS: if (!guests_press(w, k->key)) keys_reach_app(w, k->key); break;
            case BEHIND_RELEASE: guests_release(w, k->key); break;
            case BEHIND_TEXT: window_types(w, k->text, k->size); break;
        }
    }
}
void behind_forget(const Window *w) {
    if (behind.window != w->handle) return;
    for (Kept *k; (k = take());) free(k);
    behind.at = SHORTCUT_NOWHERE;
}
// While its window waits for a frame the app neither hears of anything nor draws.
static bool may_turn(Window *w) { return behind.at == SHORTCUT_WITH_APP && !desktop_withholds(w); }
void behind_turn(void) {
    BORROW(w, behind.window);
    if (w && behind.turns && may_turn(w)) behind.turns--;
}
uint64_t behind_due(void) {
    BORROW(w, behind.window);
    return !w || behind.at == SHORTCUT_NOWHERE || (behind.turns && behind.at == SHORTCUT_WITH_APP && !may_turn(w)) ? UINT64_MAX : behind.due;
}
void behind_run(uint64_t now) {
    BORROW(w, behind.window);
    if (!w || behind.at == SHORTCUT_NOWHERE) return;
    const bool is_due = now >= behind.due;
    if (is_due && behind.turns && may_turn(w) && !window_has_events(w)) {
        behind.turns--;
        behind.due = now + MOMENT_NS;
    }
    if (behind.at == SHORTCUT_WITH_GUEST ? is_due : !behind.turns) behind_ends(w);
}

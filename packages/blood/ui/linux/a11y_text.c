// The text of a field for screen readers: its letters, words and lines, the caret, and changes to them. See a11y.h.
#define _GNU_SOURCE
#include "a11y_parts.h"
#include "bus.h"
#include <stdio.h>
#include <string.h>

const char *a11y_text(const TreeNode *n) {
    if (tree_is_field(n)) return n->value ? n->value : "";
    // What is chosen. A reader has no other word for it.
    return n->is.role == UI_A11Y_ROLE_POP_UP || (n->is.role == UI_A11Y_ROLE_BUTTON && tree_is(n, UI_A11Y_FLAG_MENU_BUTTON) && tree_is(n, UI_A11Y_FLAG_HAS_MENU)) ? n->value : NULL;
}
bool a11y_is_editor(const Window *w, const TreeNode *n) {
    return tree_is_field(n) && w->focus == WINDOW_FOCUSED && w->tree->focus == n->is.id && !tree_is(n, UI_A11Y_FLAG_DISABLED);
}

// ---- Letters

static bool begins(char byte) { return ((uint8_t)byte & 0xC0u) != 0x80u; }
static uint32_t units_of(char first) { return ((uint8_t)first & 0xF8u) == 0xF0u ? 2u : 1u; }
int32_t a11y_letters(const char *text, size_t bytes) {
    int32_t n = 0;
    for (size_t i = 0; i < bytes; i++) n += begins(text[i]);
    return n;
}
// Each letter of a text, and where it is for the window, which counts in UTF-16. `all` has one more than `count`.
typedef struct { uint32_t is, byte, unit; } Letter;
typedef struct { const char *text; Letter *all; int32_t count; } Script;
static Script script_of(const char *text) {
    Script s = { .text = text };
    const size_t len = strlen(text);
    Letter *all = malloc((len + 1u) * sizeof *all);
    if (!all) return s;
    uint32_t unit = 0u;
    for (size_t i = 0; i < len; i++) {
        if (!begins(text[i])) continue;
        all[s.count++] = (Letter){ ui_utf8_scalar_at((const uint8_t *)text, len, i), (uint32_t)i, unit };
        unit += units_of(text[i]);
    }
    all[s.count] = (Letter){ 0u, (uint32_t)len, unit };
    s.all = all;
    return s;
}
static int32_t letter_at(const Script *s, uint32_t unit) {
    int32_t i = 0;
    while (i < s->count && s->all[i].unit < unit) i++;
    return i;
}
A11yCaret a11y_caret(const Window *w, const TreeNode *n) {
    Script s = script_of(a11y_text(n));
    A11yCaret is = { 0 };
    if (s.all) is = (A11yCaret){ .from = letter_at(&s, w->caret.sel_start), .to = letter_at(&s, w->caret.sel_end) };
    free(s.all);
    is.caret = a11y_told_caret(w, n, is);
    return is;
}

// ---- Words and lines

typedef struct { int32_t from, to; } Run;
typedef enum { BY_LETTER, BY_WORD, BY_SENTENCE, BY_LINE, BY_PARAGRAPH } Grain; // AtspiTextGranularity

static bool is_space(uint32_t c) { return c == ' ' || c == '\t' || c == '\n' || c == 0xA0u || c == 0x3000u || (c >= 0x2000u && c <= 0x200Au); }
static bool is_mark(uint32_t c) { return (c > ' ' && c < 0x80u && !(c >= '0' && c <= '9') && !((c | 32u) >= 'a' && (c | 32u) <= 'z') && c != '_' && c != '\'') || (c >= 0x2010u && c <= 0x2018u) || (c >= 0x201Cu && c <= 0x205Eu) || (c >= 0x3001u && c <= 0x3003u); }
static bool ends_sentence(uint32_t c) { return c == '.' || c == '!' || c == '?' || c == 0x2026u || c == 0x3002u || c == 0xFF01u || c == 0xFF1Fu; }
// Where the window drew the letter `i`, or NULL when it is out of sight.
static const UiTextSpot *spot_of(const Window *w, const Script *s, int32_t i) {
    uint32_t from = 0u, to = w->spot_count;
    const uint32_t unit = s->all[i].unit;
    while (from < to) {
        const uint32_t mid = from + (to - from) / 2u;
        if (w->spots[mid].at <= unit) from = mid + 1u; else to = mid;
    }
    return from && w->spots[from - 1u].at == unit ? &w->spots[from - 1u] : NULL;
}
// How wide the letter is. Where a line wraps, the same place is there twice: as the end of one line and as the start of
// the next.
static float width_of(const Window *w, const UiTextSpot *is) {
    const UiTextSpot *next = is + 1;
    const bool on_line = next < w->spots + w->spot_count && next->y == is->y && next->x > is->x;
    return on_line ? next->x - is->x : w->caret.h / 2.0f;
}
// Whether something begins at `i`, which is never the first letter. `w` is the window when it has the caret in this text.
static bool starts(const Window *w, const Script *s, int32_t i, Grain by) {
    const uint32_t c = s->all[i].is, before = s->all[i - 1].is;
    switch (by) {
        case BY_LETTER: return true;
        case BY_WORD: return i < s->count && !is_space(c) && (is_space(before) || is_mark(before) != is_mark(c));
        case BY_SENTENCE: {
            int32_t end = i;
            if (before == '\n') return true;
            if (i == s->count || is_space(c)) return false;
            while (end > 0 && is_space(s->all[end - 1].is)) end--;
            return end < i && end > 0 && ends_sentence(s->all[end - 1].is);
        }
        case BY_LINE: {
            const UiTextSpot *is = w && i < s->count ? spot_of(w, s, i) : NULL, *was = is ? spot_of(w, s, i - 1) : NULL;
            return before == '\n' || (was && was->y < is->y);
        }
        case BY_PARAGRAPH: return before == '\n';
    }
    return true;
}
// What is around the letter `at`.
static Run run_at(const Window *w, const Script *s, int32_t at, Grain by) {
    if (at < 0) at = 0;
    if (at >= s->count && by == BY_LETTER) return (Run){ s->count, s->count };
    if (at > s->count) at = s->count;
    Run r = { at, at < s->count ? at + 1 : at };
    while (r.from > 0 && !starts(w, s, r.from, by)) r.from--;
    while (r.to < s->count && !starts(w, s, r.to, by)) r.to++;
    return r;
}
static void put_part(const Script *s, Run r, DBusMessageIter *out) {
    char *part = strndup(s->text + s->all[r.from].byte, s->all[r.to].byte - s->all[r.from].byte);
    bus_puts(out, part ? part : "");
    free(part);
}
static void put_run(const Script *s, Run r, DBusMessageIter *out) {
    put_part(s, r, out);
    bus_puti(out, r.from);
    bus_puti(out, r.to);
}
static bool takes_run(const Script *s, DBusMessageIter *in, Run *r) {
    if (!bus_takes(in, DBUS_TYPE_INT32, &r->from) || !bus_takes(in, DBUS_TYPE_INT32, &r->to)) return false;
    // An end below zero is that of the text.
    if (r->to < 0 || r->to > s->count) r->to = s->count;
    if (r->from < 0) r->from = 0;
    if (r->from > r->to) r->from = r->to;
    return true;
}

// ---- Where the letters lie

// In points of the app. Without the keyboard only the field itself is known.
static TreeBox box_of_run(const Window *w, const TreeNode *n, const Script *s, Run r, bool edits) {
    const TreeBox whole = tree_box(w->tree, n);
    TreeBox b = { 0 };
    for (int32_t i = r.from; edits && i < r.to; i++) {
        const UiTextSpot *is = spot_of(w, s, i);
        if (!is) continue;
        const float x = w->caret.x + is->x, y = w->caret.y + is->y, width = width_of(w, is), right = b.x + b.w, low = b.y + b.h;
        if (b.h == 0.0f) { b = (TreeBox){ x, y, width, w->caret.h }; continue; }
        b.x = x < b.x ? x : b.x;
        b.y = y < b.y ? y : b.y;
        b.w = (x + width > right ? x + width : right) - b.x;
        b.h = (y + w->caret.h > low ? y + w->caret.h : low) - b.y;
    }
    if (edits && r.from == r.to && b.h == 0.0f) return (TreeBox){ w->caret.x, w->caret.y, 1.0f, w->caret.h };
    return b.h > 0.0f ? b : whole;
}
static int32_t letter_under(const Window *w, const Script *s, float x, float y) {
    for (int32_t i = 0; i < s->count; i++) {
        const UiTextSpot *is = spot_of(w, s, i);
        if (!is) continue;
        const float left = w->caret.x + is->x, top = w->caret.y + is->y;
        if (y >= top && y < top + w->caret.h && x >= left && x < left + width_of(w, is)) return i;
    }
    return -1;
}

// ---- Changes

static void select_run(Window *w, const Script *s, Run r) {
    window_push(w, (HostEvent){ .kind = UI_EV_SELECT, .a = (int32_t)s->all[r.from].unit, .b = (int32_t)s->all[r.to].unit, .t_ns = host_now() });
}
static void replace(Window *w, const Script *s, Run r, const char *text, size_t len) {
    select_run(w, s, r);
    if (len) window_types(w, (const uint8_t *)text, len);
    else if (r.from < r.to) window_push(w, (HostEvent){ .kind = UI_INBOX_EV_KEY, .a = UI_KEY_BACKSPACE, .t_ns = host_now() });
}
// Insert and Delete, because in a terminal Control with a letter is for the program.
static void press(Window *w, uint32_t mods, int32_t key) { window_push(w, (HostEvent){ .kind = UI_INBOX_EV_KEY, .mods = mods, .a = key, .t_ns = host_now() }); }

static bool edit(Window *w, const Script *s, const char *name, DBusMessageIter *in, bool edits, bool *done) {
    const char *text;
    Run r;
    int32_t len;
    *done = edits;
    if (!strcmp(name, "SetTextContents")) {
        if (!bus_takes(in, DBUS_TYPE_STRING, &text)) return false;
        if (edits) replace(w, s, (Run){ 0, s->count }, text, strlen(text));
        return true;
    }
    if (!strcmp(name, "InsertText")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &r.from) || !bus_takes(in, DBUS_TYPE_STRING, &text) || !bus_takes(in, DBUS_TYPE_INT32, &len)) return false;
        r.from = r.to = r.from < 0 || r.from > s->count ? s->count : r.from;
        // It counts bytes here.
        const size_t all = strlen(text);
        if (edits) replace(w, s, r, text, len >= 0 && (size_t)len < all ? ui_utf8_clamp((const uint8_t *)text, all, (size_t)len) : all);
        return true;
    }
    if (!strcmp(name, "PasteText")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &r.from)) return false;
        r.from = r.to = r.from < 0 || r.from > s->count ? s->count : r.from;
        if (edits) select_run(w, s, r);
        if (edits) press(w, UI_MOD_SHIFT, UI_KEY_INSERT);
        return true;
    }
    const bool copies = !strcmp(name, "CopyText"), cuts = !strcmp(name, "CutText");
    if ((!copies && !cuts && strcmp(name, "DeleteText")) || !takes_run(s, in, &r)) return false;
    *done = edits && r.from < r.to;
    if (!*done) return true;
    if (!copies && !cuts) { replace(w, s, r, "", 0u); return true; }
    select_run(w, s, r);
    press(w, copies ? UI_MOD_CMD : UI_MOD_SHIFT, copies ? UI_KEY_INSERT : UI_KEY_DELETE);
    return true;
}
bool a11y_edit_call(Window *w, const TreeNode *n, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    Script s = script_of(a11y_text(n));
    bool done = false;
    const bool good = s.all && edit(w, &s, name, in, a11y_is_editor(w, n), &done);
    free(s.all);
    if (good && strcmp(name, "CopyText")) bus_putb(out, done);
    return good;
}

// ---- Questions

static void put_no_notes(DBusMessageIter *out, const char *of) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, of, &all);
    (void)dbus_message_iter_close_container(out, &all);
}
static bool takes_from(DBusMessageIter *in, A11yFrom *from) {
    uint32_t n;
    if (!bus_takes(in, DBUS_TYPE_UINT32, &n)) return false;
    *from = n <= FROM_PARENT ? (A11yFrom)n : FROM_SCREEN;
    return true;
}
static bool ask(Window *w, const TreeNode *n, const Script *s, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    static const Grain of_boundary[] = { BY_LETTER, BY_WORD, BY_WORD, BY_SENTENCE, BY_SENTENCE, BY_LINE, BY_LINE }; // AtspiTextBoundaryType
    const bool edits = a11y_is_editor(w, n);
    const Window *seen = edits ? w : NULL;
    const A11yCaret caret = edits ? a11y_caret(w, n) : (A11yCaret){ 0 };
    A11yFrom from;
    Run r;
    int32_t at, at_y;
    uint32_t grain;
    if (!strcmp(name, "GetText")) {
        if (!takes_run(s, in, &r)) return false;
        put_part(s, r, out);
    } else if (!strcmp(name, "GetStringAtOffset")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &at) || !bus_takes(in, DBUS_TYPE_UINT32, &grain) || grain > BY_PARAGRAPH) return false;
        put_run(s, run_at(seen, s, at, (Grain)grain), out);
    } else if (!strcmp(name, "GetTextAtOffset") || !strcmp(name, "GetTextBeforeOffset") || !strcmp(name, "GetTextAfterOffset")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &at) || !bus_takes(in, DBUS_TYPE_UINT32, &grain) || grain >= sizeof of_boundary / sizeof *of_boundary) return false;
        const Grain by = of_boundary[grain];
        r = run_at(seen, s, at, by);
        if (name[7] == 'B') r = r.from > 0 ? run_at(seen, s, r.from - 1, by) : (Run){ 0, 0 };
        if (name[7] == 'A' && name[8] == 'f') r = r.to < s->count ? run_at(seen, s, r.to, by) : (Run){ s->count, s->count };
        put_run(s, r, out);
    } else if (!strcmp(name, "GetCharacterAtOffset")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &at)) return false;
        bus_puti(out, at >= 0 && at < s->count ? (int32_t)s->all[at].is : 0);
    } else if (!strcmp(name, "GetCharacterExtents") || !strcmp(name, "GetRangeExtents")) {
        if (name[3] == 'R') { if (!takes_run(s, in, &r)) return false; }
        else if (!bus_takes(in, DBUS_TYPE_INT32, &at)) return false;
        else r = at >= 0 && at < s->count ? (Run){ at, at + 1 } : (Run){ s->count, s->count };
        if (!takes_from(in, &from)) return false;
        const A11yBox b = a11y_box(w, box_of_run(w, n, s, r, edits), from, tree_around(w->tree, n));
        for (uint32_t i = 0; i < 4u; i++) bus_puti(out, (const int32_t[]){ b.x, b.y, b.w, b.h }[i]);
    } else if (!strcmp(name, "GetOffsetAtPoint")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &at) || !bus_takes(in, DBUS_TYPE_INT32, &at_y) || !takes_from(in, &from)) return false;
        float x = (float)at, y = (float)at_y;
        a11y_point(w, &x, &y, from, tree_around(w->tree, n));
        bus_puti(out, edits ? letter_under(w, s, x, y) : -1);
    } else if (!strcmp(name, "GetNSelections")) bus_puti(out, caret.from != caret.to);
    else if (!strcmp(name, "GetSelection")) {
        bus_puti(out, caret.from);
        bus_puti(out, caret.to);
    } else if (!strcmp(name, "SetCaretOffset") || !strcmp(name, "RemoveSelection")) {
        if (!bus_takes(in, DBUS_TYPE_INT32, &at)) return false;
        if (*name == 'R') at = caret.caret;
        else if (at < 0 || at > s->count) at = s->count;
        if (edits) select_run(w, s, (Run){ at, at });
        bus_putb(out, edits);
    } else if (!strcmp(name, "AddSelection") || !strcmp(name, "SetSelection")) {
        if ((*name == 'S' && !bus_takes(in, DBUS_TYPE_INT32, &at)) || !takes_run(s, in, &r)) return false;
        // There is never more than one.
        const bool can = edits && (*name == 'S' || caret.from == caret.to);
        if (can) select_run(w, s, r);
        bus_putb(out, can);
    } else if (!strcmp(name, "GetAttributes") || !strcmp(name, "GetAttributeRun")) {
        put_no_notes(out, "{ss}");
        bus_puti(out, 0);
        bus_puti(out, s->count);
    } else if (!strcmp(name, "GetDefaultAttributes") || !strcmp(name, "GetDefaultAttributeSet")) put_no_notes(out, "{ss}");
    else if (!strcmp(name, "GetBoundedRanges")) put_no_notes(out, "(iisv)");
    else if (!strcmp(name, "GetAttributeValue")) bus_puts(out, "");
    else if (!strncmp(name, "ScrollSubstringTo", 17u)) bus_putb(out, false); // The app shows where the caret goes.
    else return false;
    return true;
}
bool a11y_text_call(Window *w, const TreeNode *n, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    Script s = script_of(a11y_text(n));
    const bool good = s.all && ask(w, n, &s, name, in, out);
    free(s.all);
    return good;
}

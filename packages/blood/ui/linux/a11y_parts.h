// What a11y.c, a11y_calls.c and a11y_text.c share.
#pragma once
#include "a11y.h"
#include "tree.h"
#include <dbus/dbus.h>

#define A11Y_ROOT "/org/a11y/atspi/accessible/root"
#define A11Y_NOTHING "/org/a11y/atspi/null"
enum { A11Y_PATH = 96 };
// The app itself, one of its windows, or a node in one.
typedef struct { enum { AT_NOTHING, AT_APP, AT_WINDOW, AT_NODE } is; uint64_t host, id; } Place;
void a11y_path(Place p, char out[A11Y_PATH]);
typedef struct { uint32_t count; const uint64_t *hosts; } A11yWindows;
A11yWindows a11y_windows(void); // In the order in which they opened.
const char *a11y_self(void);   // Our name on the bus.
void a11y_add_place(DBusMessageIter *to, Place p);
void a11y_add_around(DBusMessageIter *to); // What is around the app: the desktop of the readers.

// a11y_calls.c
DBusMessage *a11y_answer(DBusMessage *call);
#define STATE(name) (1uLL << STATE_##name)
enum {
    STATE_ACTIVE = 1, STATE_CHECKED = 4, STATE_COLLAPSED = 5, STATE_EDITABLE = 7, STATE_ENABLED = 8, STATE_EXPANDABLE = 9, STATE_EXPANDED = 10, STATE_FOCUSABLE = 11,
    STATE_FOCUSED = 12, STATE_HORIZONTAL = 14, STATE_MODAL = 16, STATE_MULTI_LINE = 17, STATE_RESIZABLE = 21, STATE_SELECTABLE = 22, STATE_SELECTED = 23, STATE_SENSITIVE = 24,
    STATE_SHOWING = 25, STATE_SINGLE_LINE = 26, STATE_VERTICAL = 29, STATE_VISIBLE = 30, STATE_INDETERMINATE = 32, STATE_CHECKABLE = 41, STATE_HAS_POPUP = 42, STATE_READ_ONLY = 43,
};
uint64_t a11y_states(const TreeNode *n); // Without that of the focus.
const char *a11y_state_name(uint32_t state);
const char *a11y_name(const TreeNode *n); // Or "".
char *a11y_description(const TreeNode *n); // The caller frees it. NULL for none.
bool a11y_is_range(const TreeNode *n); // It has a number.
double a11y_number(const TreeNode *n);
void a11y_act(Window *w, const TreeNode *n, uint32_t act); // UI_A11Y_ACT_*
// Where a box of the app lies for a reader that counts from the corner of the screen, of the window, or of `around`.
typedef enum { FROM_SCREEN, FROM_WINDOW, FROM_PARENT } A11yFrom;
typedef struct { int32_t x, y, w, h; } A11yBox;
A11yBox a11y_box(const Window *w, TreeBox b, A11yFrom from, const TreeNode *around);
void a11y_point(const Window *w, float *x, float *y, A11yFrom from, const TreeNode *around); // The other way.

// a11y_text.c, with letters as Unicode counts them
const char *a11y_text(const TreeNode *n); // What it says as text, or NULL.
bool a11y_is_editor(const Window *w, const TreeNode *n); // It has the keyboard now, so the caret of the window is in it.
int32_t a11y_letters(const char *text, size_t bytes);
// What is selected, and the end of it that the caret is at.
typedef struct { int32_t from, to, caret; } A11yCaret;
A11yCaret a11y_caret(const Window *w, const TreeNode *n);
int32_t a11y_told_caret(const Window *w, const TreeNode *n, A11yCaret is); // Of a selection that readers heard of.
// Answer org.a11y.atspi.Text and EditableText. False for a name that isn't there, or for something else than it takes.
bool a11y_text_call(Window *w, const TreeNode *n, const char *name, DBusMessageIter *in, DBusMessageIter *out);
bool a11y_edit_call(Window *w, const TreeNode *n, const char *name, DBusMessageIter *in, DBusMessageIter *out);

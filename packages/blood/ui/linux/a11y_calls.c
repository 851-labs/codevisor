// What screen readers ask, about the app, a window or something in it. See a11y.h.
#define _GNU_SOURCE
#include "a11y_parts.h"
#include "bus.h"
#include <locale.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

#define A11Y "org.a11y.atspi."
enum { MOST_ACTIONS = 24 };

// What a call is about. `w` is there for a window and for a node in it.
typedef struct {
    Place at;
    Window *w;
    const TreeNode *n;
} Asked;

// ---- What a node is

// AtspiRole, whose names are those of atspi-constants.h.
enum {
    ROLE_CHECK_BOX = 7, ROLE_COMBO_BOX = 11, ROLE_DIALOG = 16, ROLE_FRAME = 23, ROLE_IMAGE = 27, ROLE_LABEL = 29, ROLE_LIST_ITEM = 32, ROLE_MENU_ITEM = 35, ROLE_PANEL = 39,
    ROLE_PASSWORD_TEXT = 40, ROLE_PROGRESS_BAR = 42, ROLE_PUSH_BUTTON = 43, ROLE_RADIO_BUTTON = 44, ROLE_SCROLL_PANE = 49, ROLE_SLIDER = 51, ROLE_SPLIT_PANE = 53, ROLE_TEXT = 61,
    ROLE_TOGGLE_BUTTON = 62, ROLE_APPLICATION = 75, ROLE_ENTRY = 79, ROLE_HEADING = 83, ROLE_LINK = 88, ROLE_LIST_BOX = 98, ROLE_GROUPING = 99, ROLE_PUSH_BUTTON_MENU = 129,
};
static const struct { uint32_t role; const char *name; } role_names[] = {
    { ROLE_CHECK_BOX, "check box" }, { ROLE_COMBO_BOX, "combo box" }, { ROLE_DIALOG, "dialog" }, { ROLE_FRAME, "frame" }, { ROLE_IMAGE, "image" }, { ROLE_LABEL, "label" },
    { ROLE_LIST_ITEM, "list item" }, { ROLE_MENU_ITEM, "menu item" }, { ROLE_PANEL, "panel" }, { ROLE_PASSWORD_TEXT, "password text" }, { ROLE_PROGRESS_BAR, "progress bar" },
    { ROLE_PUSH_BUTTON, "push button" }, { ROLE_RADIO_BUTTON, "radio button" }, { ROLE_SCROLL_PANE, "scroll pane" }, { ROLE_SLIDER, "slider" }, { ROLE_SPLIT_PANE, "split pane" },
    { ROLE_TEXT, "text" }, { ROLE_TOGGLE_BUTTON, "toggle button" }, { ROLE_APPLICATION, "application" }, { ROLE_ENTRY, "entry" }, { ROLE_HEADING, "heading" }, { ROLE_LINK, "link" },
    { ROLE_LIST_BOX, "list box" }, { ROLE_GROUPING, "grouping" }, { ROLE_PUSH_BUTTON_MENU, "push button menu" },
};
static bool has_place(const TreeNode *n) { return n->is.set_size > 0u && n->is.pos_in_set > 0u; }
static bool repeats_label(const TreeNode *n) { return n->value && n->label && !strcmp(n->value, n->label); }
static uint32_t role_of(const TreeNode *n) {
    switch (n->is.role) {
        case UI_A11Y_ROLE_GRID:
        case UI_A11Y_ROLE_LIST: return ROLE_LIST_BOX;
        case UI_A11Y_ROLE_SCROLL_VIEW: return ROLE_SCROLL_PANE;
        case UI_A11Y_ROLE_LIST_ITEM: return ROLE_LIST_ITEM;
        case UI_A11Y_ROLE_HEADING: return ROLE_HEADING;
        case UI_A11Y_ROLE_LABEL: return ROLE_LABEL;
        case UI_A11Y_ROLE_BUTTON:
            if (tree_is(n, UI_A11Y_FLAG_MENU_BUTTON)) return tree_is(n, UI_A11Y_FLAG_HAS_MENU) ? ROLE_COMBO_BOX : ROLE_PUSH_BUTTON_MENU;
            return has_place(n) ? ROLE_MENU_ITEM : ROLE_PUSH_BUTTON; // Only the rows of a menu have a place.
        case UI_A11Y_ROLE_TEXT_FIELD:
        case UI_A11Y_ROLE_SEARCH_FIELD: return ROLE_ENTRY;
        case UI_A11Y_ROLE_TEXT_AREA: return tree_is(n, UI_A11Y_FLAG_READ_ONLY) ? ROLE_TEXT : ROLE_ENTRY;
        case UI_A11Y_ROLE_SECRET_FIELD: return ROLE_PASSWORD_TEXT;
        case UI_A11Y_ROLE_SWITCH: return ROLE_TOGGLE_BUTTON; // One of its own came after libatspi 2.52.
        case UI_A11Y_ROLE_DIALOG: return ROLE_DIALOG;
        case UI_A11Y_ROLE_CHECK_BOX: return ROLE_CHECK_BOX;
        case UI_A11Y_ROLE_RADIO: return ROLE_RADIO_BUTTON;
        case UI_A11Y_ROLE_RADIO_GROUP: return ROLE_GROUPING;
        case UI_A11Y_ROLE_SLIDER: return ROLE_SLIDER;
        case UI_A11Y_ROLE_POP_UP: return ROLE_COMBO_BOX;
        case UI_A11Y_ROLE_LINK: return ROLE_LINK;
        case UI_A11Y_ROLE_PROGRESS: return ROLE_PROGRESS_BAR;
        case UI_A11Y_ROLE_DISCLOSURE: return ROLE_TOGGLE_BUTTON;
        case UI_A11Y_ROLE_SPLITTER: return ROLE_SPLIT_PANE; // Of a separator nobody reads where it is.
        case UI_A11Y_ROLE_IMAGE: return ROLE_IMAGE;
        default: return ROLE_PANEL;
    }
}
static uint32_t role(const Asked *on) { return on->n ? role_of(on->n) : on->w ? ROLE_FRAME : ROLE_APPLICATION; }

static const char *const state_names[] = {
    [STATE_ACTIVE] = "active", [STATE_CHECKED] = "checked", [STATE_COLLAPSED] = "collapsed", [STATE_EDITABLE] = "editable", [STATE_ENABLED] = "enabled", [STATE_EXPANDABLE] = "expandable",
    [STATE_EXPANDED] = "expanded", [STATE_FOCUSABLE] = "focusable", [STATE_FOCUSED] = "focused", [STATE_MODAL] = "modal", [STATE_MULTI_LINE] = "multi-line",
    [STATE_RESIZABLE] = "resizable", [STATE_SELECTABLE] = "selectable", [STATE_SELECTED] = "selected", [STATE_SENSITIVE] = "sensitive", [STATE_SHOWING] = "showing",
    [STATE_SINGLE_LINE] = "single-line", [STATE_VISIBLE] = "visible", [STATE_INDETERMINATE] = "indeterminate", [STATE_CHECKABLE] = "checkable", [STATE_HAS_POPUP] = "has-popup",
    [STATE_READ_ONLY] = "read-only", [STATE_HORIZONTAL] = "horizontal", [STATE_VERTICAL] = "vertical",
};
const char *a11y_state_name(uint32_t state) { return state_names[state]; }
uint64_t a11y_states(const TreeNode *n) {
    const uint8_t kind = n->is.role;
    const bool field = tree_is_field(n), dims = tree_is(n, UI_A11Y_FLAG_DISABLED), checks = kind == UI_A11Y_ROLE_SWITCH || kind == UI_A11Y_ROLE_CHECK_BOX || kind == UI_A11Y_ROLE_RADIO;
    // The rest is not in the tree at all.
    uint64_t s = STATE(SHOWING) | STATE(VISIBLE);
    if (!dims) s |= STATE(ENABLED) | STATE(SENSITIVE);
    if (!dims && (field || n->is.acts & UI_A11Y_CAN_PRESS || a11y_is_range(n) || kind == UI_A11Y_ROLE_LIST_ITEM)) s |= STATE(FOCUSABLE);
    if (tree_is(n, UI_A11Y_FLAG_CHECKED)) s |= STATE(CHECKED) | STATE(CHECKABLE);
    if (checks) s |= STATE(CHECKABLE);
    if (checks && n->value && !strcmp(n->value, "mixed")) s |= STATE(INDETERMINATE);
    if (tree_is(n, UI_A11Y_FLAG_EXPANDED | UI_A11Y_FLAG_COLLAPSED)) s |= STATE(EXPANDABLE) | (tree_is(n, UI_A11Y_FLAG_EXPANDED) ? STATE(EXPANDED) : STATE(COLLAPSED));
    if (kind == UI_A11Y_ROLE_LIST_ITEM) s |= STATE(SELECTABLE);
    if (tree_is(n, UI_A11Y_FLAG_SELECTED)) s |= STATE(SELECTED) | STATE(SELECTABLE) | (kind == UI_A11Y_ROLE_RADIO ? STATE(CHECKED) : 0u);
    if (field) s |= kind == UI_A11Y_ROLE_TEXT_AREA ? STATE(MULTI_LINE) : STATE(SINGLE_LINE);
    if (field) s |= tree_is(n, UI_A11Y_FLAG_READ_ONLY) ? STATE(READ_ONLY) : dims ? 0u : STATE(EDITABLE);
    if (tree_is(n, UI_A11Y_FLAG_MENU_BUTTON) || kind == UI_A11Y_ROLE_POP_UP) s |= STATE(HAS_POPUP);
    if (kind == UI_A11Y_ROLE_DIALOG) s |= STATE(MODAL);
    // A splitter that stands up has its panes side by side, and theirs is the direction that counts.
    if (a11y_is_range(n)) s |= (n->is.w >= n->is.h) != (kind == UI_A11Y_ROLE_SPLITTER) ? STATE(HORIZONTAL) : STATE(VERTICAL);
    return s;
}
static uint64_t states(const Asked *on) {
    const bool keyed = on->w && on->w->focus == WINDOW_FOCUSED;
    if (on->n) return a11y_states(on->n) | (keyed && on->w->tree->focus == on->n->is.id ? STATE(FOCUSED) : 0u);
    return STATE(ENABLED) | STATE(SENSITIVE) | STATE(SHOWING) | STATE(VISIBLE) | (on->w ? STATE(RESIZABLE) : 0u) | (keyed ? STATE(ACTIVE) : 0u);
}

bool a11y_is_range(const TreeNode *n) { return n->is.role == UI_A11Y_ROLE_SLIDER || n->is.role == UI_A11Y_ROLE_PROGRESS || n->is.role == UI_A11Y_ROLE_SPLITTER; }
double a11y_number(const TreeNode *n) {
    // The app writes it with a point, whatever the language of the system.
    static locale_t plain;
    if (!plain) plain = newlocale(LC_ALL_MASK, "C", (locale_t)0);
    return n->value && plain ? strtod_l(n->value, NULL, plain) : 0.0;
}
const char *a11y_name(const TreeNode *n) {
    if (n->label) return n->label;
    return n->value && !a11y_text(n) && !a11y_is_range(n) ? n->value : "";
}
// What a node says beside its name, and what it does. Values that are no text and no number have no other place.
char *a11y_description(const TreeNode *n) {
    const bool elsewhere = a11y_text(n) || a11y_is_range(n) || a11y_states(n) & STATE(CHECKABLE) || !n->label || repeats_label(n);
    const char *value = elsewhere ? NULL : n->value;
    char *both = NULL;
    if (value && n->help) return asprintf(&both, "%s, %s", value, n->help) < 0 ? NULL : both;
    return value || n->help ? strdup(value ? value : n->help) : NULL;
}

// ---- Where it lies

// What a reader counts from, in points of the app.
static TreeBox corner_of(const Window *w, A11yFrom from, const TreeNode *around) {
    TreeBox at = { 0 };
    float point = 1.0f;
    if (from == FROM_PARENT) return around ? tree_box(w->tree, around) : at;
    if (from == FROM_WINDOW) return at;
    w->desktop->lies(w, &at.x, &at.y, &point);
    at.x /= -point * window_zoom(w);
    at.y /= -point * window_zoom(w);
    return at;
}
static float point_of(const Window *w) {
    float x, y, point;
    w->desktop->lies(w, &x, &y, &point);
    return point * window_zoom(w);
}
A11yBox a11y_box(const Window *w, TreeBox b, A11yFrom from, const TreeNode *around) {
    const TreeBox corner = corner_of(w, from, around);
    const float point = point_of(w);
    const int32_t x = (int32_t)lroundf((b.x - corner.x) * point), y = (int32_t)lroundf((b.y - corner.y) * point);
    return (A11yBox){ x, y, (int32_t)lroundf((b.x - corner.x + b.w) * point) - x, (int32_t)lroundf((b.y - corner.y + b.h) * point) - y };
}
void a11y_point(const Window *w, float *x, float *y, A11yFrom from, const TreeNode *around) {
    const TreeBox corner = corner_of(w, from, around);
    *x = *x / point_of(w) + corner.x;
    *y = *y / point_of(w) + corner.y;
}
static TreeBox box_of(const Asked *on) { return on->n ? tree_box(on->w->tree, on->n) : (TreeBox){ 0.0f, 0.0f, (float)on->w->w_16 / 16.0f, (float)on->w->h_16 / 16.0f }; }
static const TreeNode *around(const Asked *on) { return on->n ? tree_around(on->w->tree, on->n) : NULL; }

// ---- What one can do with it

void a11y_act(Window *w, const TreeNode *n, uint32_t act) {
    const bool steps = act == UI_A11Y_ACT_MORE || act == UI_A11Y_ACT_LESS;
    window_push(w, (HostEvent){ .kind = UI_EV_A11Y_ACTION, .mods = steps ? UI_A11Y_ACT_FOCUS : act, .a = (int32_t)(uint32_t)n->is.id, .b = (int32_t)(uint32_t)(n->is.id >> 32), .t_ns = host_now() });
    if (steps) window_push(w, (HostEvent){ .kind = UI_INBOX_EV_KEY, .a = act == UI_A11Y_ACT_MORE ? UI_KEY_UP : UI_KEY_DOWN, .t_ns = host_now() });
}
typedef struct { const char *id, *name; const TreeNode *on; uint32_t act; } Action;
typedef struct { Action all[MOST_ACTIONS]; uint32_t count; } Actions;
// Its own menu, or that of something around it.
static bool has_menu(const Window *w, const TreeNode *n) {
    for (const TreeNode *at = n; at; at = at->above == TREE_NONE ? NULL : &w->tree->nodes[at->above]) {
        if (tree_is(at, UI_A11Y_FLAG_DISABLED)) return false;
        if (tree_is(at, UI_A11Y_FLAG_HAS_MENU | UI_A11Y_FLAG_MENU_BUTTON)) return true;
    }
    return false;
}
// The buttons that a row shows under the pointer, such as Pin and Archive, are actions of the row itself.
static void add_buttons(const Tree *t, const TreeNode *in, Actions *out) {
    for (uint32_t i = in->first; i != TREE_NONE && out->count < MOST_ACTIONS; i = t->nodes[i].next) {
        const TreeNode *n = &t->nodes[i];
        if (n->is.role == UI_A11Y_ROLE_LIST_ITEM || n->is.role == UI_A11Y_ROLE_LIST) continue;
        if (n->is.role == UI_A11Y_ROLE_BUTTON && n->label && !tree_is(n, UI_A11Y_FLAG_DISABLED)) out->all[out->count++] = (Action){ n->label, n->label, n, UI_A11Y_ACT_PRESS };
        else add_buttons(t, n, out);
    }
}
static Actions actions_of(const Asked *on) {
    Actions a = { 0 };
    const TreeNode *n = on->n;
    if (!n || tree_is(n, UI_A11Y_FLAG_DISABLED)) return a;
    // A press of a whole slider or of a group of radio buttons says nothing, and text takes the keyboard.
    if (tree_is_field(n)) a.all[a.count++] = (Action){ "activate", "Activate", n, UI_A11Y_ACT_FOCUS };
    else if (n->is.acts & UI_A11Y_CAN_PRESS && n->is.role != UI_A11Y_ROLE_SLIDER && n->is.role != UI_A11Y_ROLE_RADIO_GROUP) a.all[a.count++] = (Action){ "click", "Click", n, UI_A11Y_ACT_PRESS };
    if (has_menu(on->w, n)) a.all[a.count++] = (Action){ "menu", "Show menu", n, UI_A11Y_ACT_MENU };
    if (n->is.role == UI_A11Y_ROLE_LIST_ITEM) add_buttons(on->w->tree, n, &a);
    return a;
}
static bool action_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    const Actions a = actions_of(on);
    if (!strcmp(name, "GetActions")) {
        DBusMessageIter all, one;
        (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "(sss)", &all);
        for (uint32_t i = 0; i < a.count; i++) {
            (void)dbus_message_iter_open_container(&all, DBUS_TYPE_STRUCT, NULL, &one);
            bus_puts(&one, a.all[i].id);
            bus_puts(&one, "");
            bus_puts(&one, "");
            (void)dbus_message_iter_close_container(&all, &one);
        }
        return dbus_message_iter_close_container(out, &all);
    }
    int32_t at;
    if (!bus_takes(in, DBUS_TYPE_INT32, &at)) return false;
    const Action *one = at >= 0 && (uint32_t)at < a.count ? &a.all[at] : NULL;
    if (!strcmp(name, "DoAction")) {
        if (one) a11y_act(on->w, one->on, one->act);
        bus_putb(out, one);
    } else if (!strcmp(name, "GetName")) bus_puts(out, one ? one->id : "");
    else if (!strcmp(name, "GetLocalizedName")) bus_puts(out, one ? one->name : "");
    else if (!strcmp(name, "GetDescription") || !strcmp(name, "GetKeyBinding")) bus_puts(out, "");
    else return false;
    return true;
}

// ---- What it has in it

static uint32_t count_inside(const Asked *on) {
    if (!on->w) return a11y_windows().count;
    uint32_t count;
    free(tree_inside(on->w->tree, on->n, &count));
    return count;
}
static Place inside(const Asked *on, int32_t at) {
    if (!on->w) {
        const A11yWindows all = a11y_windows();
        return at >= 0 && (uint32_t)at < all.count ? (Place){ .is = AT_WINDOW, .host = all.hosts[at] } : (Place){ 0 };
    }
    uint32_t count;
    const TreeNode **all = tree_inside(on->w->tree, on->n, &count);
    const Place p = at >= 0 && (uint32_t)at < count ? (Place){ AT_NODE, on->at.host, all[at]->is.id } : (Place){ 0 };
    free(all);
    return p;
}
static int32_t index_of(const Asked *on) {
    if (!on->w) return -1;
    int32_t at = -1;
    if (!on->n) {
        const A11yWindows all = a11y_windows();
        for (uint32_t i = 0; i < all.count; i++) if (all.hosts[i] == on->at.host) at = (int32_t)i;
        return at;
    }
    uint32_t count;
    const TreeNode **all = tree_inside(on->w->tree, around(on), &count);
    for (uint32_t i = 0; i < count; i++) if (all[i] == on->n) at = (int32_t)i;
    free(all);
    return at;
}

static bool is_list(const Asked *on) { return on->n && role_of(on->n) == ROLE_LIST_BOX; }
// The `at`th that is selected, and how many there are.
static Place selected(const Asked *on, int32_t at, int32_t *count) {
    uint32_t all_count;
    const TreeNode **all = tree_inside(on->w->tree, on->n, &all_count);
    Place p = { 0 };
    *count = 0;
    for (uint32_t i = 0; i < all_count; i++) {
        if (!tree_is(all[i], UI_A11Y_FLAG_SELECTED)) continue;
        if ((*count)++ == at) p = (Place){ AT_NODE, on->at.host, all[i]->is.id };
    }
    free(all);
    return p;
}
static bool selection_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    // A list here always has its row that is selected, and the way to another is to press it.
    static const char *const no[] = { "SelectChild", "DeselectSelectedChild", "DeselectChild", "SelectAll", "ClearSelection" };
    for (size_t i = 0; i < sizeof no / sizeof *no; i++) if (!strcmp(name, no[i])) { bus_putb(out, false); return true; }
    int32_t at, count;
    if (!bus_takes(in, DBUS_TYPE_INT32, &at)) return false;
    if (!strcmp(name, "GetSelectedChild")) { a11y_add_place(out, selected(on, at, &count)); return true; }
    if (strcmp(name, "IsChildSelected")) return false;
    const Place p = inside(on, at);
    const TreeNode *n = p.is == AT_NODE ? tree_find(on->w->tree, p.id) : NULL;
    bus_putb(out, n && tree_is(n, UI_A11Y_FLAG_SELECTED));
    return true;
}

// ---- Accessible, Component and Application

typedef bool (*Has)(const Asked *on);
static bool is_any(const Asked *on) { (void)on; return true; }
static bool is_app(const Asked *on) { return !on->w; }
static bool is_seen(const Asked *on) { return on->w; }
static bool is_range(const Asked *on) { return on->n && a11y_is_range(on->n); }
static bool is_text(const Asked *on) { return on->n && a11y_text(on->n); }
static bool is_edited(const Asked *on) { return on->n && a11y_states(on->n) & STATE(EDITABLE); }
static bool is_active(const Asked *on) { return actions_of(on).count > 0u; }

static void put_note(DBusMessageIter *all, const char *name, const char *is) {
    DBusMessageIter pair;
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    bus_puts(&pair, name);
    bus_puts(&pair, is);
    (void)dbus_message_iter_close_container(all, &pair);
}
static void put_notes(const TreeNode *n, DBusMessageIter *out) {
    DBusMessageIter all;
    char number[16];
    (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "{ss}", &all);
    if (n && has_place(n)) {
        (void)snprintf(number, sizeof number, "%u", n->is.pos_in_set);
        put_note(&all, "posinset", number);
        (void)snprintf(number, sizeof number, "%u", n->is.set_size);
        put_note(&all, "setsize", number);
    }
    if (n && n->is.level) {
        (void)snprintf(number, sizeof number, "%u", n->is.level);
        put_note(&all, "level", number);
    }
    if (n && n->hint) put_note(&all, "placeholder-text", n->hint);
    if (n && n->is.role == UI_A11Y_ROLE_SWITCH) put_note(&all, "xml-roles", "switch");
    (void)dbus_message_iter_close_container(out, &all);
}
static void put_interfaces(const Asked *on, DBusMessageIter *out);
static bool accessible_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    DBusMessageIter all;
    if (!strcmp(name, "GetRole")) return dbus_message_iter_append_basic(out, DBUS_TYPE_UINT32, &(uint32_t){ role(on) });
    if (!strcmp(name, "GetRoleName") || !strcmp(name, "GetLocalizedRoleName")) {
        const char *is = "";
        for (size_t i = 0; i < sizeof role_names / sizeof *role_names; i++) if (role_names[i].role == role(on)) is = role_names[i].name;
        bus_puts(out, is);
    } else if (!strcmp(name, "GetState")) {
        const uint64_t is = states(on);
        (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "u", &all);
        for (uint32_t half = 0; half < 2u; half++) (void)dbus_message_iter_append_basic(&all, DBUS_TYPE_UINT32, &(uint32_t){ (uint32_t)(is >> half * 32u) });
        (void)dbus_message_iter_close_container(out, &all);
    } else if (!strcmp(name, "GetChildAtIndex")) {
        int32_t at;
        if (!bus_takes(in, DBUS_TYPE_INT32, &at)) return false;
        a11y_add_place(out, inside(on, at));
    } else if (!strcmp(name, "GetChildren")) {
        (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "(so)", &all);
        const uint32_t count = count_inside(on);
        if (!on->w) for (uint32_t i = 0; i < count; i++) a11y_add_place(&all, inside(on, (int32_t)i));
        uint32_t nodes = 0u;
        const TreeNode **in_it = on->w ? tree_inside(on->w->tree, on->n, &nodes) : NULL;
        for (uint32_t i = 0; i < nodes; i++) a11y_add_place(&all, (Place){ AT_NODE, on->at.host, in_it[i]->is.id });
        free(in_it);
        (void)dbus_message_iter_close_container(out, &all);
    } else if (!strcmp(name, "GetIndexInParent")) bus_puti(out, index_of(on));
    else if (!strcmp(name, "GetAttributes")) put_notes(on->n, out);
    else if (!strcmp(name, "GetRelationSet")) {
        (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "(ua(so))", &all);
        (void)dbus_message_iter_close_container(out, &all);
    } else if (!strcmp(name, "GetApplication")) a11y_add_place(out, (Place){ .is = AT_APP });
    else if (!strcmp(name, "GetInterfaces")) put_interfaces(on, out);
    else return false;
    return true;
}
static bool application_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    (void)on;
    (void)in;
    if (strcmp(name, "GetLocale")) return false;
    const char *is = setlocale(LC_MESSAGES, NULL);
    bus_puts(out, is ? is : "C");
    return true;
}
static bool takes_from(DBusMessageIter *in, A11yFrom *from) {
    uint32_t n;
    if (!bus_takes(in, DBUS_TYPE_UINT32, &n)) return false;
    *from = n <= FROM_PARENT ? (A11yFrom)n : FROM_SCREEN;
    return true;
}
static bool component_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    enum { LAYER_WIDGET = 3, LAYER_WINDOW = 7 };
    const TreeBox b = box_of(on);
    A11yFrom from;
    DBusMessageIter four;
    if (!strcmp(name, "Contains") || !strcmp(name, "GetAccessibleAtPoint")) {
        int32_t x_at, y_at;
        if (!bus_takes(in, DBUS_TYPE_INT32, &x_at) || !bus_takes(in, DBUS_TYPE_INT32, &y_at) || !takes_from(in, &from)) return false;
        float x = (float)x_at, y = (float)y_at;
        a11y_point(on->w, &x, &y, from, around(on));
        const bool in_it = x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
        if (*name == 'C') { bus_putb(out, in_it); return true; }
        const TreeNode *hit = in_it ? tree_at(on->w->tree, on->n, x, y) : NULL;
        a11y_add_place(out, hit ? (Place){ AT_NODE, on->at.host, hit->is.id } : in_it ? on->at : (Place){ 0 });
    } else if (!strcmp(name, "GetExtents")) {
        if (!takes_from(in, &from)) return false;
        const A11yBox is = a11y_box(on->w, b, from, around(on));
        (void)dbus_message_iter_open_container(out, DBUS_TYPE_STRUCT, NULL, &four);
        for (uint32_t i = 0; i < 4u; i++) bus_puti(&four, (const int32_t[]){ is.x, is.y, is.w, is.h }[i]);
        (void)dbus_message_iter_close_container(out, &four);
    } else if (!strcmp(name, "GetPosition")) {
        if (!takes_from(in, &from)) return false;
        const A11yBox is = a11y_box(on->w, b, from, around(on));
        bus_puti(out, is.x);
        bus_puti(out, is.y);
    } else if (!strcmp(name, "GetSize")) {
        const A11yBox is = a11y_box(on->w, b, FROM_WINDOW, NULL);
        bus_puti(out, is.w);
        bus_puti(out, is.h);
    } else if (!strcmp(name, "GetLayer")) (void)dbus_message_iter_append_basic(out, DBUS_TYPE_UINT32, &(uint32_t){ on->n ? LAYER_WIDGET : LAYER_WINDOW });
    else if (!strcmp(name, "GetMDIZOrder")) (void)dbus_message_iter_append_basic(out, DBUS_TYPE_INT16, &(int16_t){ 0 });
    else if (!strcmp(name, "GetAlpha")) bus_putd(out, 1.0);
    else if (!strcmp(name, "GrabFocus")) {
        const bool can = on->n && a11y_states(on->n) & STATE(FOCUSABLE);
        if (can) a11y_act(on->w, on->n, UI_A11Y_ACT_FOCUS);
        bus_putb(out, can);
    } else if (!strncmp(name, "ScrollTo", 8u)) {
        // The reader's cursor got there. The app says how far its list goes along, and draws what comes next.
        if (on->n) a11y_act(on->w, on->n, UI_A11Y_ACT_VOICE);
        bus_putb(out, on->n != NULL);
    } else if (!strncmp(name, "Set", 3u)) bus_putb(out, false); // The app places everything itself.
    else return false;
    return true;
}
static bool text_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) { return a11y_text_call(on->w, on->n, name, in, out); }
static bool edit_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) { return a11y_edit_call(on->w, on->n, name, in, out); }

// What a reader can ask, by interface, and who has it.
static const struct {
    const char *name;
    Has has;
    bool (*call)(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out); // Or NULL when it only has properties.
} interfaces[] = {
    { A11Y "Accessible", is_any, accessible_call }, { A11Y "Application", is_app, application_call }, { A11Y "Component", is_seen, component_call },
    { A11Y "Action", is_active, action_call }, { A11Y "Value", is_range, NULL }, { A11Y "Selection", is_list, selection_call },
    { A11Y "Text", is_text, text_call }, { A11Y "EditableText", is_edited, edit_call },
};
enum { INTERFACE_COUNT = sizeof interfaces / sizeof *interfaces };
static void put_interfaces(const Asked *on, DBusMessageIter *out) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "s", &all);
    for (size_t i = 0; i < INTERFACE_COUNT; i++) if (interfaces[i].has(on)) bus_puts(&all, interfaces[i].name);
    (void)dbus_message_iter_close_container(out, &all);
}

// ---- Properties

static void put_name(const Asked *on, DBusMessageIter *to) {
    const char *title = on->w && on->w->title ? on->w->title : "";
    bus_puts(to, on->n ? a11y_name(on->n) : on->w ? title : strrchr(APP_ID, '.') + 1);
}
static void put_description(const Asked *on, DBusMessageIter *to) {
    char *is = on->n ? a11y_description(on->n) : NULL;
    bus_puts(to, is ? is : "");
    free(is);
}
static void put_help(const Asked *on, DBusMessageIter *to) { bus_puts(to, on->n && on->n->help ? on->n->help : ""); }
static void put_parent(const Asked *on, DBusMessageIter *to) {
    const TreeNode *a = around(on);
    if (!on->w) a11y_add_around(to);
    else a11y_add_place(to, a ? (Place){ AT_NODE, on->at.host, a->is.id } : on->n ? (Place){ .is = AT_WINDOW, .host = on->at.host } : (Place){ .is = AT_APP });
}
static void put_count(const Asked *on, DBusMessageIter *to) { bus_puti(to, (int32_t)count_inside(on)); }
static void put_locale(const Asked *on, DBusMessageIter *to) { (void)application_call(on, "GetLocale", NULL, to); }
static void put_path(const Asked *on, DBusMessageIter *to) {
    char path[A11Y_PATH];
    a11y_path(on->at, path);
    bus_puts(to, strrchr(path, '/') + 1);
}
static void put_toolkit(const Asked *on, DBusMessageIter *to) { (void)on; bus_puts(to, "Blood"); }
static void put_nothing(const Asked *on, DBusMessageIter *to) { (void)on; bus_puts(to, ""); }
static void put_protocol(const Asked *on, DBusMessageIter *to) { (void)on; bus_puts(to, "2.1"); }
static void put_id(const Asked *on, DBusMessageIter *to) { (void)on; bus_puti(to, 0); }
static void put_actions(const Asked *on, DBusMessageIter *to) { bus_puti(to, (int32_t)actions_of(on).count); }
// Of a splitter only the place is known.
static double most(const Asked *on) { return on->n->is.role == UI_A11Y_ROLE_SPLITTER ? 0.0 : 100.0; }
static void put_least(const Asked *on, DBusMessageIter *to) { (void)on; bus_putd(to, 0.0); }
static void put_most(const Asked *on, DBusMessageIter *to) { bus_putd(to, most(on)); }
static void put_number(const Asked *on, DBusMessageIter *to) { bus_putd(to, a11y_number(on->n)); }
static void put_selected(const Asked *on, DBusMessageIter *to) {
    int32_t count;
    (void)selected(on, -1, &count);
    bus_puti(to, count);
}
static void put_letters(const Asked *on, DBusMessageIter *to) { bus_puti(to, a11y_letters(a11y_text(on->n), strlen(a11y_text(on->n)))); }
static void put_caret(const Asked *on, DBusMessageIter *to) { bus_puti(to, a11y_is_editor(on->w, on->n) ? a11y_caret(on->w, on->n).caret : 0); }

static const struct {
    const char *interface, *name, *type;
    void (*put)(const Asked *on, DBusMessageIter *to);
} properties[] = {
    { A11Y "Accessible", "Name", "s", put_name }, { A11Y "Accessible", "Description", "s", put_description }, { A11Y "Accessible", "Parent", "(so)", put_parent },
    { A11Y "Accessible", "ChildCount", "i", put_count }, { A11Y "Accessible", "Locale", "s", put_locale }, { A11Y "Accessible", "AccessibleId", "s", put_path },
    { A11Y "Accessible", "HelpText", "s", put_help },
    { A11Y "Application", "ToolkitName", "s", put_toolkit }, { A11Y "Application", "Version", "s", put_nothing }, { A11Y "Application", "AtspiVersion", "s", put_protocol },
    { A11Y "Application", "Id", "i", put_id },
    { A11Y "Action", "NActions", "i", put_actions },
    { A11Y "Value", "MinimumValue", "d", put_least }, { A11Y "Value", "MaximumValue", "d", put_most }, { A11Y "Value", "MinimumIncrement", "d", put_least },
    { A11Y "Value", "CurrentValue", "d", put_number }, { A11Y "Value", "Text", "s", put_nothing },
    { A11Y "Selection", "NSelectedChildren", "i", put_selected },
    { A11Y "Text", "CharacterCount", "i", put_letters }, { A11Y "Text", "CaretOffset", "i", put_caret },
};
static void put_variant(const Asked *on, size_t property, DBusMessageIter *to) {
    DBusMessageIter box;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_VARIANT, properties[property].type, &box);
    properties[property].put(on, &box);
    (void)dbus_message_iter_close_container(to, &box);
}
static bool has_interface(const Asked *on, const char *name) {
    for (size_t i = 0; i < INTERFACE_COUNT; i++) if (!strcmp(interfaces[i].name, name)) return interfaces[i].has(on);
    return false;
}
static bool properties_call(const Asked *on, const char *name, DBusMessageIter *in, DBusMessageIter *out) {
    enum { PROPERTY_COUNT = sizeof properties / sizeof *properties };
    const char *interface, *property;
    if (!bus_takes(in, DBUS_TYPE_STRING, &interface) || !has_interface(on, interface)) return false;
    if (!strcmp(name, "GetAll")) {
        DBusMessageIter all, pair;
        (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "{sv}", &all);
        for (size_t i = 0; i < PROPERTY_COUNT; i++) {
            if (strcmp(properties[i].interface, interface)) continue;
            (void)dbus_message_iter_open_container(&all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
            bus_puts(&pair, properties[i].name);
            put_variant(on, i, &pair);
            (void)dbus_message_iter_close_container(&all, &pair);
        }
        return dbus_message_iter_close_container(out, &all);
    }
    if (!bus_takes(in, DBUS_TYPE_STRING, &property)) return false;
    if (!strcmp(name, "Set")) {
        double want;
        // The registry numbers the apps, and nobody asks for the number.
        if (!strcmp(property, "Id")) return true;
        if (strcmp(property, "CurrentValue") || !bus_fraction(*in, &want) || tree_is(on->n, UI_A11Y_FLAG_DISABLED) || on->n->is.role == UI_A11Y_ROLE_PROGRESS) return false;
        // The app only knows steps, as with the arrow keys.
        if (want != a11y_number(on->n)) a11y_act(on->w, on->n, want > a11y_number(on->n) ? UI_A11Y_ACT_MORE : UI_A11Y_ACT_LESS);
        return true;
    }
    for (size_t i = 0; !strcmp(name, "Get") && i < PROPERTY_COUNT; i++) {
        if (strcmp(properties[i].interface, interface) || strcmp(properties[i].name, property)) continue;
        put_variant(on, i, out);
        return true;
    }
    return false;
}

// ---- Calls

static Place place_of(const char *path) {
    static const char under[] = "/org/a11y/atspi/accessible/";
    if (!path || strncmp(path, under, sizeof under - 1u)) return (Place){ 0 };
    if (!strcmp(path, A11Y_ROOT)) return (Place){ .is = AT_APP };
    char *end;
    Place p = { .is = AT_WINDOW };
    p.host = strtoull(path + sizeof under - 1u, &end, 16);
    if (*end == '/') {
        p.is = AT_NODE;
        p.id = strtoull(end + 1, &end, 16);
    }
    return *end ? (Place){ 0 } : p;
}
static bool answer(const Asked *on, DBusMessage *call, DBusMessageIter *out) {
    const char *interface = dbus_message_get_interface(call), *name = dbus_message_get_member(call);
    DBusMessageIter in;
    (void)dbus_message_iter_init(call, &in);
    if (!interface) return false;
    if (!strcmp(interface, DBUS_INTERFACE_PROPERTIES)) return properties_call(on, name, &in, out);
    for (size_t i = 0; i < INTERFACE_COUNT; i++) {
        if (!strcmp(interfaces[i].name, interface)) return interfaces[i].call && interfaces[i].has(on) && interfaces[i].call(on, name, &in, out);
    }
    return false;
}
// A reader may copy everything at once from here. It asks about the rest one by one, and there is less of it.
static DBusMessage *cache_of(DBusMessage *call) {
    DBusMessage *reply = dbus_message_is_method_call(call, A11Y "Cache", "GetItems") ? dbus_message_new_method_return(call) : NULL;
    DBusMessageIter out, all;
    if (!reply) return NULL;
    dbus_message_iter_init_append(reply, &out);
    (void)dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "((so)(so)(so)iiassusau)", &all);
    (void)dbus_message_iter_close_container(&out, &all);
    return reply;
}
DBusMessage *a11y_answer(DBusMessage *call) {
    if (dbus_message_has_path(call, "/org/a11y/atspi/cache")) return cache_of(call);
    Asked on = { .at = place_of(dbus_message_get_path(call)) };
    if (on.at.is == AT_NOTHING) return NULL;
    BORROW(w, on.at.host);
    on.w = w && w->tree ? w : NULL;
    on.n = on.w && on.at.is == AT_NODE ? tree_find(on.w->tree, on.at.id) : NULL;
    if ((on.at.is != AT_APP && !on.w) || (on.at.is == AT_NODE && !on.n)) return dbus_message_new_error(call, DBUS_ERROR_UNKNOWN_OBJECT, "It is gone.");
    DBusMessage *reply = dbus_message_new_method_return(call);
    DBusMessageIter out;
    if (!reply) return NULL;
    dbus_message_iter_init_append(reply, &out);
    if (answer(&on, call, &out)) return reply;
    dbus_message_unref(reply);
    return NULL;
}

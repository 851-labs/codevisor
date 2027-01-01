// See tree.h.
#define _GNU_SOURCE
#include "tree.h"
#include <stdlib.h>
#include <string.h>

enum { DEEPEST = 512 }; // No app nests this deep. It ends a walk in a tree with a circle.

// ---- Finding

static uint32_t slot_of(const Tree *t, uint64_t id) {
    uint32_t at = (uint32_t)(id * 0x9E3779B97F4A7C15uLL >> 32) & (t->slot_count - 1u);
    while (t->slots[at] != TREE_NONE && t->nodes[t->slots[at]].is.id != id) at = (at + 1u) & (t->slot_count - 1u);
    return at;
}
TreeNode *tree_find(const Tree *t, uint64_t id) {
    if (!t->slot_count || !id) return NULL;
    const uint32_t at = t->slots[slot_of(t, id)];
    return at == TREE_NONE ? NULL : &t->nodes[at];
}
static bool index_nodes(Tree *t) {
    uint32_t want = 64u;
    while (want < t->count * 2u) want *= 2u;
    if (want > t->slot_count) {
        uint32_t *grown = realloc(t->slots, want * sizeof *grown);
        if (!grown) return false;
        t->slots = grown;
        t->slot_count = want;
    }
    memset(t->slots, 0xFF, t->slot_count * sizeof *t->slots);
    for (uint32_t i = 0; i < t->count; i++) t->slots[slot_of(t, t->nodes[i].is.id)] = i;
    return true;
}
static void link_nodes(Tree *t) {
    uint32_t last[2] = { TREE_NONE, TREE_NONE };
    uint32_t *ends = malloc((t->count + 1u) * sizeof *ends); // The last one in each.
    t->first = TREE_NONE;
    for (uint32_t i = 0; i < t->count; i++) {
        TreeNode *n = &t->nodes[i];
        const TreeNode *above = n->is.parent == n->is.id ? NULL : tree_find(t, n->is.parent);
        n->above = above ? (uint32_t)(above - t->nodes) : TREE_NONE;
        n->first = n->next = TREE_NONE;
        if (ends) ends[i] = TREE_NONE;
    }
    for (uint32_t i = 0; ends && i < t->count; i++) {
        uint32_t *end = t->nodes[i].above == TREE_NONE ? last : &ends[t->nodes[i].above];
        uint32_t *first = t->nodes[i].above == TREE_NONE ? &t->first : &t->nodes[t->nodes[i].above].first;
        *(*end == TREE_NONE ? first : &t->nodes[*end].next) = i;
        *end = i;
    }
    free(ends);
}

// ---- What a reader finds

bool tree_is_field(const TreeNode *n) {
    return n->is.role == UI_A11Y_ROLE_TEXT_FIELD || n->is.role == UI_A11Y_ROLE_SEARCH_FIELD || n->is.role == UI_A11Y_ROLE_SECRET_FIELD || n->is.role == UI_A11Y_ROLE_TEXT_AREA;
}
static bool same(const char *a, const char *b) { return a == b || (a && b && !strcmp(a, b)); }
static bool repeats_control(const Tree *t, const TreeNode *n) {
    if (n->is.role != UI_A11Y_ROLE_LABEL || n->value || !n->label) return false;
    uint32_t steps = 0u;
    for (uint32_t i = n->above; i != TREE_NONE && steps++ < DEEPEST; i = t->nodes[i].above) {
        const TreeNode *a = &t->nodes[i];
        if (a->is.role == UI_A11Y_ROLE_GROUP) continue;
        const bool says = a->is.role == UI_A11Y_ROLE_BUTTON || a->is.role == UI_A11Y_ROLE_POP_UP || a->is.role == UI_A11Y_ROLE_LINK || a->is.role == UI_A11Y_ROLE_DISCLOSURE;
        return says && (same(a->label, n->label) || same(a->value, n->label));
    }
    return false;
}
bool tree_speaks(const Tree *t, const TreeNode *n) {
    if (repeats_control(t, n)) return false;
    if (n->is.role != UI_A11Y_ROLE_GROUP && n->is.role != UI_A11Y_ROLE_LABEL) return true;
    return n->label || n->value || tree_is(n, UI_A11Y_FLAG_HAS_MENU | UI_A11Y_FLAG_MENU_BUTTON) || t->focus == n->is.id;
}
typedef struct { const TreeNode **all; uint32_t count, room; } Found;
static void gather(const Tree *t, uint32_t from, Found *f, uint32_t depth) {
    for (uint32_t i = from; i != TREE_NONE && depth < DEEPEST; i = t->nodes[i].next) {
        const TreeNode *n = &t->nodes[i];
        if (!tree_speaks(t, n)) { gather(t, n->first, f, depth + 1u); continue; }
        if (f->count == f->room) {
            const uint32_t room = f->room ? f->room * 2u : 16u;
            const TreeNode **grown = realloc(f->all, room * sizeof *grown);
            if (!grown) return;
            f->all = grown;
            f->room = room;
        }
        f->all[f->count++] = n;
    }
}
const TreeNode **tree_inside(const Tree *t, const TreeNode *n, uint32_t *count) {
    Found f = { 0 };
    gather(t, n ? n->first : t->first, &f, 0u);
    *count = f.count;
    return f.all;
}
const TreeNode *tree_around(const Tree *t, const TreeNode *n) {
    uint32_t steps = 0u;
    for (uint32_t i = n->above; i != TREE_NONE && steps++ < DEEPEST; i = t->nodes[i].above) if (tree_speaks(t, &t->nodes[i])) return &t->nodes[i];
    return NULL;
}
TreeBox tree_box(const Tree *t, const TreeNode *n) {
    TreeBox b = { n->is.x, n->is.y, n->is.w, n->is.h };
    uint32_t steps = 0u;
    for (uint32_t i = n->above; i != TREE_NONE && steps++ < DEEPEST; i = t->nodes[i].above) {
        b.x += t->nodes[i].is.x;
        b.y += t->nodes[i].is.y;
    }
    return b;
}
const TreeNode *tree_at(const Tree *t, const TreeNode *in, float x, float y) {
    uint32_t count;
    const TreeNode **all = tree_inside(t, in, &count), *hit = NULL;
    // What is drawn last lies on top.
    for (uint32_t i = count; i-- > 0u && !hit;) {
        const TreeBox b = tree_box(t, all[i]);
        if (x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h) hit = all[i];
    }
    free(all);
    const TreeNode *deeper = hit ? tree_at(t, hit, x, y) : NULL;
    return deeper ? deeper : hit;
}

// ---- News

static void forget_words(TreeNode *n) {
    free(n->label);
    free(n->hint);
    free(n->help);
    free(n->value);
    n->label = n->hint = n->help = n->value = NULL;
}
static char *words(const uint8_t *at, size_t len) {
    // D-Bus ends a connection that sends anything else.
    const uint8_t *zero = memchr(at, 0, len);
    if (zero) len = (size_t)(zero - at);
    len = ui_utf8_clamp(at, len, len);
    return len ? strndup((const char *)at, len) : NULL;
}
static TreeNode node_of(const A11yNode *n, const TreeNews *news) {
    TreeNode out = { .is = *n, .above = TREE_NONE, .first = TREE_NONE, .next = TREE_NONE };
    const bool labelled = n->label_len && (uint64_t)n->label_at + n->label_len <= news->text_len;
    if (labelled) {
        // `View.describe_help` puts the help after the name, and a field its hint on a second line.
        const uint8_t *at = news->text + n->label_at, *help = memchr(at, 0x1F, n->label_len);
        size_t len = help ? (size_t)(help - at) : n->label_len;
        if (help) out.help = words(help + 1, n->label_len - len - 1u);
        const uint8_t *line = tree_is_field(&out) ? memchr(at, '\n', len) : NULL;
        if (line) out.hint = words(line + 1, len - (size_t)(line - at) - 1u);
        out.label = words(at, line ? (size_t)(line - at) : len);
    }
    if (n->value_len && (uint64_t)n->value_at + n->value_len <= news->text_len) out.value = words(news->text + n->value_at, n->value_len);
    return out;
}

// Where a reader found each node before, and where it finds it now.
typedef struct { uint64_t id, parent; uint32_t place; } Spot;
static void note_spots(const Tree *t, const TreeNode *in, Spot *spots, uint32_t *count, uint32_t depth) {
    uint32_t n;
    const TreeNode **all = depth < DEEPEST ? tree_inside(t, in, &n) : (n = 0u, NULL);
    for (uint32_t i = 0; i < n && *count < t->count; i++) {
        spots[(*count)++] = (Spot){ .id = all[i]->is.id, .parent = in ? in->is.id : 0u, .place = i };
        note_spots(t, all[i], spots, count, depth + 1u);
    }
    free(all);
}
static int by_id(const void *a, const void *b) {
    const uint64_t x = ((const Spot *)a)->id, y = ((const Spot *)b)->id;
    return x < y ? -1 : x > y;
}
typedef struct { Spot *all; uint32_t count; } Spots;
static Spots spots_of(const Tree *t) {
    Spots s = { .all = malloc((t->count + 1u) * sizeof *s.all) };
    if (s.all) note_spots(t, NULL, s.all, &s.count, 0u);
    return s;
}
static const Spot *spot_in(const Spots *sorted, uint64_t id) { return bsearch(&(Spot){ .id = id }, sorted->all, sorted->count, sizeof(Spot), by_id); }
// Only the topmost one of what came or went together is told, because all in it goes with it.
static void tell_moves(const Spots *from, const Spots *to, void *context, void (*tell)(void *, uint64_t, uint32_t, uint64_t)) {
    Spots sorted = { .all = malloc((to->count + 1u) * sizeof(Spot)), .count = to->count };
    if (!sorted.all) return;
    memcpy(sorted.all, to->all, to->count * sizeof(Spot));
    qsort(sorted.all, sorted.count, sizeof(Spot), by_id);
    for (uint32_t i = 0; i < from->count; i++) {
        const Spot *s = &from->all[i], *is = spot_in(&sorted, s->id);
        if (is && is->parent == s->parent) continue;
        const bool with_parent = s->parent && !spot_in(&sorted, s->parent);
        if (!with_parent) tell(context, s->parent, s->place, s->id);
    }
    free(sorted.all);
}

// Puts new nodes before the next one that was there already and came along, and the last of them at the end. Those that
// came along and were there keep their places among them, in the order in which they came.
static bool arrange(Tree *t, TreeNode *fresh, uint32_t fresh_count) {
    TreeNode *out = malloc((t->count + fresh_count + 1u) * sizeof *out);
    uint32_t *moved = malloc((fresh_count + 1u) * sizeof *moved), moved_count = 0u;
    if (!out || !moved) {
        free(out);
        free(moved);
        return false;
    }
    enum { KEPT = 0u, CAME_ALONG = 1u };
    uint8_t *along = calloc(t->count + 1u, 1u);
    for (uint32_t i = 0; i < fresh_count; i++) {
        const TreeNode *old = tree_find(t, fresh[i].is.id);
        if (!old || !along || along[old - t->nodes] == CAME_ALONG) continue;
        along[old - t->nodes] = CAME_ALONG;
        moved[moved_count++] = i;
    }
    uint32_t n = 0u, next = 0u, from = 0u;
    for (uint32_t i = 0; i < t->count; i++) {
        if (!along || along[i] == KEPT) { out[n++] = t->nodes[i]; continue; }
        const uint32_t at = moved[next++];
        for (; from < at; from++) if (!tree_find(t, fresh[from].is.id)) out[n++] = fresh[from];
        forget_words(tree_find(t, fresh[at].is.id));
        out[n++] = fresh[at];
        from = at + 1u;
    }
    for (; from < fresh_count; from++) if (!tree_find(t, fresh[from].is.id)) out[n++] = fresh[from];
    free(moved);
    free(along);
    free(t->nodes);
    t->nodes = out;
    t->room = t->count + fresh_count + 1u;
    t->count = n;
    return true;
}
static void drop_removed(Tree *t, const TreeNews *news) {
    for (uint64_t i = 0; i < news->removed_count; i++) {
        TreeNode *n = tree_find(t, news->removed[i]);
        if (!n) continue;
        if (t->focus == n->is.id) t->focus = 0u;
        forget_words(n);
        n->is.parent = n->is.id; // Nothing else has itself around it.
    }
    uint32_t kept = 0u;
    for (uint32_t i = 0; i < t->count; i++) if (t->nodes[i].is.parent != t->nodes[i].is.id) t->nodes[kept++] = t->nodes[i];
    t->count = kept;
}

static TreeNode copy_of(const TreeNode *n) {
    TreeNode c = *n;
    char **const all[] = { &c.label, &c.hint, &c.help, &c.value };
    for (size_t i = 0; i < 4u; i++) if (*all[i]) *all[i] = strdup(*all[i]);
    return c;
}
void tree_take(Tree *t, const TreeNews *news, const TreeListener *listener) {
    TreeNode *fresh = calloc(news->count + 1u, sizeof *fresh), *old = listener ? calloc(news->count + 1u, sizeof *old) : NULL;
    if (!fresh || (listener && !old)) {
        free(fresh);
        free(old);
        return;
    }
    const Spots was = listener ? spots_of(t) : (Spots){ 0 };
    uint32_t count = 0u, old_count = 0u;
    for (uint64_t i = 0; i < news->count; i++) {
        if (!news->nodes[i].id || news->nodes[i].id == news->nodes[i].parent) continue;
        const TreeNode *before = listener ? tree_find(t, news->nodes[i].id) : NULL;
        if (before) old[old_count++] = copy_of(before);
        fresh[count++] = node_of(&news->nodes[i], news);
    }
    if (news->removed_count) {
        drop_removed(t, news);
        (void)index_nodes(t);
    }
    if (!arrange(t, fresh, count)) for (uint32_t i = 0; i < count; i++) forget_words(&fresh[i]);
    free(fresh);
    if (!index_nodes(t)) t->count = 0u;
    link_nodes(t);
    if (news->focus_is == FOCUS_MOVES) t->focus = tree_find(t, news->focus) ? news->focus : 0u;
    if (listener) {
        const Spots is = spots_of(t);
        tell_moves(&was, &is, listener->context, listener->gone);
        tell_moves(&is, &was, listener->context, listener->came);
        for (uint32_t i = 0; i < old_count; i++) {
            const TreeNode *now = tree_find(t, old[i].is.id);
            if (now && tree_speaks(t, now)) listener->changed(listener->context, &old[i], now);
            forget_words(&old[i]);
        }
        free(is.all);
    }
    free(was.all);
    free(old);
}
void tree_free(Tree *t) {
    for (uint32_t i = 0; i < t->count; i++) forget_words(&t->nodes[i]);
    free(t->nodes);
    free(t->slots);
    *t = (Tree){ 0 };
}

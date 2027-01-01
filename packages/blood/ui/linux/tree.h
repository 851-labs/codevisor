// What a window shows, for screen readers: the app sends only what changed (../a11y.blood), and this keeps the whole.
#pragma once
#include "host.h"

#define TREE_NONE UINT32_MAX

typedef struct {
    A11yNode is; // Its places in the text that came with it are gone.
    char *label, *hint, *help, *value; // None is NULL. The hint stands in a field while it is empty.
    uint32_t above, first, next; // Indices into Tree.nodes, or TREE_NONE.
} TreeNode;
typedef struct Tree {
    TreeNode *nodes; // Each after the ones above it, and side by side as they are read.
    uint32_t count, room;
    uint32_t *slots; // By their id.
    uint32_t slot_count, first;
    uint64_t focus; // Or 0.
} Tree;

typedef struct {
    const A11yNode *nodes;
    uint64_t count;
    const uint64_t *removed;
    uint64_t removed_count;
    const uint8_t *text;
    uint64_t text_len;
    enum { FOCUS_STAYS, FOCUS_MOVES } focus_is;
    uint64_t focus; // FOCUS_MOVES: to this node, or to none with 0.
} TreeNews;
// What changed for a reader, in this order: it hears what is gone before it hears what came.
typedef struct TreeListener {
    void *context;
    void (*gone)(void *context, uint64_t parent, uint32_t place, uint64_t id);
    void (*came)(void *context, uint64_t parent, uint32_t place, uint64_t id);
    void (*changed)(void *context, const TreeNode *before, const TreeNode *now);
} TreeListener;
// Without a listener nobody reads the window now.
void tree_take(Tree *t, const TreeNews *news, const TreeListener *listener);
void tree_free(Tree *t);

TreeNode *tree_find(const Tree *t, uint64_t id); // Or NULL.
// A box that only lays things out isn't there for a reader, nor is text that the control around it says already. What is
// in them is in what is around them.
bool tree_speaks(const Tree *t, const TreeNode *n);
// What a reader finds in `n`, or in the window with NULL. The caller frees it.
const TreeNode **tree_inside(const Tree *t, const TreeNode *n, uint32_t *count);
const TreeNode *tree_around(const Tree *t, const TreeNode *n); // NULL for the window.
// In points of the app, from the corner of the window.
typedef struct { float x, y, w, h; } TreeBox;
TreeBox tree_box(const Tree *t, const TreeNode *n);
const TreeNode *tree_at(const Tree *t, const TreeNode *in, float x, float y); // The innermost one there, or NULL.

static inline bool tree_is(const TreeNode *n, uint8_t flag) { return n->is.flags & flag; }
bool tree_is_field(const TreeNode *n); // Something to type in.

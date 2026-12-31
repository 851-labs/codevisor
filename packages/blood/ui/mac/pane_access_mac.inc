// What VoiceOver knows of the apps in the panes of a window. Included by shell_mac.m.
//
// macOS lets a process answer for the window of another only through private API. So an app in a pane sends what changed
// in its tree, and the window has a copy of it, inside an element with the name of the app. What VoiceOver does there goes
// back as events. Only the pane with the keyboard has a focus and is heard.

enum { ACCESS_FOCUS = 1u, ACCESS_RESTART = 2u, ACCESS_BYTES = 16 * 1024 * 1024 };
// What an app shows at once is a small part of this. Each is an object in the window's process.
enum { ACCESS_NODES = 50000 };

// Before the nodes, the ids of those that are gone, and the text.
typedef struct AccessHead {
    uint32_t nodes, removed, text, flags;
    uint64_t focus, spare;
} AccessHead;
_Static_assert(sizeof(AccessHead) == 32, "AccessHead must have no padding");

// ---- The app's end

static bool g_access_restart;  // The next update begins a new tree.
static bool g_access_behind;   // The window had no room for one.

// 0 when the window has no room, and then the app sends it again with what changes until then.
static uint64_t guest_access(MacShell *s, const UiA11yNode *nodes, uint64_t node_count, const uint64_t *removed, uint64_t removed_count,
                             const uint8_t *text, uint64_t text_len, uint64_t focus, bool focus_changed) {
    if ((node_count && !nodes) || (removed_count && !removed) || (text_len && !text)) return 0uLL;
    if (node_count > ACCESS_BYTES || removed_count > ACCESS_BYTES || text_len > ACCESS_BYTES) return 0uLL;
    AccessHead head = { .nodes = (uint32_t)node_count, .removed = (uint32_t)removed_count, .text = (uint32_t)text_len, .focus = focus };
    size_t node_bytes = (size_t)node_count * sizeof *nodes, removed_bytes = (size_t)removed_count * sizeof *removed;
    size_t size = sizeof head + node_bytes + removed_bytes + (size_t)text_len;
    if (size > ACCESS_BYTES) return 0uLL;
    pthread_mutex_lock(&s->a11y_mu);
    head.flags = (focus_changed ? ACCESS_FOCUS : 0u) | (g_access_restart ? ACCESS_RESTART : 0u);
    bool sent = false;
    @autoreleasepool {
        NSMutableData *all = [NSMutableData dataWithCapacity:size];
        [all appendBytes:&head length:sizeof head];
        if (node_bytes) [all appendBytes:nodes length:node_bytes];
        if (removed_bytes) [all appendBytes:removed length:removed_bytes];
        if (text_len) [all appendBytes:text length:(NSUInteger)text_len];
        PaneSays says = { .kind = PANE_ACCESS };
        sent = size <= PANE_BYTES ? pane_send(g_guest.to_window, says, all.bytes, size, MACH_PORT_NULL, 0u) : blob_send(g_guest.to_window, says, all, 0u);
    }
    if (sent) g_access_restart = false;
    else g_access_behind = true;
    pthread_mutex_unlock(&s->a11y_mu);
    return sent;
}

static void guest_access_restart(MacShell *s) {
    pthread_mutex_lock(&s->a11y_mu);
    g_access_restart = true;
    pthread_mutex_unlock(&s->a11y_mu);
}

// The window reads again. A frame sends what is left.
static void guest_access_flush(MacShell *s) {
    pthread_mutex_lock(&s->a11y_mu);
    bool behind = g_access_behind;
    g_access_behind = false;
    pthread_mutex_unlock(&s->a11y_mu);
    if (behind) guest_repaint(s);
}

static uint64_t guest_announce(MacShell *s, const uint8_t *text, uint64_t len, bool polite) {
    (void)s;
    size_t n = ui_utf8_clamp(text, (size_t)len, PANE_BYTES);
    return pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_ANNOUNCE, .a = polite }, text, n, MACH_PORT_NULL, 0u);
}

// ---- The window's end

static NSRect pane_view_rect(const MacShell *s, const Pane *p) {
    CGFloat zoom = s->ui_scale > 0.0f ? (CGFloat)s->ui_scale : 1.0;
    return NSMakeRect(p->x * zoom, p->y * zoom, p->w * zoom, p->h * zoom);
}

// The pane that has the keyboard, while its app runs.
static Pane *pane_with_keys(MacShell *s) {
    Pane *p = s->panes ? pane_of(s->panes->focused) : NULL;
    return p && !p->over ? p : NULL;
}

static UiMacA11y *access_with_keys(MacShell *s) {
    Pane *p = pane_with_keys(s);
    return p ? p->a11y : s->a11y;
}

static id access_focus(MacShell *s) {
    Pane *p = pane_with_keys(s);
    UiMacA11y *tree = p ? p->a11y : s->a11y;
    id el = tree ? (__bridge id)ui_mac_a11y_focused_element(tree) : nil;
    return el ? el : p ? p->group : nil;
}

// An app in a pane, around all that it shows.
@interface UiPaneGroup : NSAccessibilityElement
@property (nonatomic, assign) uint64_t pane;
@end

@implementation UiPaneGroup

- (BOOL)isAccessibilityElement { return YES; }
- (NSAccessibilityRole)accessibilityRole { return NSAccessibilityGroupRole; }
- (NSString *)accessibilityRoleDescription { return NSAccessibilityRoleDescription(NSAccessibilityGroupRole, nil); }
- (NSString *)accessibilityLabel {
    Pane *p = pane_of(self.pane);
    return p && p->title[0] ? @(p->title) : nil;
}
- (id)accessibilityParent {
    BORROW_SHELL(s, window_host(self.pane));
    return s ? s->metal_view : nil;
}
- (NSArray *)accessibilityChildren {
    Pane *p = pane_of(self.pane);
    NSArray *kids = p && p->a11y ? (__bridge NSArray *)ui_mac_a11y_root_children(p->a11y) : nil;
    return kids ? [kids copy] : @[];
}
- (NSRect)accessibilityFrame {
    Pane *p = pane_of(self.pane);
    BORROW_SHELL(s, window_host(self.pane));
    if (!p || !s || !s->window) return NSZeroRect;
    return [s->window convertRectToScreen:[s->metal_view convertRect:pane_view_rect(s, p) toView:nil]];
}
- (BOOL)isAccessibilityFocused {
    BORROW_SHELL(s, window_host(self.pane));
    return s && access_focus(s) == self;
}
- (id)accessibilityHitTest:(NSPoint)point {
    Pane *p = pane_of(self.pane);
    if (!p || !NSPointInRect(point, self.accessibilityFrame)) return nil;
    id hit = p->a11y ? (__bridge id)ui_mac_a11y_hit_test(p->a11y, (float)point.x, (float)point.y) : nil;
    return hit ?: self;
}

@end

static NSArray *panes_access_children(MacShell *s) {
    NSMutableArray *all = [NSMutableArray array];
    for (uint32_t i = 0; s->panes && i < PANES_MAX; i++) {
        if (g_panes[i] && g_panes[i]->shell == s->handle && g_panes[i]->shown && g_panes[i]->group) [all addObject:g_panes[i]->group];
    }
    return all;
}

static id panes_access_hit(MacShell *s, NSPoint point) {
    if (!s->panes || !s->window) return nil;
    NSPoint at = [s->metal_view convertPoint:[s->window convertPointFromScreen:point] fromView:nil];
    float zoom = s->ui_scale > 0.0f ? s->ui_scale : 1.0f;
    if (panes_own_at(s, (float)at.x / zoom, (float)at.y / zoom)) return nil;
    for (id group in panes_access_children(s)) {
        id hit = [group accessibilityHitTest:point];
        if (hit) return hit;
    }
    return nil;
}

// As a click there would, whatever VoiceOver does in a pane gives it the keyboard.
static void on_pane_access(void *ctx, uint32_t action, uint64_t node_id) {
    uint64_t handle = (uint64_t)(uintptr_t)ctx;
    Pane *p = pane_of(handle);
    BORROW_SHELL(s, p ? p->shell : 0uLL);
    if (!s || p->over || node_id == 0uLL) return;
    (void)blood_mac_pane_focus(p->shell, handle);
    HostEvent evs[2];
    int n = a11y_events(s, action, node_id, evs);
    for (int i = 0; i < n; i++) (void)pane_event(p, evs[i], NULL, 0);
}

static void pane_access_place(MacShell *s, Pane *p) {
    if (!p->a11y) return;
    NSRect r = pane_view_rect(s, p);
    ui_mac_a11y_set_ui_scale(p->a11y, s->ui_scale);
    ui_mac_a11y_place(p->a11y, (__bridge void *)p->group, (float)r.origin.x, (float)r.origin.y);
}

static void pane_access_moved(MacShell *s, Pane *p) {
    if (!p->a11y) return;
    pane_access_place(s, p);
    if (s->metal_view) NSAccessibilityPostNotification(s->metal_view, NSAccessibilityLayoutChangedNotification);
}

static void panes_access_scaled(MacShell *s) {
    for (uint32_t i = 0; s->panes && i < PANES_MAX; i++) if (g_panes[i] && g_panes[i]->shell == s->handle) pane_access_place(s, g_panes[i]);
}

// Another tree of the window has the keyboard now.
static void panes_access_focus(MacShell *s) {
    Pane *with = pane_with_keys(s);
    pthread_mutex_lock(&s->a11y_mu);
    if (s->a11y) ui_mac_a11y_set_away(s->a11y, with != NULL);
    pthread_mutex_unlock(&s->a11y_mu);
    for (uint32_t i = 0; i < PANES_MAX; i++) {
        if (g_panes[i] && g_panes[i]->shell == s->handle && g_panes[i]->a11y) ui_mac_a11y_set_away(g_panes[i]->a11y, g_panes[i] != with);
    }
    id now = access_focus(s) ?: s->metal_view;
    if (now) NSAccessibilityPostNotification(now, NSAccessibilityFocusedUIElementChangedNotification);
}

static void pane_access_end(Pane *p) {
    if (p->a11y) ui_mac_a11y_destroy(p->a11y);
    p->a11y = NULL;
    p->group = nil;
}

static bool pane_access_begin(MacShell *s, Pane *p) {
    if (p->a11y) return true;
    p->a11y = ui_mac_a11y_create(s->headless ? NULL : (__bridge void *)s->metal_view, on_pane_access, (void *)(uintptr_t)p->handle);
    if (!p->a11y) return false;
    if (!p->group) {
        UiPaneGroup *group = [[UiPaneGroup alloc] init];
        group.pane = p->handle;
        p->group = group;
    }
    ui_mac_a11y_set_away(p->a11y, pane_with_keys(s) != p);
    pane_access_place(s, p);
    return true;
}

static void pane_hear_access(MacShell *s, Pane *p, const PaneSays *says, const uint8_t *bytes, mach_port_t right) {
    if (says->kind == PANE_ANNOUNCE) {
        if (pane_with_keys(s) == p && pane_access_begin(s, p)) (void)ui_mac_a11y_announce(p->a11y, bytes, says->len, says->a != 0);
        return;
    }
    if (says->c > ACCESS_BYTES) return;
    NSData *all = says->len ? [NSData dataWithBytes:bytes length:says->len] : blob_read(says, right);
    AccessHead head;
    if (all.length < sizeof head) return;
    memcpy(&head, all.bytes, sizeof head);
    uint64_t node_bytes = (uint64_t)head.nodes * sizeof(UiA11yNode), removed_bytes = (uint64_t)head.removed * sizeof(uint64_t);
    if (head.nodes > ACCESS_NODES || sizeof head + node_bytes + removed_bytes + head.text != all.length) return;
    if ((head.flags & ACCESS_RESTART) && p->a11y) {
        ui_mac_a11y_destroy(p->a11y);
        p->a11y = NULL;
    }
    if (!pane_access_begin(s, p)) return;
    const uint8_t *at = (const uint8_t *)all.bytes + sizeof head;
    (void)ui_mac_a11y_update(p->a11y, (const UiA11yNode *)(const void *)at, head.nodes, (const uint64_t *)(const void *)(at + node_bytes), head.removed,
                             at + node_bytes + removed_bytes, head.text, head.focus, (head.flags & ACCESS_FOCUS) != 0u);
    if (ui_mac_a11y_count(p->a11y) > ACCESS_NODES) pane_access_end(p);
}

// Where windows of each kind were. AppKit keeps the frame in the app's preferences (NSWindow's frame autosave).
// Included at the end of shell_mac.m.

// The strip a person can take a window by.
#define PLACE_TITLE_BAR 28.0

// A saved frame, made valid for the displays there are now. `visible` has the frame of each without its menu
// bar and Dock, the main one first. A window that nobody could reach any more goes to the middle of that one.
static NSRect place_on_displays(NSRect saved, const NSRect *visible, size_t count) {
    if (count == 0u) return saved;
    size_t best = 0u;
    CGFloat most = 0.0;
    for (size_t i = 0u; i < count; i++) {
        NSRect part = NSIntersectionRect(saved, visible[i]);
        CGFloat area = part.size.width * part.size.height;
        if (area > most) { most = area; best = i; }
    }
    NSRect room = visible[best];
    CGFloat top = NSMaxY(saved);
    saved.size.width = MIN(saved.size.width, room.size.width);
    saved.size.height = MIN(saved.size.height, room.size.height);
    saved.origin.y = top - saved.size.height;
    NSRect bar = NSMakeRect(saved.origin.x, top - PLACE_TITLE_BAR, saved.size.width, PLACE_TITLE_BAR);
    if (mac_frame_intersects_visible_screens(bar, visible, count)) return saved;
    saved.origin.x = round(NSMidX(room) - saved.size.width / 2.0);
    saved.origin.y = round(NSMidY(room) - saved.size.height / 2.0);
    return saved;
}

uint64_t blood_ui_remember_place(uint64_t host, const uint8_t *name, uint64_t len) {
    BORROW_SHELL(s, host);
    // A replay always opens in the same place and leaves the person's alone.
    if (!s || s->headless || !s->window || s->is_overlay || !name || len == 0 || getenv("MISO_BACKGROUND")) return 0;
    @autoreleasepool {
        NSString *kind = [[NSString alloc] initWithBytes:name length:(NSUInteger)len encoding:NSUTF8StringEncoding];
        if (!kind) return 0;
        // The copies of ./b dev share one bundle id, and so these preferences. Each worktree has places of its own.
        NSString *worktree = [NSBundle.mainBundle objectForInfoDictionaryKey:@"MisoWorktree"];
        if (worktree) kind = [NSString stringWithFormat:@"%@ in %@", kind, worktree];
        NSWindow *win = s->window;
        NSSize own = win.frame.size;
        bool found = [win setFrameUsingName:kind];
        // Only one window at a time keeps the place of its kind. Another opens a step beside it.
        bool only = [win setFrameAutosaveName:kind];
        if (!found) return 0;
        NSRect want = win.frame;
        // Nobody resizes a panel but the app, so only its top left corner counts.
        if (s->is_panel) want = NSMakeRect(want.origin.x, NSMaxY(want) - own.height, own.width, own.height);
        if (!only) want = NSOffsetRect(want, PLACE_TITLE_BAR, -PLACE_TITLE_BAR);
        want.size.width = MAX(want.size.width, win.contentMinSize.width);
        want.size.height = MAX(want.size.height, win.contentMinSize.height);
        NSRect visible[16];
        size_t count = 0u;
        for (NSScreen *screen in NSScreen.screens) if (count < 16u) visible[count++] = screen.visibleFrame;
        want = place_on_displays(want, visible, count);
        [win setFrame:want display:NO];
        if (s->is_panel) {
            s->has_origin = true;
            s->win_x = (float)want.origin.x;
            s->win_y = (float)want.origin.y;
        }
        float sc = s->ui_scale > 0.0f ? s->ui_scale : 1.0f;
        uint32_t w = (uint32_t)lround(want.size.width / sc), h = (uint32_t)lround(want.size.height / sc);
        blood_ui_set_logical_size(host, w, h);
        return (uint64_t)w << 32 | h;
    }
}

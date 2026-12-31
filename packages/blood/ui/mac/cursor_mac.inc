// Which cursor the pointer has over our windows. The app says one shape per window, for what is under the pointer
// (routing/cursor.blood), and this file alone gives it to AppKit. A view that draws everything itself has no use for
// cursor rects: AppKit builds them when it likes, not under a pressed button, and never puts the arrow back by itself.
// So the shape is set at once, and again after everything where AppKit may have set another.

// The last cursor from here, to know it from one that a hosted view or the edge of the window has set since.
static NSCursor *g_cursor_ours;
static uint64_t g_cursor_host;
// A drag to other windows has badges of its own on the pointer.
static bool g_cursor_dragged_out;

static NSCursor *ns_cursor_for(uint32_t kind) {
    // The shapes for resizing are made anew for each caller.
    static NSCursor *made[UI_CURSOR_LAST + 1u];
    if (kind > UI_CURSOR_LAST) kind = UI_CURSOR_DEFAULT;
    if (made[kind]) return made[kind];
    NSCursor *c = NSCursor.arrowCursor;
    switch (kind) {
        case UI_CURSOR_POINTER:      c = NSCursor.pointingHandCursor; break;
        case UI_CURSOR_TEXT:         c = NSCursor.IBeamCursor; break;
        case UI_CURSOR_RESIZE_EW:    c = NSCursor.columnResizeCursor; break;
        case UI_CURSOR_RESIZE_NS:    c = NSCursor.rowResizeCursor; break;
        case UI_CURSOR_RESIZE_LEFT:  c = [NSCursor columnResizeCursorInDirections:NSHorizontalDirectionsLeft]; break;
        case UI_CURSOR_RESIZE_RIGHT: c = [NSCursor columnResizeCursorInDirections:NSHorizontalDirectionsRight]; break;
        case UI_CURSOR_RESIZE_UP:    c = [NSCursor rowResizeCursorInDirections:NSVerticalDirectionsUp]; break;
        case UI_CURSOR_RESIZE_DOWN:  c = [NSCursor rowResizeCursorInDirections:NSVerticalDirectionsDown]; break;
        default: break;
    }
    made[kind] = c;
    return c;
}

// Along the edges of a window that can be resized the frame of the window has its own cursors.
static bool cursor_on_frame(NSWindow *win, NSPoint at) {
    if (!(win.styleMask & NSWindowStyleMaskResizable) || (win.styleMask & NSWindowStyleMaskFullScreen)) return false;
    double w = win.frame.size.width, h = win.frame.size.height;
    double x = fmin(at.x, w - at.x), y = fmin(at.y, h - at.y);
    return fmin(x, y) < 4.0 || (x < 16.0 && y < 16.0);
}

// Where the pointer is now. A drag from inside keeps the cursor wherever it goes.
static void cursor_moved(MacShell *s, NSPoint in_window) {
    if (s->left_drag_owner == 1u && s->cursor_inside) return;
    s->cursor_inside = s->metal_view && s->left_drag_owner != 2u && !s->pointer_on_sibling
        && NSPointInRect([s->metal_view convertPoint:in_window fromView:nil], s->metal_view.bounds)
        && !cursor_on_frame(s->window, in_window);
}

// Puts the arrow back if the cursor is still the one that this window had set.
static void cursor_give_up(uint64_t host) {
    if (g_cursor_host != host) return;
    if (NSCursor.currentCursor == g_cursor_ours && g_cursor_ours != NSCursor.arrowCursor) [NSCursor.arrowCursor set];
    g_cursor_host = 0uLL;
    g_cursor_ours = nil;
}

// Sets the cursor of this window if it has a say now: it has the keyboard, the pointer is over its content or is held
// from there, and nothing of the system has the pointer.
static void cursor_apply(uint64_t host) {
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{ @autoreleasepool { cursor_apply(host); } });
        return;
    }
    watch_menu_tracking();
    NSCursor *want = nil;
    {
        BORROW_SHELL(s, host);
        NSWindow *win = s ? s->window : nil;
        if (!win || s->headless || !win.isKeyWindow || win.attachedSheet) return;
        if (menu_is_tracking() || g_cursor_dragged_out || s->in_live_resize) return;
        if (s->cursor_inside) want = ns_cursor_for(atomic_load_explicit(&s->cursor_kind, memory_order_acquire));
    }
    if (!want) {
        cursor_give_up(host);
        return;
    }
    g_cursor_host = host;
    g_cursor_ours = want;
    if (NSCursor.currentCursor != want) [want set];
}

static bool is_mouse_place(NSEventType t) {
    switch (t) {
        case NSEventTypeMouseMoved: case NSEventTypeLeftMouseDown: case NSEventTypeLeftMouseUp: case NSEventTypeLeftMouseDragged:
        case NSEventTypeMouseEntered: case NSEventTypeRightMouseUp: case NSEventTypeCursorUpdate: return true;
        default: return false;
    }
}

// After AppKit had an event of the mouse, which can set a cursor too.
static void cursor_follow(uint64_t host, NSEvent *e) {
    {
        BORROW_SHELL(s, host);
        if (!s || s->headless) return;
        cursor_moved(s, e.locationInWindow);
    }
    cursor_apply(host);
}

// The pointer went away, or the window lost the keyboard: from here on the cursor is somebody else's.
static void cursor_leave(uint64_t host) {
    {
        BORROW_SHELL(s, host);
        if (s) s->cursor_inside = false;
    }
    cursor_give_up(host);
}

// After a menu, a sheet, a drag or the like. AppKit tidies up at the end of the same turn, so this waits for the next.
static void cursor_apply_soon(void) {
    dispatch_async(dispatch_get_main_queue(), ^{ @autoreleasepool {
        uint64_t host = 0uLL;
        {
            MacShell *s __attribute__((cleanup(shell_borrow_cleanup))) = borrow_shell_for_nswindow(NSApp.keyWindow, &host);
            if (!s) return;
            cursor_moved(s, s->window.mouseLocationOutsideOfEventStream);
        }
        cursor_apply(host);
    } });
}

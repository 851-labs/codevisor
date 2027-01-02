// Native views in the places of `View.surface`, for `window/surface_views.blood`. Included by shell_mac.m.
//
// Each view lies in a box of its own over the Metal view. The box is cut to the part of the surface on screen and has
// its corners. It moves in the transaction of the frame that has it there (blood_ui_place_surfaces runs just before
// the frame is presented), so it never lags behind what Metal draws, also while the window is resized. A box over
// which the window draws something is hidden: what the app drew under it shows then. The input of the window goes to
// a box that shows, as to every view over the Metal view (views_above_metal).

enum { SURFACE_GEOMETRY_LEN = 37 };

@interface UiSurfaceBox : NSView {
@public
    uint64_t host;
    uint32_t slot;
    NSView *content;
    // The last place that the app said, in points: see blood_ui_place_surfaces.
    float geometry[SURFACE_GEOMETRY_LEN];
    bool is_placed;
}
@end
@implementation UiSurfaceBox
- (BOOL)isFlipped { return YES; }
@end

static NSMutableArray<UiSurfaceBox *> *g_surface_boxes;

static UiSurfaceBox *surface_box_of(uint64_t host, uint32_t slot) {
    for (UiSurfaceBox *box in g_surface_boxes) {
        if (box->host == host && box->slot == slot) return box;
    }
    return nil;
}

@protocol UiScrollsWithWindow
- (BOOL)leavesScrollingToWindow;
@end
// Who a wheel over `sibling` is for. A page that is as tall as it needs leaves up and down to the window, and keeps
// sideways. The first step of a gesture says which of the two it is, and the whole gesture stays with that one.
static WheelOwner wheel_owner(NSView *sibling, NSEvent *e) {
    static WheelOwner owner;
    NSView *content = [sibling isKindOfClass:UiSurfaceBox.class] ? ((UiSurfaceBox *)sibling)->content : nil;
    if (![content respondsToSelector:@selector(leavesScrollingToWindow)] || ![(id<UiScrollsWithWindow>)content leavesScrollingToWindow]) return WHEEL_OF_SURFACE;
    const bool is_notch = e.phase == NSEventPhaseNone && e.momentumPhase == NSEventPhaseNone;
    if (is_notch || (e.phase & (NSEventPhaseBegan | NSEventPhaseMayBegin))) owner = WHEEL_UNKNOWN;
    const CGFloat dx = fabs(e.scrollingDeltaX), dy = fabs(e.scrollingDeltaY);
    if (owner == WHEEL_UNKNOWN && (dx > 0 || dy > 0)) owner = (e.modifierFlags & NSEventModifierFlagShift) || dx > dy ? WHEEL_OF_SURFACE : WHEEL_OF_WINDOW;
    return owner;
}

static bool responder_is_in(NSWindow *win, NSView *view) {
    NSResponder *r = win.firstResponder;
    return view && [r isKindOfClass:NSView.class] && ((NSView *)r == view || [(NSView *)r isDescendantOf:view]);
}

// Somebody clicked into a page. The app has to know, as after a click beside a field: that field lets go, and the pane of
// the page is the chosen one.
static void click_through_surface(MacShell *s, NSView *sibling, NSEvent *e) {
    if (![sibling isKindOfClass:UiSurfaceBox.class] || !s->metal_view) return;
    const double k = 16.0 / (s->ui_scale > 0.0f ? s->ui_scale : 1.0);
    const NSPoint at = [s->metal_view convertPoint:e.locationInWindow fromView:nil];
    HostEvent press = {.kind = 4u, .a = (int32_t)lround(at.x * k), .b = (int32_t)lround(at.y * k), .t_ns = shell_now_ns(s)};
    inbox_push(s, press);
    press.kind = 5u;
    inbox_push(s, press);
}

// Puts the box where its geometry says, or hides it. Main thread, in the transaction of the frame.
static void place_surface_box(MacShell *s, UiSurfaceBox *box) {
    const float *g = box->geometry;
    bool placed = box->is_placed && box->content && s->window && s->metal_view && g[6] > 0 && g[7] > 0;
    bool shows = placed && g[12] > 0.5f;
    if (!shows) {
        if (!box.hidden) {
            // A hidden view keeps the keyboard, and keys would go nowhere.
            if (responder_is_in(s->window, box)) [s->window makeFirstResponder:s->metal_view];
            box.hidden = YES;
        }
        // Layout continues behind a sheet. Give the child its new viewport before revealing it.
        if (!placed) return;
    }
    CGFloat k = s->ui_scale > 0.0f ? (CGFloat)s->ui_scale : 1.0;
    NSRect whole = NSMakeRect(g[0] * k, g[1] * k, g[2] * k, g[3] * k);
    NSRect part = NSMakeRect(g[4] * k, g[5] * k, g[6] * k, g[7] * k);
    NSRect frame = [s->window.contentView convertRect:part fromView:s->metal_view];
    if (!NSEqualRects(box.frame, frame)) box.frame = frame;
    NSRect inside = NSMakeRect(whole.origin.x - part.origin.x, whole.origin.y - part.origin.y, whole.size.width,
                               whole.size.height);
    if (!NSEqualRects(box->content.frame, inside)) box->content.frame = inside;
    // A layer has one radius. The corners that the surface rounds have the largest of its radii, as long as they are
    // on screen.
    bool is_whole = NSEqualRects(whole, part);
    CGFloat radius = is_whole ? MAX(MAX(g[8], g[9]), MAX(g[10], g[11])) * k : 0.0;
    CACornerMask corners = (g[8] > 0.0f ? kCALayerMinXMinYCorner : 0) | (g[9] > 0.0f ? kCALayerMaxXMinYCorner : 0)
        | (g[10] > 0.0f ? kCALayerMaxXMaxYCorner : 0) | (g[11] > 0.0f ? kCALayerMinXMaxYCorner : 0);
    if (box.layer.cornerRadius != radius) box.layer.cornerRadius = radius;
    if (box.layer.maskedCorners != corners) box.layer.maskedCorners = corners;
    if (shows && box.hidden) box.hidden = NO;
}

uint64_t blood_ui_place_surfaces(uint64_t host, const uint32_t *slots, uint64_t slot_count, const float *geometry,
                                 uint64_t geometry_len) { @autoreleasepool {
    if (![NSThread isMainThread] || g_surface_boxes.count == 0) return 0;
    if (geometry_len < slot_count * SURFACE_GEOMETRY_LEN) return 0;
    BORROW_SHELL(s, host);
    if (!s || s->headless) return 0;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    for (UiSurfaceBox *box in g_surface_boxes) {
        if (box->host != host) continue;
        box->is_placed = false;
        for (uint64_t i = 0; i < slot_count; i++) {
            if (slots[i] != box->slot) continue;
            memcpy(box->geometry, geometry + i * SURFACE_GEOMETRY_LEN, sizeof box->geometry);
            box->is_placed = true;
            break;
        }
        place_surface_box(s, box);
    }
    [CATransaction commit];
    return 1;
}
}

uint64_t blood_mac_surface_view(uint64_t host, uint64_t slot, uint64_t view) { @autoreleasepool {
    if (![NSThread isMainThread] || slot == 0 || slot > UINT32_MAX) return 0;
    BORROW_SHELL(s, host);
    if (!s || s->headless || !s->window || !s->metal_view) return 0;
    if (!g_surface_boxes) g_surface_boxes = [NSMutableArray array];
    UiSurfaceBox *box = surface_box_of(host, (uint32_t)slot);
    if (view == 0) {
        if (!box) return 1;
        if (responder_is_in(s->window, box)) [s->window makeFirstResponder:s->metal_view];
        [box removeFromSuperview];
        [g_surface_boxes removeObjectIdenticalTo:box];
        return 1;
    }
    NSView *content = (__bridge NSView *)(void *)(uintptr_t)view;
    if (![content isKindOfClass:NSView.class]) return 0;
    if (!box) {
        box = [[UiSurfaceBox alloc] initWithFrame:NSZeroRect];
        box->host = host;
        box->slot = (uint32_t)slot;
        box.wantsLayer = YES;
        box.layer.masksToBounds = YES;
        box.hidden = YES;
        [g_surface_boxes addObject:box];
        [s->window.contentView addSubview:box positioned:NSWindowAbove relativeTo:nil];
    }
    if (box->content != content) {
        [box->content removeFromSuperview];
        box->content = content;
        content.autoresizingMask = NSViewNotSizable;
        [box addSubview:content];
    }
    // It shows where the last frame had its surface, from the next transaction on.
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    place_surface_box(s, box);
    [CATransaction commit];
    return 1;
}
}

uint64_t blood_mac_surface_keyboard(uint64_t host) {
    if (![NSThread isMainThread]) return 0;
    BORROW_SHELL(s, host);
    if (!s || !s->window) return 0;
    for (UiSurfaceBox *box in g_surface_boxes) {
        if (box->host == host && !box.hidden && responder_is_in(s->window, box)) return box->slot;
    }
    return 0;
}

uint64_t blood_mac_surface_give_keyboard(uint64_t host, uint64_t slot) {
    if (![NSThread isMainThread]) return 0;
    BORROW_SHELL(s, host);
    if (!s || !s->window || !s->metal_view) return 0;
    if (slot == 0) {
        for (UiSurfaceBox *box in g_surface_boxes) {
            if (box->host == host && responder_is_in(s->window, box)) return [s->window makeFirstResponder:s->metal_view];
        }
        return 1;
    }
    UiSurfaceBox *box = slot <= UINT32_MAX ? surface_box_of(host, (uint32_t)slot) : nil;
    if (!box || box.hidden || !box->content) return 0;
    return [s->window makeFirstResponder:box->content] ? 1 : 0;
}

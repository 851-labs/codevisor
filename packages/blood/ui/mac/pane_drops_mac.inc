// Drags over a pane, and drags that its app begins. Included at the end of drag_mac.inc.
//
// Only the window can take a drag or begin one. While a drag is over a pane, the window tells the app where it is, and the
// app reads the board of the drag itself, by its name: macOS has one for all programs. For a drag out of a pane the app
// says what goes, with its own pictures, and the window drags it. Files that another program has yet to write are written
// for the window, as macOS only does that for whoever got the drag, and the app hears of their paths.

// The pane under the drag. `visit` counts them, so that a late answer isn't taken for one about the next.
static struct { uint64_t pane, shell; int64_t visit, number; int32_t x, y; bool promised, paths; } g_over_pane;

static void pane_drag_say(uint32_t phase, uint32_t how, NSString *board) {
    PaneSays says = { .kind = PANE_DRAG, .a = phase, .b = g_over_pane.visit, .c = how, .event = { .a = g_over_pane.x, .b = g_over_pane.y } };
    NSData *name = [board dataUsingEncoding:NSUTF8StringEncoding];
    (void)pane_say(pane_of(g_over_pane.pane), says, name.bytes, name.length);
}

static void pane_drag_left(uint64_t shell) {
    if (!g_over_pane.pane || g_over_pane.shell != shell) return;
    pane_drag_say(UI_DROP_LEAVE, 0u, nil);
    g_over_pane.pane = 0uLL;
    g_drop.takes = UI_TAKES_NOT;
}

// The app ended with a drag over it, and takes nothing.
static void pane_drag_ended(const Pane *p) {
    if (g_over_pane.pane != p->handle) return;
    g_over_pane.pane = 0uLL;
    g_drop.takes = UI_TAKES_NOT;
}

// Whether a pane of the window is there, which then has the drag. `x` and `y` are sixteenths of a point.
static bool pane_drag_over(uint64_t shell, NSPasteboard *board, id source, uint32_t how, NSInteger number, int32_t x, int32_t y) {
    Pane *p = pane_at(shell, x, y);
    if (!p) { pane_drag_left(shell); return false; }
    x -= p->x * 16;
    y -= p->y * 16;
    how |= drag_origin(source, p->handle);
    bool same = g_over_pane.pane == p->handle && g_over_pane.number == number;
    if (same && g_over_pane.promised) how |= UI_DROP_PROMISED;
    if (same && g_over_pane.x == x && g_over_pane.y == y && g_drop.how == how) return true;
    if (!same) {
        pane_drag_left(shell);
        drop_left(shell);
        g_over_pane.pane = p->handle;
        g_over_pane.shell = shell;
        g_over_pane.number = number;
        g_over_pane.visit++;
        g_drop.takes = UI_TAKES_NOT;
        g_over_pane.promised = !lent_files(source) && all_promises_on(board).count > 0;
        if (g_over_pane.promised) how |= UI_DROP_PROMISED;
    }
    g_drop.how = how;
    g_over_pane.x = x;
    g_over_pane.y = y;
    pane_drag_say(UI_DROP_OVER, how, board.name);
    return true;
}

static void pane_takes(Pane *p, const PaneSays *says) {
    if (g_over_pane.pane != p->handle || says->b != g_over_pane.visit) return;
    g_drop.takes = (says->a & ~(int64_t)UI_TAKES_PATHS) >= 0 && (says->a & ~(int64_t)UI_TAKES_PATHS) <= UI_TAKES_LINK ? (uint32_t)says->a : UI_TAKES_NOT;
}

// Whether the drag was over a pane, which got what was let go if it took it.
static bool pane_drag_lands(uint64_t shell, NSPasteboard *board, id source, bool *landed) {
    if (!g_over_pane.pane || g_over_pane.shell != shell) return false;
    Pane *p = pane_of(g_over_pane.pane);
    if (!drop_takes() || !p || p->over) { pane_drag_left(shell); return true; }
    uint64_t pane = g_over_pane.pane;
    g_over_pane.paths = (g_drop.takes & UI_TAKES_PATHS) != 0;
    NSArray<NSFilePromiseReceiver *> *promises = source == drag_source() ? @[] : g_over_pane.paths ? all_promises_on(board) : promises_on(board);
    if (promises.count > 0) {
        if (!await_files(pane, promises)) { pane_drag_left(shell); return true; }
    } else pane_drag_say(UI_DROP_LAND, g_drop.how, board.name);
    g_over_pane.pane = 0uLL;
    g_drop.takes = UI_TAKES_NOT;
    *landed = true;
    return true;
}

// Promised files for a pane, as they begin to come and once they are here.
static bool pane_arrival(uint64_t pane, uint32_t phase, uint32_t number) {
    if (!(pane & PANE_HANDLE)) return false;
    Pane *p = pane_of(pane);
    PaneSays says = { .kind = PANE_ARRIVAL, .a = phase, .b = number };
    if (phase == UI_DROP_AWAIT) {
        says.c = g_over_pane.paths;
        (void)pane_say(p, says, NULL, 0);
        return true;
    }
    UiArrival *arrival = g_arrivals[@(number)];
    if (p && !p->over) {
        says.event.a = (int32_t)arrival.expected;
        // An app that is behind has yet to hear that they come.
        if (p->later.count || !blob_send(p->to_app, says, arrived_parcels(number), 0u)) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ (void)pane_arrival(pane, phase, number); });
            return true;
        }
    }
    [g_arrivals removeObjectForKey:@(number)];
    return true;
}

// ---- Out of a pane

static void pane_lent_end(uint64_t pane, uint64_t number, uint32_t takes) {
    (void)pane_say(pane_of(pane), (PaneSays){ .kind = PANE_LENT_END, .a = (int64_t)number, .b = takes }, NULL, 0);
}

// Whether the app may begin a drag: the person pressed in its pane and still holds the button.
static bool pane_may_lend(MacShell *s, const Pane *p) {
    if (!s->panes || s->panes->buttons == 0u || s->panes->grabbed != p->handle || menu_is_tracking()) return false;
    return g_private_board || (!s->headless && s->window && s->metal_view && (NSEvent.pressedMouseButtons & 1u));
}

static NSData *wire_data(Wire *w) {
    size_t n = wire_number(w, 4);
    if (w->bad || (size_t)(w->end - w->at) < n) { w->bad = true; return nil; }
    NSData *data = [NSData dataWithBytes:w->at length:n];
    w->at += n;
    return data;
}
static NSRect wire_rect(Wire *w) {
    CGFloat at[4];
    for (int i = 0; i < 4; i++) {
        at[i] = wire_float(w);
        if (!isfinite(at[i]) || fabs(at[i]) > 1e6) w->bad = true;
    }
    return NSMakeRect(at[0], at[1], at[2], at[3]);
}
// A file of `lend_wire`, and its place if that can be one.
static NSRect wire_lent_file(Wire *w, LentFile *file) {
    wire_struct(w, file, sizeof *file);
    const float at[4] = { file->x, file->y, file->w, file->h };
    for (int i = 0; i < 4; i++) if (!isfinite(at[i]) || fabsf(at[i]) > 1e6f) w->bad = true;
    return NSMakeRect(at[0], at[1], at[2], at[3]);
}
static void put_float(NSMutableData *out, CGFloat value) {
    float v = (float)value;
    uint32_t bits;
    memcpy(&bits, &v, 4);
    put_number(out, bits);
}
static void put_rect(NSMutableData *out, NSRect r) {
    put_float(out, r.origin.x); put_float(out, r.origin.y); put_float(out, r.size.width); put_float(out, r.size.height);
}
static void put_data(NSMutableData *out, NSData *data) {
    put_number(out, (uint32_t)data.length);
    if (data) [out appendData:data];
}

static NSEvent *drag_event(MacShell *s) {
    return [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged location:s->window.mouseLocationOutsideOfEventStream modifierFlags:NSEvent.modifierFlags
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:s->window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1.0];
}

// `[movable: u32]` and then for each file `[x][y][w][h: f32][path][picture]`, both after their length.
static bool pane_drag_files(MacShell *s, Pane *p, uint64_t number, NSData *blob) {
    if (!blob || !pane_may_lend(s, p)) return false;
    Wire wire = { .at = blob.bytes, .end = (const uint8_t *)blob.bytes + blob.length };
    bool movable = wire_number(&wire, 4) != 0u;
    CGFloat zoom = s->ui_scale > 0.0f ? (CGFloat)s->ui_scale : 1.0, scale = 0;
    CGImageRef shown = g_private_board ? NULL : new_shown(s, &scale);
    NSRect seen = NSMakeRect(p->x * zoom, p->y * zoom, p->w * zoom, p->h * zoom);
    NSMutableArray<NSString *> *files = [NSMutableArray array];
    NSMutableArray<NSPasteboardItem *> *writers = [NSMutableArray array];
    NSMutableArray<NSDraggingItem *> *items = [NSMutableArray array];
    while (!wire.bad && wire.at < wire.end) {
        NSRect at = wire_rect(&wire);
        NSString *path = wire_text(&wire, 4);
        NSData *picture = wire_data(&wire);
        if (wire.bad || !path.length) continue;
        NSPasteboardItem *writer = [NSPasteboardItem new];
        [writer setString:address_of(path) forType:NSPasteboardTypeFileURL];
        [files addObject:path];
        [writers addObject:writer];
        NSRect frame = NSMakeRect((at.origin.x + p->x) * zoom, (at.origin.y + p->y) * zoom, MAX(at.size.width * zoom, 1.0), MAX(at.size.height * zoom, 1.0));
        NSImage *image = picture.length ? [[NSImage alloc] initWithData:picture] : nil;
        image.size = frame.size;
        if (!image && NSContainsRect(seen, frame) && items.count < LENT_PICTURES) image = lent_picture(s, 0u, shown, scale, frame);
        NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:writer];
        [item setDraggingFrame:frame contents:image];
        [items addObject:item];
    }
    CGImageRelease(shown);
    if (wire.bad || files.count == 0) return false;
    UiDragSource *source = drag_source();
    if (g_private_board) {
        [g_private_board clearContents];
        if (![g_private_board writeObjects:writers]) return false;
    }
    source.host = p->handle;
    source.carried = nil;
    source.files = files;
    source.movable = movable;
    source.number = number;
    if (g_private_board) return true;
    NSDraggingSession *session = [s->metal_view beginDraggingSessionWithItems:items event:drag_event(s) source:source];
    if (!session) { source.files = nil; return false; }
    session.animatesToStartingPositionsOnCancelOrFail = YES;
    return true;
}

// `[words: u32][width: u32][height: u32][source][name][png][x][y][w][h: f32][radius: f32]` and the rects of the lines.
static bool pane_drag_one(MacShell *s, Pane *p, NSData *blob) {
    if (!blob || !pane_may_lend(s, p)) return false;
    Wire wire = { .at = blob.bytes, .end = (const uint8_t *)blob.bytes + blob.length };
    UiCarried *what = [[UiCarried alloc] init];
    bool words = wire_number(&wire, 4) != 0u;
    what.width = wire_number(&wire, 4);
    what.height = wire_number(&wire, 4);
    what.source = wire_text(&wire, 4);
    what.name = wire_text(&wire, 4);
    NSData *png = wire_data(&wire);
    NSRect at = wire_rect(&wire);
    CGFloat radius = wire_float(&wire);
    NSMutableArray<NSValue *> *lines = [NSMutableArray array];
    while (!wire.bad && wire.at < wire.end) [lines addObject:[NSValue valueWithRect:wire_rect(&wire)]];
    if (wire.bad || !isfinite(radius)) return false;
    if (words) {
        what.words = what.source;
        what.lines = lines;
    }
    // Only a file keeps its source. Any other is a name that means something in the app alone.
    if (words || ![what.source hasPrefix:@"file:"]) what.source = @"";
    if (png.length) what.data = png;
    if (!words && !what.file && !what.data) return false;
    at.origin.x += p->x;
    at.origin.y += p->y;
    at = NSIntersectionRect(at, NSMakeRect(p->x, p->y, p->w, p->h));
    if (!(g_private_board ? lend_privately(p->shell, what) : drag_carried(p->shell, what, at, radius))) return false;
    drag_source().host = p->handle;
    drag_source().number = 0u;
    return true;
}

// What the app in a pane says about drags.
static void pane_hear_drag(MacShell *s, Pane *p, const PaneSays *says, mach_port_t right) {
    if (says->kind == PANE_TAKES) { pane_takes(p, says); return; }
    bool files = says->kind == PANE_LEND_FILES;
    NSData *blob = blob_read(says, right);
    if (files ? pane_drag_files(s, p, (uint64_t)says->a, blob) : pane_drag_one(s, p, blob)) panes_let_go(s);
    else pane_lent_end(p->handle, files ? (uint64_t)says->a : 0uLL, UI_TAKES_NOT);
}

// ---- The app's end

static uint64_t guest_lend_files(MacShell *s, uint64_t host, bool movable, const uint8_t *bytes, uint64_t len) {
    NSMutableArray<NSString *> *files = [NSMutableArray array];
    NSMutableData *blob = [NSMutableData data];
    put_number(blob, movable);
    Wire wire = { .at = bytes, .end = bytes + len };
    NSUInteger pictures = 0;
    for (uint32_t n = wire_number(&wire, 4); n > 0 && !wire.bad; n--) {
        LentFile file;
        NSRect at = wire_lent_file(&wire, &file);
        NSString *path = wire_text_of(&wire, file.path_bytes);
        if (wire.bad || !path.length) continue;
        bool draws = file.picture && NSIntersectsRect(at, NSMakeRect(0, 0, s->w_pt, s->h_pt)) && pictures++ < LENT_PICTURES && blob.length < PANE_BLOB_BYTES / 2;
        NSData *image = draws ? lent_picture(s, file.picture, NULL, 0, NSMakeRect(0, 0, MAX(at.size.width, 1.0), MAX(at.size.height, 1.0))).TIFFRepresentation : nil;
        [files addObject:path];
        put_rect(blob, at);
        put_text(blob, path);
        put_data(blob, image.length < PANE_BLOB_BYTES / 4 ? image : nil);
    }
    if (wire.bad || files.count == 0) return 0uLL;
    uint64_t number = ++g_lent_last;
    if (!blob_send(g_guest.to_window, (PaneSays){ .kind = PANE_LEND_FILES, .a = (int64_t)number }, blob, 1000u)) return 0uLL;
    UiDragSource *source = drag_source();
    source.host = host;
    source.carried = nil;
    source.files = files;
    source.movable = movable;
    source.number = number;
    (void)inbox_push(s, (HostEvent){ .kind = UI_EV_DROP, .mods = UI_DROP_LENT, .t_ns = shell_now_ns(s) });
    return number;
}

static bool guest_lend_one(uint64_t host, UiCarried *what, NSRect at, CGFloat radius) {
    bool file = what.file != nil;
    NSData *png = what.words || file ? nil : [what png];
    if (!what.words && !file && !png) return false;
    NSMutableData *blob = [NSMutableData data];
    put_number(blob, what.words != nil);
    put_number(blob, what.width);
    put_number(blob, what.height);
    put_text(blob, what.words ?: what.source);
    put_text(blob, what.name ?: @"");
    put_data(blob, png);
    put_rect(blob, at);
    put_float(blob, radius);
    for (NSValue *line in what.lines) put_rect(blob, line.rectValue);
    if (!blob_send(g_guest.to_window, (PaneSays){ .kind = PANE_LEND_ONE }, blob, 1000u)) return false;
    drag_source().host = host;
    drag_source().carried = what;
    drag_source().files = nil;
    return true;
}

// The numbers of files that are written for the window, apart from the app's own.
#define ARRIVAL_OF_PANE (1u << 22)

static void guest_arrival(MacShell *s, uint64_t host, const PaneSays *says, mach_port_t right) {
    uint32_t number = ARRIVAL_OF_PANE | (uint32_t)says->b;
    if (says->a == UI_DROP_AWAIT) {
        UiArrival *arrival = [[UiArrival alloc] init];
        arrival.host = host;
        arrival.stays = says->c != 0;
        arrival.parcels = [NSMutableArray array];
        if (!g_arrivals) g_arrivals = [NSMutableDictionary dictionary];
        g_arrivals[@(number)] = arrival;
        g_drop.over = false;
        g_drop.takes = UI_TAKES_NOT;
        push_arrival(host, UI_DROP_AWAIT, number);
        return;
    }
    UiArrival *arrival = g_arrivals[@(number)];
    if (!arrival || arrival.over) return;
    NSData *all = blob_read(says, right) ?: [NSData data];
    if (arrival.stays) {
        [arrival.parcels addObject:all];
        arrival.over = true;
        push_arrival(host, UI_DROP_ARRIVE, number);
        return;
    }
    // They are read, and then their folder goes.
    (void)s;
    NSUInteger expected = (NSUInteger)MIN(MAX(says->event.a, 0), (int32_t)PARCELS_MAX);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        NSMutableArray<NSData *> *parcels = [NSMutableArray array];
        Wire wire = { .at = all.bytes, .end = (const uint8_t *)all.bytes + all.length };
        NSURL *folder = nil;
        while (!wire.bad && wire.at < wire.end) {
            ParcelHead head;
            wire_struct(&wire, &head, sizeof head);
            NSString *source = wire_text(&wire, 4);
            (void)wire_text(&wire, 4);
            if (wire.bad || ![source hasPrefix:@"file:"]) break;
            NSURL *url = [NSURL fileURLWithPath:[source substringFromIndex:strlen("file:")]];
            [parcels addObject:received_parcel(url, head.kind, true)];
            folder = url.URLByDeletingLastPathComponent;
        }
        while (parcels.count < expected) [parcels addObject:received_parcel(nil, UI_PARCEL_OTHER, false)];
        if ([folder.lastPathComponent hasPrefix:@"promised-"]) [NSFileManager.defaultManager removeItemAtURL:folder error:NULL];
        dispatch_async(dispatch_get_main_queue(), ^{
            [arrival.parcels addObjectsFromArray:parcels];
            arrival.over = true;
            push_arrival(host, UI_DROP_ARRIVE, number);
            post_wakeup_event();
        });
    });
}

// What the window says about drags.
static void guest_hear_drag(MacShell *s, uint64_t host, const PaneMessage *m) {
    const PaneSays *says = &m->head.says;
    if (says->kind == PANE_ARRIVAL) { guest_arrival(s, host, says, m->head.port.name); return; }
    if (says->kind == PANE_LENT_END) {
        if (says->a != 0 && drag_source().number == (uint64_t)says->a) end_lent((uint32_t)says->b);
        if (says->a == 0) drag_source().carried = nil;
        return;
    }
    if (says->a == UI_DROP_LEAVE) { drop_left(host); return; }
    NSString *name = [[NSString alloc] initWithBytes:m->bytes length:says->len encoding:NSUTF8StringEncoding];
    if (!name.length) return;
    NSPasteboard *board = [NSPasteboard pasteboardWithName:name];
    uint32_t how = (uint32_t)says->c;
    id source = (how & UI_DROP_OWN) ? drag_source() : nil;
    double scale = (s->ui_scale > 0.0f ? (double)s->ui_scale : 1.0) / 16.0;
    if (says->a == UI_DROP_OVER) (void)drop_over(host, board, source, how, (NSInteger)says->b, NSMakePoint(says->event.a * scale, says->event.b * scale));
    else if (says->a == UI_DROP_LAND && !drop_lands(host, board, source)) drop_left(host);
}

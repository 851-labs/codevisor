// Files that are dragged by their paths (file_drop.blood): several at once, out of a window and into one. No file is
// read, since there can be thousands and their disk can be slow. Included at the end of drag_mac.inc.

// So many get a picture under the pointer. The others go along unseen, and the pointer has their number.
#define LENT_PICTURES 100u

static NSArray<NSString *> *lent_files(id source) { return source == drag_source() ? drag_source().files : nil; }

// Percent escapes keep a name as the disk spells it. fileURLWithPath takes accents apart.
static NSString *address_of(NSString *path) {
    return [@"file://" stringByAppendingString:[path stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.URLPathAllowedCharacterSet]];
}

static void put_path(NSMutableData *out, NSString *path) {
    UTType *type = path.pathExtension.length ? [UTType typeWithFilenameExtension:path.pathExtension] : nil;
    uint32_t kind = [type conformsToType:UTTypeImage] ? UI_PARCEL_IMAGE : [type conformsToType:UTTypeText] ? UI_PARCEL_TEXT : UI_PARCEL_OTHER;
    put_parcel(out, (Parcel){ .kind = kind, .state = UI_PARCEL_READY }, [@"file:" stringByAppendingString:path], path.lastPathComponent);
}

static NSData *paths_on(id source, NSPasteboard *board) {
    NSMutableData *out = [NSMutableData data];
    NSArray<NSString *> *own = lent_files(source);
    for (NSString *path in own) put_path(out, path);
    if (own) return out;
    for (NSURL *url in [board readObjectsForClasses:@[ NSURL.class ] options:@{ NSPasteboardURLReadingFileURLsOnlyKey : @YES }]) {
        NSString *path = (url.filePathURL ?: url).path;
        if (path.length) put_path(out, path);
    }
    return out;
}

// ---- Promised files that stay

static NSArray<NSFilePromiseReceiver *> *all_promises_on(NSPasteboard *board) {
    if ([board availableTypeFromArray:@[ NSPasteboardTypeFileURL ]]) return @[];
    return [board readObjectsForClasses:@[ NSFilePromiseReceiver.class ] options:@{}];
}

// How much there is in the folder of an arrival by now.
static uint64_t arrived_bytes(NSURL *folder) {
    uint64_t bytes = 0;
    NSArray *asked = @[ NSURLFileSizeKey ];
    for (NSURL *url in [NSFileManager.defaultManager enumeratorAtURL:folder includingPropertiesForKeys:asked options:0 errorHandler:nil]) {
        NSNumber *size = nil;
        [url getResourceValue:&size forKey:NSURLFileSizeKey error:NULL];
        bytes += 1u + size.unsignedLongLongValue;
    }
    return bytes;
}

// Ends an arrival once nothing more came for ARRIVAL_SECONDS: the other app may never answer. Large files take longer
// than that, and grow meanwhile.
static void watch_arrival(uint32_t number, NSURL *folder, uint64_t before) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, ARRIVAL_SECONDS * (int64_t)NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        uint64_t now = arrived_bytes(folder);
        dispatch_async(dispatch_get_main_queue(), ^{
            UiArrival *arrival = g_arrivals[@(number)];
            if (!arrival || arrival.over) return;
            if (now == before) end_arrival(number);
            else watch_arrival(number, folder, now);
        });
    });
}

// Asks for the files. They land by their paths, in a folder that nobody else deletes: only the app knows when it has
// moved them to where they were dropped.
static bool await_files(uint64_t host, NSArray<NSFilePromiseReceiver *> *promises) {
    static NSOperationQueue *queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        queue = [[NSOperationQueue alloc] init];
        queue.qualityOfService = NSQualityOfServiceUserInitiated;
    });
    NSString *name = [@"promised-" stringByAppendingString:NSUUID.UUID.UUIDString];
    NSURL *root = [[NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES] URLByAppendingPathComponent:name isDirectory:YES];
    NSDictionary *mine = @{ NSFilePosixPermissions : @0700 };
    if (![NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:YES attributes:mine error:NULL]) return false;
    UiArrival *arrival = [[UiArrival alloc] init];
    arrival.host = host;
    arrival.parcels = [NSMutableArray array];
    arrival.stays = true;
    arrival.folder = root;
    uint32_t number = ++g_arrival_last;
    if (!g_arrivals) g_arrivals = [NSMutableDictionary dictionary];
    g_arrivals[@(number)] = arrival;
    for (NSFilePromiseReceiver *promise in promises) {
        UiPromiseReader reader = ^(NSURL *url, NSError *error) {
            NSMutableData *parcel = [NSMutableData data];
            if (!error && url.path.length) put_path(parcel, url.path);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (arrival.over) return;
                [arrival.parcels addObject:parcel];
                if (arrival.parcels.count >= arrival.expected) end_arrival(number);
            });
        };
        if (!write_private_promise(root, queue, reader)) [promise receivePromisedFilesAtDestination:root options:@{} operationQueue:queue reader:reader];
        arrival.expected += MAX(promise.fileNames.count, 1u);
    }
    push_arrival(host, UI_DROP_AWAIT, number);
    post_wakeup_event();
    watch_arrival(number, root, 0u);
    return true;
}

// ---- Out of a window

// How the drags of files ended that began in each window, oldest first: their number times 256, and a UI_TAKES or
// UI_LENT_DELETE.
static NSMutableDictionary<NSNumber *, NSMutableArray<NSNumber *> *> *g_lent_ends;

static void end_lent(uint32_t takes) {
    UiDragSource *source = drag_source();
    if (source.host & PANE_HANDLE) {
        pane_lent_end(source.host, source.number, takes);
        source.files = nil;
        return;
    }
    if (!source.files) return;
    source.files = nil;
    if (!g_lent_ends) g_lent_ends = [NSMutableDictionary dictionary];
    if (!g_lent_ends[@(source.host)]) g_lent_ends[@(source.host)] = [NSMutableArray array];
    [g_lent_ends[@(source.host)] addObject:@(source.number << 8 | takes)];
    post_wakeup_event();
}

static uint64_t g_lent_last;

uint64_t blood_ui_lent(uint64_t host) {
    NSMutableArray<NSNumber *> *ends = g_lent_ends[@(host)];
    uint64_t first = ends.firstObject.unsignedLongLongValue;
    if (ends.count) [ends removeObjectAtIndex:0];
    if (!ends.count) [g_lent_ends removeObjectForKey:@(host)];
    return first;
}

static float wire_float(Wire *wire) {
    uint32_t bits = wire_number(wire, 4);
    float v;
    memcpy(&v, &bits, 4);
    return v;
}

static NSImage *lent_picture(MacShell *s, uint32_t picture, CGImageRef shown, CGFloat scale, NSRect frame) {
    CGImageRef image = picture ? ui_metal_picture_image(s->metal, picture) : NULL;
    if (!image && shown) image = CGImageCreateWithImageInRect(shown, CGRectMake(frame.origin.x * scale, frame.origin.y * scale, frame.size.width * scale, frame.size.height * scale));
    NSImage *made = image ? [[NSImage alloc] initWithCGImage:image size:frame.size] : nil;
    CGImageRelease(image);
    return made;
}

// Puts the files of `lend_wire` on the clipboard.
uint64_t blood_ui_copy_files(uint64_t host, const uint8_t *bytes, uint64_t len) {
    if (![NSThread isMainThread] || !bytes) return 0;
    @autoreleasepool {
        BORROW_SHELL(s, host);
        NSPasteboard *board = s ? clipboard_board(s) : nil;
        NSMutableArray<NSPasteboardItem *> *writers = [NSMutableArray array];
        Wire wire = { .at = bytes, .end = bytes + len };
        for (uint32_t n = wire_number(&wire, 4); n > 0 && !wire.bad; n--) {
            LentFile file;
            wire_struct(&wire, &file, sizeof file);
            NSString *path = wire_text_of(&wire, file.path_bytes);
            if (wire.bad || !path.length) continue;
            NSPasteboardItem *writer = [NSPasteboardItem new];
            [writer setString:address_of(path) forType:NSPasteboardTypeFileURL];
            [writers addObject:writer];
        }
        if (!board || wire.bad || writers.count == 0) return 0;
        [board clearContents];
        return [board writeObjects:writers];
    }
}

// Drags the files in `[count: u32]` times `[x][y][w][h: f32][picture: u32][path]` out of the window, in points. `picture`
// is that of View.picture, or 0 for what the window shows there. Returns the number of the drag, or 0.
uint64_t blood_ui_lend_files(uint64_t host, uint64_t movable, const uint8_t *bytes, uint64_t len) {
    if (![NSThread isMainThread] || !bytes) return 0;
    @autoreleasepool {
        BORROW_SHELL(s, host);
        if (s && s->in_pane) return guest_lend_files(s, host, movable != 0uLL, bytes, len);
        bool privately = s && s->headless && g_private_board;
        if (!s || (!privately && (s->headless || !s->window || !s->metal_view || (NSEvent.pressedMouseButtons & 1u) == 0 || menu_is_tracking()))) return 0;
        CGFloat zoom = s->ui_scale > 0.0f ? (CGFloat)s->ui_scale : 1.0, scale = 0;
        CGImageRef shown = privately ? NULL : new_shown(s, &scale);
        NSRect seen = s->metal_view ? s->metal_view.bounds : NSZeroRect;
        NSMutableArray<NSString *> *files = [NSMutableArray array];
        NSMutableArray<NSPasteboardItem *> *writers = [NSMutableArray array];
        NSMutableArray<NSDraggingItem *> *items = [NSMutableArray array];
        Wire wire = { .at = bytes, .end = bytes + len };
        NSUInteger pictures = 0;
        for (uint32_t n = wire_number(&wire, 4); n > 0 && !wire.bad; n--) {
            LentFile file;
            wire_struct(&wire, &file, sizeof file);
            NSString *path = wire_text_of(&wire, file.path_bytes);
            if (wire.bad || !path.length) continue;
            NSPasteboardItem *writer = [NSPasteboardItem new];
            [writer setString:address_of(path) forType:NSPasteboardTypeFileURL];
            [files addObject:path];
            [writers addObject:writer];
            if (privately) continue;
            NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:writer];
            NSRect frame = NSMakeRect(file.x * zoom, file.y * zoom, MAX(file.w * zoom, 1.0), MAX(file.h * zoom, 1.0));
            bool draws = NSIntersectsRect(frame, seen) && pictures++ < LENT_PICTURES;
            [item setDraggingFrame:frame contents:draws ? lent_picture(s, file.picture, shown, scale, frame) : nil];
            [items addObject:item];
        }
        CGImageRelease(shown);
        if (wire.bad || files.count == 0) return 0;
        UiDragSource *source = drag_source();
        source.host = host;
        source.carried = nil;
        source.files = files;
        source.movable = movable != 0;
        source.number = ++g_lent_last;
        if (privately) {
            [g_private_board clearContents];
            [g_private_board writeObjects:writers];
        } else {
            NSEvent *press = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged location:s->window.mouseLocationOutsideOfEventStream modifierFlags:NSEvent.modifierFlags
                timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:s->window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1.0];
            [NSApp preventWindowOrdering];
            NSDraggingSession *session = [s->metal_view beginDraggingSessionWithItems:items event:press source:source];
            if (!session) { source.files = nil; return 0; }
            session.animatesToStartingPositionsOnCancelOrFail = YES;
        }
        // macOS has the pointer now, and keeps the release of the button.
        inbox_push(s, (HostEvent){ .kind = UI_EV_DROP, .mods = UI_DROP_LENT, .t_ns = shell_now_ns(s) });
        return g_lent_last;
    }
}

// Files, pictures and text from other apps (drop.blood): the clipboard, drags over a window, and the pictures among
// them that have no file. Included at the end of shell_mac.m. Nothing is read before the person drops or
// pastes it, and a drag only shows its names. Only promised files are written to disk, for as long as they take.

#import <ImageIO/ImageIO.h>
#include <sys/stat.h>
#include "ui_pictures.h"
#include "pane_blob_mac.h"
#include "host_numbers_mac.h"

#define PARCELS_MAX 64u
#define PARCEL_IMAGE_BYTES (64uLL * 1024 * 1024)
#define PARCEL_IMAGE_SIDE 16384u
// As much text as the server takes in one attachment.
#define PARCEL_TEXT_BYTES (64uLL * 1024)
// The most text that is dropped into an editor.
#define PARCEL_WORDS_BYTES (4uLL * 1024 * 1024)
#define HELD_BYTES (256uLL * 1024 * 1024)

// ---- The clipboard

static NSPasteboard *g_private_board;

// The person's clipboard, or the board that `blood_ui_private_board` made. A window nobody can see never gets
// the real one.
static NSPasteboard *clipboard_board(const MacShell *s) {
    if (g_private_board) return g_private_board;
    return ((s->window || s->is_app) && !s->headless) || (s->in_pane && guest_has_board()) ? NSPasteboard.generalPasteboard : nil;
}

// For tests: from now on everything uses a board of its own, which holds `bytes` as `type`. Without a type
// the board goes away again. With `more` the board keeps what it has.
uint64_t blood_ui_private_board(const uint8_t *type, uint64_t type_len, const uint8_t *bytes, uint64_t len, uint64_t more) {
    if (type_len == 0uLL) {
        [g_private_board releaseGlobally];
        g_private_board = nil;
        unsetenv("MISO_PANE_BOARD");
        return 1;
    }
    NSString *name = [[NSString alloc] initWithBytes:type length:type_len encoding:NSUTF8StringEncoding];
    if (!name || (len > 0uLL && !bytes)) return 0;
    // Not pasteboardWithUniqueName: its names are clock ticks, and two tests that start together got the same board.
    if (!g_private_board) {
        g_private_board = [NSPasteboard pasteboardWithName:[@"blood-ui-test-" stringByAppendingString:NSUUID.UUID.UUIDString]];
        // Apps in the panes of this one share it.
        setenv("MISO_PANE_BOARD", g_private_board.name.UTF8String, 1);
    }
    if (more == 0uLL) [g_private_board clearContents];
    NSPasteboardItem *item = [[NSPasteboardItem alloc] init];
    return [item setData:[NSData dataWithBytes:bytes length:len] forType:name] && [g_private_board writeObjects:@[ item ]];
}

// Whether an editor can paste something.
static bool board_has_parcels(NSPasteboard *board) {
    if ([board availableTypeFromArray:@[ NSPasteboardTypeString, NSPasteboardTypeFileURL ]]) return true;
    return [board canReadItemWithDataConformingToTypes:@[ UTTypeImage.identifier ]];
}

// ---- Pictures without a file

// A film is an NSURL instead: a file that another app wrote for us, in a folder of its own.
static NSMutableDictionary<NSNumber *, id> *g_held;
static uint64_t g_held_last, g_held_bytes;

static NSObject *held_lock(void) {
    static NSObject *lock;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ lock = [[NSObject alloc] init]; });
    return lock;
}

static id held_thing(uint64_t id, Class kind) {
    @synchronized(held_lock()) { return [g_held[@(id)] isKindOfClass:kind] ? g_held[@(id)] : nil; }
}
static NSData *held_data(uint64_t id) { return held_thing(id, NSData.class); }

static bool paint_held(CGContextRef c, const char *name, uint32_t w, uint32_t h) {
    NSData *data = held_data(strtoull(name + strlen("held:"), NULL, 10));
    CGImageSourceRef source = data ? CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL) : NULL;
    if (!source) return false;
    bool painted = ui_picture_draw(c, source, w, h);
    CFRelease(source);
    return painted;
}

UI_PICTURE_PAINTER(held_painter, "held:", paint_held);

// 0 if there is no room for it.
static uint64_t hold_data(NSData *data) {
    @synchronized(held_lock()) {
        if (g_held_bytes + data.length > HELD_BYTES) return 0;
        if (!g_held) g_held = [NSMutableDictionary dictionary];
        g_held[@(++g_held_last)] = data;
        g_held_bytes += data.length;
        return g_held_last;
    }
}

static NSURL *g_held_root;
static void forget_held_root(void) { [NSFileManager.defaultManager removeItemAtURL:g_held_root error:NULL]; }

// Takes the file at `url` along, which would be gone in a moment. It stays until it is released or the app quits.
static uint64_t hold_file(NSURL *url) {
    @synchronized(held_lock()) {
        if (!g_held_root) {
            NSString *name = [@"held-" stringByAppendingString:NSUUID.UUID.UUIDString];
            g_held_root = [[NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES] URLByAppendingPathComponent:name isDirectory:YES];
            atexit(forget_held_root);
        }
        NSURL *folder = [g_held_root URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES], *to = [folder URLByAppendingPathComponent:url.lastPathComponent];
        NSDictionary *mine = @{ NSFilePosixPermissions : @0700 };
        NSFileManager *files = NSFileManager.defaultManager;
        if (![files createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:mine error:NULL] || ![files moveItemAtURL:url toURL:to error:NULL]) return 0;
        if (!g_held) g_held = [NSMutableDictionary dictionary];
        g_held[@(++g_held_last)] = to;
        return g_held_last;
    }
}

uint64_t blood_ui_release_parcel(uint64_t id) {
    @synchronized(held_lock()) {
        if (!g_held[@(id)]) return 0;
        g_held_bytes -= held_data(id).length;
        NSURL *film = held_thing(id, NSURL.class);
        if (film) [NSFileManager.defaultManager removeItemAtURL:film.URLByDeletingLastPathComponent error:NULL];
        [g_held removeObjectForKey:@(id)];
        return 1;
    }
}

// ---- What is on a board

typedef struct Parcel { uint32_t kind, state, width, height; uint64_t bytes; } Parcel;

static void put_number(NSMutableData *out, uint32_t v) {
    uint32_t le = NSSwapHostIntToLittle(v);
    [out appendBytes:&le length:4];
}

static void put_text(NSMutableData *out, NSString *text) {
    NSData *bytes = [text dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
    put_number(out, (uint32_t)bytes.length);
    [out appendData:bytes];
}

// A `ParcelHead`, the source and the name, both texts after their length.
static void put_parcel(NSMutableData *out, Parcel p, NSString *source, NSString *name) {
    ParcelHead head = {
        .kind = p.kind, .state = p.state, .width = p.width, .height = p.height, .bytes = (uint32_t)MIN(p.bytes, (uint64_t)UINT32_MAX)
    };
    [out appendBytes:&head length:sizeof head];
    put_text(out, source);
    put_text(out, name);
}

// Reads how large the picture is from its header, without decoding it.
static bool measure_image(CGImageSourceRef source, Parcel *p) {
    if (!source || CGImageSourceGetCount(source) == 0) return false;
    NSDictionary *about = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    uint32_t w = [about[(id)kCGImagePropertyPixelWidth] unsignedIntValue], h = [about[(id)kCGImagePropertyPixelHeight] unsignedIntValue];
    if (w == 0 || h == 0) return false;
    bool turned = [about[(id)kCGImagePropertyOrientation] unsignedIntValue] >= 5;
    p->kind = UI_PARCEL_IMAGE;
    p->width = turned ? h : w;
    p->height = turned ? w : h;
    p->state = MAX(w, h) > PARCEL_IMAGE_SIDE ? UI_PARCEL_TOO_LARGE : UI_PARCEL_READY;
    return true;
}

// UTF-8 without control characters other than tabs and line ends.
static bool is_plain_text(NSData *data) {
    if (![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]) return false;
    const uint8_t *bytes = data.bytes;
    for (NSUInteger i = 0; i < data.length; i++) {
        uint8_t b = bytes[i];
        if ((b < 32 && b != '\n' && b != '\r' && b != '\t') || b == 127) return false;
    }
    return true;
}

// What the file at `url` is. Its name says most, and with `read` its content decides.
static Parcel look_at_file(NSURL *url, bool read) {
    Parcel p = { .kind = UI_PARCEL_OTHER, .state = read ? UI_PARCEL_UNREADABLE : UI_PARCEL_LISTED };
    struct stat info;
    if (stat(url.fileSystemRepresentation, &info) != 0) return p;
    if (S_ISDIR(info.st_mode)) return (Parcel){ .kind = UI_PARCEL_FOLDER, .state = read ? UI_PARCEL_READY : UI_PARCEL_LISTED };
    if (!S_ISREG(info.st_mode)) return p;
    p.bytes = (uint64_t)info.st_size;
    UTType *type = url.pathExtension.length ? [UTType typeWithFilenameExtension:url.pathExtension] : nil;
    bool image = [type conformsToType:UTTypeImage];
    bool text = [type conformsToType:UTTypeText];
    bool unknown = !type || type.isDynamic;
    p.kind = image ? UI_PARCEL_IMAGE : text || (unknown && p.bytes <= PARCEL_TEXT_BYTES) ? UI_PARCEL_TEXT : UI_PARCEL_OTHER;
    if (!read) return p;
    // Reading a file that is only in iCloud would stop the window until it is here.
    if ((info.st_flags & SF_DATALESS) != 0) return p;
    if (image || unknown) {
        if (p.bytes > PARCEL_IMAGE_BYTES) { p.state = image ? UI_PARCEL_TOO_LARGE : UI_PARCEL_READY; return p; }
        CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
        bool measured = measure_image(source, &p);
        if (source) CFRelease(source);
        if (measured) return p;
    }
    if (p.bytes > PARCEL_TEXT_BYTES) {
        p.state = text ? UI_PARCEL_TOO_LARGE : image ? UI_PARCEL_UNREADABLE : UI_PARCEL_READY;
        return p;
    }
    NSData *data = [NSData dataWithContentsOfURL:url options:0 error:NULL];
    if (!data) return p;
    p.state = UI_PARCEL_READY;
    if (is_plain_text(data)) p.kind = UI_PARCEL_TEXT;
    else if (image) p.state = UI_PARCEL_UNREADABLE;
    else p.kind = UI_PARCEL_OTHER;
    return p;
}

// The picture on `board`. A PNG or JPEG comes before a TIFF of the same, which is much larger.
static NSString *image_type(NSPasteboard *board) {
    NSString *found = nil;
    for (NSString *name in board.types) {
        if (![[UTType typeWithIdentifier:name] conformsToType:UTTypeImage]) continue;
        if (![name isEqualToString:NSPasteboardTypeTIFF]) return name;
        found = name;
    }
    return found;
}

static void put_image(NSMutableData *out, NSPasteboard *board, NSString *type, bool read) {
    Parcel p = { .kind = UI_PARCEL_IMAGE, .state = read ? UI_PARCEL_UNREADABLE : UI_PARCEL_LISTED };
    NSString *source = @"";
    NSData *data = read ? [board dataForType:type] : nil;
    p.bytes = data.length;
    if (data.length > PARCEL_IMAGE_BYTES) p.state = UI_PARCEL_TOO_LARGE;
    else if (data) {
        CGImageSourceRef image = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (measure_image(image, &p) && p.state == UI_PARCEL_READY) {
            uint64_t id = hold_data(data);
            if (id) source = [NSString stringWithFormat:@"held:%llu", id];
            else p.state = UI_PARCEL_TOO_LARGE;
        }
        if (image) CFRelease(image);
    }
    put_parcel(out, p, source, @"");
}

// The dragged text, or the address of a link that has none.
static NSString *words_on(NSPasteboard *board) {
    NSMutableArray<NSString *> *all = [NSMutableArray array];
    for (NSPasteboardItem *item in board.pasteboardItems) {
        NSString *words = [item stringForType:NSPasteboardTypeString] ?: [item stringForType:NSPasteboardTypeURL];
        if (words.length > 0) [all addObject:words];
    }
    return [all componentsJoinedByString:@"\n"];
}

static void put_words(NSMutableData *out, NSPasteboard *board, bool read) {
    Parcel p = { .kind = UI_PARCEL_WORDS, .state = UI_PARCEL_LISTED };
    NSString *words = read ? words_on(board) : @"";
    p.bytes = [words lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    if (read) p.state = p.bytes > PARCEL_WORDS_BYTES ? UI_PARCEL_TOO_LARGE : p.bytes > 0 ? UI_PARCEL_READY : UI_PARCEL_UNREADABLE;
    put_parcel(out, p, p.state == UI_PARCEL_READY ? words : @"", @"");
}

// The picture on `board` that counts as what is dropped. A browser drags the address of one along with it.
// Other text comes with a picture of itself.
static NSString *dropped_image(NSPasteboard *board) {
    bool link = [board availableTypeFromArray:@[ NSPasteboardTypeURL ]] != nil;
    bool words = [board availableTypeFromArray:@[ NSPasteboardTypeString ]] != nil;
    return link || !words ? image_type(board) : nil;
}

static uint32_t promised_kind(NSFilePromiseReceiver *promise) {
    for (NSString *name in promise.fileTypes) {
        UTType *type = [UTType typeWithIdentifier:name] ?: [UTType typeWithFilenameExtension:name];
        if ([type conformsToType:UTTypeImage]) return UI_PARCEL_IMAGE;
        if ([type conformsToType:UTTypeText]) return UI_PARCEL_TEXT;
    }
    return UI_PARCEL_OTHER;
}

static bool is_film(UTType *type) { return [type conformsToType:UTTypeMovie]; }
static bool promises_film(NSFilePromiseReceiver *promise) {
    for (NSString *name in promise.fileTypes) if (is_film([UTType typeWithIdentifier:name] ?: [UTType typeWithFilenameExtension:name])) return true;
    return false;
}

// The files that another app writes once they are dropped, as Photos and Mail do. None if the board has the files or a
// picture already, or if none is a picture, a film or text: a message of Mail has better words.
static NSArray<NSFilePromiseReceiver *> *promises_on(NSPasteboard *board) {
    if ([board availableTypeFromArray:@[ NSPasteboardTypeFileURL ]] || dropped_image(board)) return @[];
    NSArray<NSFilePromiseReceiver *> *all = [board readObjectsForClasses:@[ NSFilePromiseReceiver.class ] options:@{}];
    bool usable = false;
    for (NSFilePromiseReceiver *promise in all) usable = usable || promised_kind(promise) != UI_PARCEL_OTHER || promises_film(promise);
    if (!usable) return @[];
    return [all subarrayWithRange:NSMakeRange(0, MIN(all.count, PARCELS_MAX))];
}

// A picture's display name travels on the same pasteboard item as its file URL, which may name a cache entry.
static NSPasteboardType const picture_name_type = @"org.blood-ui.picture-name";

// Files come first, then text, then a picture. The caller reads the text of the clipboard itself.
static NSData *parcels_on(NSPasteboard *board, bool read, bool clipboard) {
    NSMutableData *out = [NSMutableData data];
    NSArray<NSURL *> *files = [board readObjectsForClasses:@[ NSURL.class ] options:@{ NSPasteboardURLReadingFileURLsOnlyKey : @YES }];
    for (NSUInteger i = 0; i < MIN(files.count, PARCELS_MAX); i++) {
        NSURL *url = files[i].filePathURL ?: files[i];
        Parcel p = look_at_file(url, read);
        NSString *name = url.lastPathComponent;
        if (clipboard && files.count == 1 && p.kind == UI_PARCEL_IMAGE) {
            NSString *title = [board.pasteboardItems.firstObject stringForType:picture_name_type].lastPathComponent;
            if (title.length && ![title isEqualToString:@"/"] && ![title isEqualToString:@"."] && ![title isEqualToString:@".."]) name = title;
        }
        put_parcel(out, p, [@"file:" stringByAppendingString:url.path ?: @""], name ?: @"");
    }
    if (files.count > 0) return out;
    bool words = [board availableTypeFromArray:@[ NSPasteboardTypeString ]] != nil;
    if (clipboard && words) return out;
    NSString *type = dropped_image(board);
    if (type) { put_image(out, board, type, read); return out; }
    if (clipboard) return out;
    NSArray<NSFilePromiseReceiver *> *promises = promises_on(board);
    for (NSFilePromiseReceiver *promise in promises) put_parcel(out, (Parcel){ .kind = promised_kind(promise), .state = UI_PARCEL_LISTED }, @"", @"");
    if (promises.count > 0) return out;
    if (words || [board availableTypeFromArray:@[ NSPasteboardTypeURL ]]) put_words(out, board, read);
    return out;
}

static NSData *g_pasted, *g_over, *g_landed;
@class UiArrival;
static NSMutableDictionary<NSNumber *, UiArrival *> *g_arrivals;
static NSData *arrived_parcels(uint32_t number);

// Copies the parcels of `from`. Without `out` it only returns their size, and for the clipboard reads them first.
uint64_t blood_ui_parcels(uint64_t host, uint64_t from, uint8_t *out, uint64_t cap) {
    BORROW_SHELL(s, host);
    if (!s) return 0;
    @autoreleasepool {
        if (from == UI_PARCELS_CLIPBOARD && cap == 0uLL) {
            NSPasteboard *board = clipboard_board(s);
            g_pasted = board ? parcels_on(board, true, true) : nil;
        }
        bool arrived = (from & 0xffu) == UI_PARCELS_ARRIVED;
        NSData *wire = arrived ? arrived_parcels((uint32_t)(from >> 8)) : from == UI_PARCELS_CLIPBOARD ? g_pasted : from == UI_PARCELS_OVER ? g_over : g_landed;
        if (out && cap >= wire.length) {
            memcpy(out, wire.bytes, wire.length);
            // Whoever had too little room asks again.
            if (arrived && cap > 0) [g_arrivals removeObjectForKey:@((uint32_t)(from >> 8))];
        }
        return wire.length;
    }
}

// What the files at `paths` are, each after its length. Without `out` it looks at them and only returns the size.
uint64_t blood_ui_look_at(const uint8_t *paths, uint64_t len, uint8_t *out, uint64_t cap) {
    static NSData *looked;
    @autoreleasepool {
        if (cap == 0uLL) {
            NSMutableData *all = [NSMutableData data];
            Wire wire = { .at = paths, .end = paths + len };
            for (uint32_t i = 0; i < PARCELS_MAX && wire.at < wire.end; i++) {
                NSString *path = wire_text(&wire, 4);
                if (wire.bad) break;
                if (!path.absolutePath) continue;
                put_parcel(all, look_at_file([NSURL fileURLWithPath:path], true), [@"file:" stringByAppendingString:path], path.lastPathComponent);
            }
            looked = all;
        } else if (out && cap >= looked.length) memcpy(out, looked.bytes, looked.length);
        return looked.length;
    }
}

// ---- A drag over a window

@class UiCarried, UiDragSource;
static UiDragSource *drag_source(void);
static NSData *parcels_dragged(id source, NSPasteboard *board, bool read);
static uint32_t drag_origin(id source, uint64_t host);
static NSArray<NSString *> *lent_files(id source);
static NSData *paths_on(id source, NSPasteboard *board);
static NSArray<NSFilePromiseReceiver *> *all_promises_on(NSPasteboard *board);
static bool await_files(uint64_t host, NSArray<NSFilePromiseReceiver *> *promises);

// pane_drops_mac.inc
static bool pane_drag_over(uint64_t shell, NSPasteboard *board, id source, uint32_t how, NSInteger number, int32_t x, int32_t y);
static void pane_drag_left(uint64_t shell);
static bool pane_drag_lands(uint64_t shell, NSPasteboard *board, id source, bool *landed);
static bool pane_arrival(uint64_t pane, uint32_t phase, uint32_t number);
static void pane_lent_end(uint64_t pane, uint64_t number, uint32_t takes);
static bool guest_lend_one(uint64_t host, UiCarried *what, NSRect at, CGFloat radius);
static uint64_t guest_lend_files(MacShell *s, uint64_t host, bool movable, const uint8_t *bytes, uint64_t len);

// One pointer, so one drag. `takes` is what the app said about the place the pointer was at last, a UI_TAKES,
// and `how` has UI_DROP_OWN and UI_DROP_COPY.
static struct { uint64_t host; NSInteger number; int32_t x, y; uint32_t how, takes; bool over, promised; } g_drop;

static void push_drop(uint64_t host, uint32_t phase) {
    {
        BORROW_SHELL(s, host);
        if (!s) return;
        inbox_push(s, (HostEvent){ .kind = UI_EV_DROP, .mods = phase | g_drop.how, .a = g_drop.x, .b = g_drop.y, .t_ns = shell_now_ns(s) });
    }
    post_wakeup_event();
}

// How the app takes the drag, or UI_TAKES_NOT when it wants what whoever drags the files doesn't allow. They then don't
// land either: files must never move where the pointer promised a copy.
static uint32_t drop_takes(void) {
    uint32_t takes = g_drop.takes & ~UI_TAKES_PATHS;
    if ((g_drop.takes & UI_TAKES_PATHS) == 0) return takes;
    if (takes == UI_TAKES_MOVE && (g_drop.how & UI_DROP_COPY)) return UI_TAKES_NOT;
    if (takes == UI_TAKES_LINK && !(g_drop.how & UI_DROP_LINKS)) return UI_TAKES_NOT;
    return takes;
}

// The drag is at `at`, in points from the top left of the window. Returns how the app takes it there. The
// app answers after this, so AppKit hears of it when it asks again, a few times a second even at rest.
static uint32_t drop_over(uint64_t host, NSPasteboard *board, id source, uint32_t how, NSInteger number, NSPoint at) {
    double scale = 1.0;
    {
        BORROW_SHELL(s, host);
        if (!s) return UI_TAKES_NOT;
        if (s->ui_scale > 0.0f) scale = 1.0 / (double)s->ui_scale;
    }
    int32_t x = (int32_t)lround(at.x * scale * 16.0), y = (int32_t)lround(at.y * scale * 16.0);
    if (pane_drag_over(host, board, source, how, number, x, y)) return drop_takes();
    bool same = g_drop.over && g_drop.host == host && g_drop.number == number;
    how |= drag_origin(source, host) | (same && g_drop.promised ? UI_DROP_PROMISED : 0u);
    if (same && g_drop.x == x && g_drop.y == y && g_drop.how == how) return drop_takes();
    if (!same) {
        g_drop.host = host;
        g_drop.number = number;
        g_drop.over = true;
        g_drop.takes = UI_TAKES_NOT;
        g_over = parcels_dragged(source, board, false);
        g_drop.promised = !lent_files(source) && all_promises_on(board).count > 0;
        if (g_drop.promised) how |= UI_DROP_PROMISED;
    }
    g_drop.how = how;
    g_drop.x = x;
    g_drop.y = y;
    push_drop(host, UI_DROP_OVER);
    return drop_takes();
}

static void drop_left(uint64_t host) {
    pane_drag_left(host);
    if (!g_drop.over || g_drop.host != host) return;
    g_drop.over = false;
    g_drop.takes = UI_TAKES_NOT;
    push_drop(host, UI_DROP_LEAVE);
}

// ---- Promised files

// They have this long until they begin or go on, as an original may have to come from iCloud first.
#ifndef ARRIVAL_SECONDS
#define ARRIVAL_SECONDS 300
#endif

// One drop of files that are still being written, each promise into a folder of its own.
@interface UiArrival : NSObject
@property uint64_t host;
@property NSURL *folder;
@property NSMutableArray<NSData *> *parcels;
@property NSUInteger expected;
@property uint32_t kind;
@property bool over;
// The files are the app's now, by their paths.
@property bool stays;
@end
@implementation UiArrival
@end

static uint32_t g_arrival_last;
static NSURL *g_arrival_root;

static void forget_arrival_root(void) {
    if (g_arrival_root) [NSFileManager.defaultManager removeItemAtURL:g_arrival_root error:NULL];
    g_arrival_root = nil;
}

// A folder that only this person can read. It is gone when nothing is on its way, or the app quits.
static NSURL *arrival_folder(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{ atexit(forget_arrival_root); });
    if (!g_arrival_root) {
        NSString *name = [@"dropped-" stringByAppendingString:NSUUID.UUID.UUIDString];
        g_arrival_root = [[NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES] URLByAppendingPathComponent:name isDirectory:YES];
    }
    NSURL *folder = [g_arrival_root URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
    NSDictionary *mine = @{ NSFilePosixPermissions : @0700 };
    return [NSFileManager.defaultManager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:mine error:NULL] ? folder : nil;
}

// Reads a file that was written for us, which won't stay. Its bytes are held instead.
static NSData *received_parcel(NSURL *url, uint32_t kind, bool written) {
    Parcel p = { .kind = kind, .state = UI_PARCEL_UNREADABLE };
    NSString *source = @"";
    NSNumber *link = nil;
    [url getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:NULL];
    if (written && url && !link.boolValue) p = look_at_file(url, true);
    if (p.state == UI_PARCEL_READY && (p.kind == UI_PARCEL_IMAGE || p.kind == UI_PARCEL_TEXT)) {
        NSData *data = [NSData dataWithContentsOfURL:url options:0 error:NULL];
        uint64_t id = data ? hold_data(data) : 0;
        if (id) source = [NSString stringWithFormat:@"held:%llu", id];
        else p.state = data ? UI_PARCEL_TOO_LARGE : UI_PARCEL_UNREADABLE;
    }
    NSString *name = url.lastPathComponent ?: @"";
    if (p.state == UI_PARCEL_READY && p.kind == UI_PARCEL_OTHER && is_film([UTType typeWithFilenameExtension:name.pathExtension])) {
        uint64_t id = hold_file(url);
        if (id) source = [NSString stringWithFormat:@"held:%llu", id];
        else p.state = UI_PARCEL_UNREADABLE;
    }
    NSMutableData *out = [NSMutableData data];
    put_parcel(out, p, source, name);
    return out;
}

static void push_arrival(uint64_t host, uint32_t phase, uint32_t number) {
    if (pane_arrival(host, phase, number)) return;
    BORROW_SHELL(s, host);
    if (s) inbox_push(s, (HostEvent){ .kind = UI_EV_DROP, .mods = phase, .a = (int32_t)number, .t_ns = shell_now_ns(s) });
}

static void end_arrival(uint32_t number) {
    UiArrival *arrival = g_arrivals[@(number)];
    if (!arrival || arrival.over) return;
    arrival.over = true;
    while (!arrival.stays && arrival.parcels.count < arrival.expected) [arrival.parcels addObject:received_parcel(nil, arrival.kind, false)];
    // rmdir only takes an empty folder: nothing came.
    if (arrival.stays) rmdir(arrival.folder.fileSystemRepresentation);
    else [NSFileManager.defaultManager removeItemAtURL:arrival.folder error:NULL];
    bool busy = false;
    for (UiArrival *other in g_arrivals.allValues) busy = busy || (!other.over && !other.stays);
    if (!busy) forget_arrival_root();
    push_arrival(arrival.host, UI_DROP_ARRIVE, number);
    post_wakeup_event();
}

static NSData *arrived_parcels(uint32_t number) {
    UiArrival *arrival = g_arrivals[@(number)];
    if (!arrival.over) return nil;
    NSMutableData *out = [NSMutableData data];
    for (NSData *parcel in arrival.parcels) [out appendData:parcel];
    return out;
}

typedef void (^UiPromiseReader)(NSURL *url, NSError *error);
static bool write_private_promise(NSURL *folder, NSOperationQueue *queue, UiPromiseReader reader);
static void end_lent(uint32_t takes);
static uint64_t arrived_bytes(NSURL *folder);
static void watch_arrival(uint32_t number, NSURL *folder, uint64_t before);

// Asks for the files. The window goes on meanwhile, and hears of them with UI_DROP_ARRIVE.
static bool await_promises(uint64_t host, NSArray<NSFilePromiseReceiver *> *promises) {
    static NSOperationQueue *queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        queue = [[NSOperationQueue alloc] init];
        queue.qualityOfService = NSQualityOfServiceUserInitiated;
        queue.maxConcurrentOperationCount = 1;
    });
    UiArrival *arrival = [[UiArrival alloc] init];
    arrival.host = host;
    arrival.folder = arrival_folder();
    if (!arrival.folder) return false;
    arrival.parcels = [NSMutableArray array];
    arrival.kind = promised_kind(promises[0]);
    uint32_t number = ++g_arrival_last;
    if (!g_arrivals) g_arrivals = [NSMutableDictionary dictionary];
    g_arrivals[@(number)] = arrival;
    for (NSUInteger i = 0; i < promises.count; i++) {
        NSFilePromiseReceiver *promise = promises[i];
        uint32_t kind = promised_kind(promise);
        NSURL *folder = [arrival.folder URLByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)i] isDirectory:YES];
        [NSFileManager.defaultManager createDirectoryAtURL:folder withIntermediateDirectories:NO attributes:nil error:NULL];
        UiPromiseReader reader = ^(NSURL *url, NSError *error) {
            NSData *parcel = received_parcel(url, kind, error == nil);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (arrival.over) return;
                [arrival.parcels addObject:parcel];
                if (arrival.parcels.count >= arrival.expected) end_arrival(number);
            });
        };
        if (!write_private_promise(folder, queue, reader)) [promise receivePromisedFilesAtDestination:folder options:@{} operationQueue:queue reader:reader];
        arrival.expected += MAX(promise.fileNames.count, 1u);
    }
    push_arrival(host, UI_DROP_AWAIT, number);
    post_wakeup_event();
    watch_arrival(number, arrival.folder, arrived_bytes(arrival.folder));
    return true;
}

// Whether files that stay are still being written.
static bool files_to_come(void) {
    for (UiArrival *arrival in g_arrivals.allValues) if (arrival.stays && !arrival.over) return true;
    return false;
}

// For tests: lets promised files arrive for up to `wait_ms`. Returns whether the folder for them is gone.
uint64_t blood_ui_arrive_private(uint64_t wait_ms) {
    NSString *root = g_arrival_root.path;
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:(double)wait_ms / 1000.0];
    while ((g_arrival_root || files_to_come()) && until.timeIntervalSinceNow > 0) {
        @autoreleasepool { [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]]; }
    }
    return root && ![NSFileManager.defaultManager fileExistsAtPath:root];
}

static bool drop_lands(uint64_t host, NSPasteboard *board, id source) {
    bool landed = false;
    if (pane_drag_lands(host, board, source, &landed)) return landed;
    if (!g_drop.over || g_drop.host != host || !drop_takes()) { drop_left(host); return false; }
    bool paths = (g_drop.takes & UI_TAKES_PATHS) != 0;
    g_drop.over = false;
    g_drop.takes = UI_TAKES_NOT;
    NSArray<NSFilePromiseReceiver *> *promises = source == drag_source() ? @[] : paths ? all_promises_on(board) : promises_on(board);
    if (promises.count > 0) {
        if (paths ? await_files(host, promises) : await_promises(host, promises)) return true;
        push_drop(host, UI_DROP_LEAVE);
        return false;
    }
    // The board is only ours until this returns.
    g_landed = paths ? paths_on(source, board) : parcels_dragged(source, board, true);
    push_drop(host, UI_DROP_LAND);
    return true;
}

uint64_t blood_ui_answer_drop(uint64_t host, uint64_t takes) {
    if (!g_drop.over || g_drop.host != host) return 0;
    g_drop.takes = (takes & ~(uint64_t)UI_TAKES_PATHS) <= UI_TAKES_LINK ? (uint32_t)takes : UI_TAKES_NOT;
    BORROW_SHELL(s, host);
    if (s && s->in_pane) (void)guest_say((PaneSays){ .kind = PANE_TAKES, .a = g_drop.takes, .b = g_drop.number }, NULL, 0);
    return 1;
}

// For tests: what AppKit does with a drag that carries the private board. Returns how the app takes it.
// With UI_DROP_OWN it is what a window of the app lent out last, and with UI_DROP_COPY Option is held.
uint64_t blood_ui_drag_private(uint64_t host, uint64_t phase, float x, float y) {
    if (!g_private_board) return 0;
    id source = (phase & UI_DROP_OWN) ? drag_source() : nil;
    uint32_t how = (uint32_t)phase & (UI_DROP_COPY | UI_DROP_OPT | UI_DROP_CMD | UI_DROP_CTRL | UI_DROP_LINKS);
    phase &= 7u;
    if (phase == UI_DROP_OVER) return drop_over(host, g_private_board, source, how, g_private_board.changeCount, NSMakePoint(x, y));
    uint32_t takes = drop_takes();
    bool landed = phase == UI_DROP_LAND && drop_lands(host, g_private_board, source);
    if (!landed) drop_left(host);
    if (source) end_lent(landed ? takes : UI_TAKES_NOT);
    if (landed) return 1;
    return 0;
}

static NSDragOperation drop_operation(NSView *view, uint64_t host, id<NSDraggingInfo> drag) {
    NSPoint at = [view convertPoint:drag.draggingLocation fromView:nil];
    // The keys that are held narrow this down: with Option it is only a copy.
    NSDragOperation offered = drag.draggingSourceOperationMask;
    NSEventModifierFlags keys = NSEvent.modifierFlags;
    // With Command alone macOS offers a move as "generic".
    bool generic = (keys & NSEventModifierFlagCommand) && (offered & NSDragOperationGeneric);
    bool copies = (offered & NSDragOperationMove) == 0 && !generic;
    uint32_t how = (copies ? UI_DROP_COPY : 0u) | ((offered & NSDragOperationLink) ? UI_DROP_LINKS : 0u) | ((keys & NSEventModifierFlagOption) ? UI_DROP_OPT : 0u)
        | ((keys & NSEventModifierFlagCommand) ? UI_DROP_CMD : 0u) | ((keys & NSEventModifierFlagControl) ? UI_DROP_CTRL : 0u);
    uint32_t takes = drop_over(host, drag.draggingPasteboard, drag.draggingSource, how, drag.draggingSequenceNumber, at);
    if (takes == UI_TAKES_NOT) return NSDragOperationNone;
    if (takes == UI_TAKES_MOVE && !copies) return (offered & NSDragOperationMove) ? NSDragOperationMove : NSDragOperationGeneric;
    if (takes == UI_TAKES_LINK) return NSDragOperationLink;
    if (g_drop.takes & UI_TAKES_PATHS) return offered & NSDragOperationCopy;
    return (offered & NSDragOperationCopy) ? NSDragOperationCopy : offered & NSDragOperationGeneric;
}

static void take_drops(NSView *view) {
    NSArray *types = @[ NSPasteboardTypeFileURL, NSPasteboardTypeString, NSPasteboardTypeURL, NSPasteboardTypePNG, NSPasteboardTypeTIFF ];
    types = [types arrayByAddingObjectsFromArray:NSFilePromiseReceiver.readableDraggedTypes];
    [view registerForDraggedTypes:[types arrayByAddingObjectsFromArray:NSImage.imageTypes]];
}

@implementation UiMetalView (Drops)
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)drag { return drop_operation(self, self.shellHandle, drag); }
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)drag { return drop_operation(self, self.shellHandle, drag); }
- (void)draggingExited:(id<NSDraggingInfo>)drag { (void)drag; drop_left(self.shellHandle); }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)drag { return drop_lands(self.shellHandle, drag.draggingPasteboard, drag.draggingSource); }
@end

// ---- Files and pictures for other apps

// The longest side of a picture that is painted for another app.
#define CARRIED_SIDE 8192u

// The name of an image as a file has it, without its ending.
static NSString *image_stem(NSString *title, NSString *otherwise) {
    if (!title) return otherwise;
    NSString *name = [title stringByReplacingOccurrencesOfString:@"/" withString:@"-"];
    name = [[name stringByReplacingOccurrencesOfString:@":" withString:@"-"] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if ([[UTType typeWithFilenameExtension:name.pathExtension] conformsToType:UTTypeImage]) name = name.stringByDeletingPathExtension;
    while ([name hasPrefix:@"."]) name = [name substringFromIndex:1];
    return name.length ? name : otherwise;
}

// One file, picture or text on its way out. It keeps the bytes of a held one, which may be released before they are asked for.
@interface UiCarried : NSObject <NSPasteboardItemDataProvider, NSFilePromiseProviderDelegate>
@property NSString *source, *name;
@property uint32_t width, height;
@property NSData *data;
// Dragged text, and the lines it covers, rects of the node it comes from.
@property NSString *words;
@property NSArray<NSValue *> *lines;
@end

@implementation UiCarried
// The file, if it is one and still there.
- (NSURL *)file {
    if (![self.source hasPrefix:@"file:"]) return nil;
    NSURL *url = [NSURL fileURLWithPath:[self.source substringFromIndex:strlen("file:")]];
    struct stat info;
    return stat(url.fileSystemRepresentation, &info) == 0 && S_ISREG(info.st_mode) ? url : nil;
}
- (CGImageRef)newImage CF_RETURNS_RETAINED {
    NSURL *file = self.file;
    CGImageSourceRef source = self.data ? CGImageSourceCreateWithData((__bridge CFDataRef)self.data, NULL)
        : file ? CGImageSourceCreateWithURL((__bridge CFURLRef)file, NULL) : NULL;
    uint32_t most = MAX(self.width, self.height);
    if (!source) {
        CGFloat fit = most > CARRIED_SIDE ? (CGFloat)CARRIED_SIDE / most : 1.0;
        return ui_picture_image(self.source.UTF8String, (uint32_t)lround(self.width * fit), (uint32_t)lround(self.height * fit));
    }
    NSDictionary *how = @{ (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES, (id)kCGImageSourceCreateThumbnailWithTransform : @YES,
        (id)kCGImageSourceThumbnailMaxPixelSize : @(MIN(most, CARRIED_SIDE)) };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)how);
    CFRelease(source);
    return image;
}
- (NSData *)png {
    static const uint8_t mark[] = { 0x89, 'P', 'N', 'G' };
    if (self.data.length > sizeof mark && memcmp(self.data.bytes, mark, sizeof mark) == 0) return self.data;
    CGImageRef image = [self newImage];
    if (!image) return nil;
    NSData *png = [[[NSBitmapImageRep alloc] initWithCGImage:image] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    CGImageRelease(image);
    return png;
}
// In another format, or nil if macOS can't write that one.
- (NSData *)as:(UTType *)type {
    NSMutableData *out = [NSMutableData data];
    CGImageRef image = [self newImage];
    CGImageDestinationRef to = image ? CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out, (__bridge CFStringRef)type.identifier, 1, NULL) : NULL;
    if (to) CGImageDestinationAddImage(to, image, NULL);
    bool good = to && CGImageDestinationFinalize(to);
    if (to) CFRelease(to);
    CGImageRelease(image);
    return good ? out : nil;
}
- (void)pasteboard:(NSPasteboard *)board item:(NSPasteboardItem *)item provideDataForType:(NSPasteboardType)type {
    (void)board;
    NSData *png = [self png];
    if (png) [item setData:png forType:type];
}
- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)provider fileNameForType:(NSString *)type {
    (void)provider;
    if (is_film([UTType typeWithIdentifier:type])) return self.name;
    return [image_stem(self.name, @"Image") stringByAppendingPathExtension:@"png"];
}
- (void)filePromiseProvider:(NSFilePromiseProvider *)provider writePromiseToURL:(NSURL *)url completionHandler:(void (^)(NSError *))done {
    NSError *error = nil;
    if (is_film([UTType typeWithIdentifier:provider.fileType])) {
        [NSFileManager.defaultManager copyItemAtURL:self.file toURL:url error:&error];
        done(error);
        return;
    }
    NSData *png = [self png];
    if (!png) error = [NSError errorWithDomain:NSCocoaErrorDomain code:NSFileWriteUnknownError userInfo:nil];
    else [png writeToURL:url options:0 error:&error];
    done(error);
}
- (NSOperationQueue *)operationQueueForFilePromiseProvider:(NSFilePromiseProvider *)provider {
    (void)provider;
    static NSOperationQueue *queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        queue = [[NSOperationQueue alloc] init];
        queue.qualityOfService = NSQualityOfServiceUserInitiated;
    });
    return queue;
}
@end

// So many pixels are converted as the drag begins. AppKit won't ask a promise for them later.
#define CARRIED_AT_ONCE (4096u * 4096u)

// A file that is written where it is dropped. Apps that want pixels rather than a file get those.
@interface UiPromise : NSFilePromiseProvider
@end
@implementation UiPromise
- (NSArray<NSPasteboardType> *)writableTypesForPasteboard:(NSPasteboard *)board {
    NSArray<NSPasteboardType> *types = [super writableTypesForPasteboard:board];
    UiCarried *what = (UiCarried *)self.delegate;
    if (what.width == 0 || (uint64_t)what.width * what.height > CARRIED_AT_ONCE) return types;
    return [types arrayByAddingObject:NSPasteboardTypePNG];
}
- (NSPasteboardWritingOptions)writingOptionsForType:(NSPasteboardType)type pasteboard:(NSPasteboard *)board {
    if ([type isEqualToString:NSPasteboardTypePNG]) return 0;
    return [super writingOptionsForType:type pasteboard:board];
}
- (id)pasteboardPropertyListForType:(NSPasteboardType)type {
    if ([type isEqualToString:NSPasteboardTypePNG]) return [(UiCarried *)self.delegate png];
    return [super pasteboardPropertyListForType:type];
}
@end

// Reads a `CarriedHead`, the source and the name, and for text how many lines it has and a `DraggedLine` for each.
static UiCarried *carried_from(const uint8_t *bytes, uint64_t len) {
    if (!bytes) return nil;
    Wire wire = { .at = bytes, .end = bytes + len };
    UiCarried *what = [[UiCarried alloc] init];
    CarriedHead head;
    wire_struct(&wire, &head, sizeof head);
    what.width = head.width;
    what.height = head.height;
    what.source = wire_text(&wire, 4);
    what.name = wire_text(&wire, 4);
    if (head.kind == UI_PARCEL_WORDS) {
        what.words = what.source;
        what.source = @"";
        NSMutableArray<NSValue *> *lines = [NSMutableArray array];
        for (uint32_t n = wire_number(&wire, 4); n > 0 && !wire.bad; n--) {
            DraggedLine line;
            wire_struct(&wire, &line, sizeof line);
            [lines addObject:[NSValue valueWithRect:NSMakeRect(line.x, line.y, line.w, line.h)]];
        }
        what.lines = lines;
    }
    if ([what.source hasPrefix:@"held:"]) what.data = held_data(strtoull(what.source.UTF8String + strlen("held:"), NULL, 10));
    return wire.bad ? nil : what;
}

static UiPromise *promise_of(UiCarried *what) {
    UTType *own = [UTType typeWithFilenameExtension:what.file.pathExtension ?: @""];
    UiPromise *promise = [[UiPromise alloc] initWithFileType:is_film(own) ? own.identifier : UTTypePNG.identifier delegate:what];
    // The delegate is weak, and the file is written after the drag is over.
    promise.userInfo = what;
    return promise;
}

// The last promise on the private board.
static UiPromise *g_private_promise;

// AppKit only lets a real drag receive files. For the private board this does what the other app would.
static bool write_private_promise(NSURL *folder, NSOperationQueue *queue, UiPromiseReader reader) {
    if (!g_private_board) return false;
    UiPromise *promise = g_private_promise;
    UiCarried *what = promise.userInfo;
    [queue addOperationWithBlock:^{
        NSURL *url = [folder URLByAppendingPathComponent:[what filePromiseProvider:promise fileNameForType:promise.fileType]];
        [what filePromiseProvider:promise writePromiseToURL:url completionHandler:^(NSError *error) { reader(url, error); }];
    }];
    return true;
}

// For tests: puts on the private board what a drag of a picture without a file carries.
uint64_t blood_ui_promise_private(const uint8_t *bytes, uint64_t len) {
    @autoreleasepool {
        UiCarried *what = carried_from(bytes, len);
        if (!g_private_board || !what) return 0;
        [g_private_board clearContents];
        g_private_promise = promise_of(what);
        return [g_private_board writeObjects:@[ g_private_promise ]];
    }
}

static bool copy_carried(NSPasteboard *board, UiCarried *what) {
    NSURL *file = what.file;
    NSPasteboardItem *item = [[NSPasteboardItem alloc] init];
    if (file) [item setString:file.absoluteString forType:NSPasteboardTypeFileURL];
    bool picture = what.width > 0 && what.height > 0;
    if (!file && !(picture && (what.data || ![what.source hasPrefix:@"held:"]))) return false;
    if (file && picture) [item setString:what.name.length ? what.name : @"Image.png" forType:picture_name_type];
    if (picture) [item setDataProvider:what forTypes:@[ NSPasteboardTypePNG ]];
    [board clearContents];
    return [board writeObjects:@[ item ]];
}

// The source outlives the window that the drag began in, and so gives the run loop back in any case.
@interface UiDragSource : NSObject <NSDraggingSource>
@property uint64_t host;
@property UiCarried *carried;
// Or files, by their paths, with the number of the drag. `movable` when they may leave their folder.
@property NSArray<NSString *> *files;
@property uint64_t number;
@property bool movable;
@end
@implementation UiDragSource
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    (void)session;
    if (self.files) {
        if (self.movable) {
            return NSDragOperationCopy | NSDragOperationLink | NSDragOperationGeneric | NSDragOperationMove | NSDragOperationDelete;
        }
        // Between a copy and a link the Finder takes the link, and an alias is nothing without its original.
        bool stays = context == NSDraggingContextWithinApplication;
        return stays ? NSDragOperationCopy | NSDragOperationLink : NSDragOperationCopy;
    }
    // Text moves within its editor.
    bool moves = self.carried.words && context == NSDraggingContextWithinApplication;
    return moves ? NSDragOperationCopy | NSDragOperationMove : NSDragOperationCopy;
}
- (void)draggingSession:(NSDraggingSession *)session willBeginAtPoint:(NSPoint)at {
    (void)session;
    (void)at;
    g_cursor_dragged_out = true;
    share_loop();
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)at operation:(NSDragOperation)operation {
    (void)session;
    (void)at;
    end_lent((operation & NSDragOperationDelete) ? UI_LENT_DELETE : (operation & (NSDragOperationMove | NSDragOperationGeneric)) ? UI_TAKES_MOVE
        : (operation & NSDragOperationLink) ? UI_TAKES_LINK : (operation & NSDragOperationCopy) ? UI_TAKES_COPY : UI_TAKES_NOT);
    unshare_loop();
    g_cursor_dragged_out = false;
    cursor_apply_soon();
    push_pointer(self.host);
    // A promise may still be written: its provider holds what it needs.
    self.carried = nil;
}
@end

static UiDragSource *drag_source(void) {
    static UiDragSource *source;
    if (!source) source = [[UiDragSource alloc] init];
    return source;
}

static uint32_t drag_origin(id source, uint64_t host) {
    return source == drag_source() && drag_source().host == host ? UI_DROP_OWN : 0u;
}

// A picture that a window of this app lent out arrives as it is there. The board only has a PNG of it.
static NSData *parcels_dragged(id source, NSPasteboard *board, bool read) {
    // Their names say enough until somebody takes them.
    if (lent_files(source) && !read) return paths_on(source, board);
    UiCarried *what = source == drag_source() ? drag_source().carried : nil;
    if (!what || what.file || what.width == 0) return parcels_on(board, read, false);
    Parcel p = { .kind = UI_PARCEL_IMAGE, .state = read ? UI_PARCEL_READY : UI_PARCEL_LISTED, .width = what.width, .height = what.height, .bytes = what.data.length };
    NSString *held = what.source;
    if (read && what.data) {
        // Whoever lent it may release it first.
        uint64_t id = hold_data(what.data);
        held = [NSString stringWithFormat:@"held:%llu", id];
        if (id == 0) p.state = UI_PARCEL_TOO_LARGE;
    }
    NSMutableData *out = [NSMutableData data];
    put_parcel(out, p, held, what.name);
    return out;
}

// What Metal shows, with `scale` pixels to a point of the view.
static CGImageRef new_shown(MacShell *s, CGFloat *scale) CF_RETURNS_RETAINED {
    uint64_t size = ui_metal_read_pixels(s->metal, NULL, 0);
    size_t w = (size_t)(size >> 32), h = (size_t)(size & UINT32_MAX);
    *scale = NSWidth(s->metal_view.bounds) > 0 ? w / NSWidth(s->metal_view.bounds) : 0;
    NSMutableData *pixels = w > 0 && h > 0 && *scale > 0 ? [NSMutableData dataWithLength:w * h * 4] : nil;
    if (!pixels || ui_metal_read_pixels(s->metal, pixels.mutableBytes, pixels.length) == 0uLL) return NULL;
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)pixels);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGImageRef all = CGImageCreate(w, h, 8, 32, w * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | (CGBitmapInfo)kCGBitmapByteOrder32Little,
        provider, NULL, false, kCGRenderingIntentDefault);
    CGColorSpaceRelease(space);
    CGDataProviderRelease(provider);
    return all;
}

// What Metal shows at `at`, a rect of the view, inside `shape`, a path from its corner.
static NSImage *picture_of(MacShell *s, NSRect at, NSBezierPath *shape) {
    CGFloat scale = 0;
    CGImageRef all = new_shown(s, &scale);
    CGRect crop = CGRectMake(at.origin.x * scale, at.origin.y * scale, at.size.width * scale, at.size.height * scale);
    CGImageRef part = all ? CGImageCreateWithImageInRect(all, crop) : NULL;
    CGImageRelease(all);
    if (!part) return nil;
    NSImage *flat = [[NSImage alloc] initWithCGImage:part size:at.size];
    CGImageRelease(part);
    return [NSImage imageWithSize:at.size flipped:YES drawingHandler:^BOOL(NSRect box) {
        [shape addClip];
        [flat drawInRect:box fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1.0 respectFlipped:YES hints:nil];
        return YES;
    }];
}

static id<NSPasteboardWriting> writer_of(UiCarried *what) {
    if (what.words) return what.words.length ? what.words : nil;
    NSURL *file = what.file;
    return file ? (id<NSPasteboardWriting>)file : what.width > 0 && what.height > 0 ? promise_of(what) : nil;
}

// For tests: a drag that only blood_ui_drag_private moves.
static bool lend_privately(uint64_t host, UiCarried *what) {
    id<NSPasteboardWriting> writer = writer_of(what);
    if (!writer) return false;
    drag_source().host = host;
    drag_source().carried = what;
    drag_source().files = nil;
    [g_private_board clearContents];
    return [g_private_board writeObjects:@[ writer ]];
}

static bool drag_carried(uint64_t host, UiCarried *what, NSRect at, CGFloat radius) {
    BORROW_SHELL(s, host);
    if (s && s->in_pane) return guest_lend_one(host, what, at, radius);
    if (s && s->headless && g_private_board) return lend_privately(host, what);
    // Without a pressed button there is nothing to hold on to, and a menu has the pointer for itself.
    if (!s || s->headless || !s->window || !s->metal_view || (NSEvent.pressedMouseButtons & 1u) == 0 || menu_is_tracking()) return false;
    NSView *view = s->metal_view;
    id<NSPasteboardWriting> writer = writer_of(what);
    if (!writer) return false;
    CGFloat scale = s->ui_scale > 0.0f ? (CGFloat)s->ui_scale : 1.0;
    // Selected text is lifted line by line, as far as it shows.
    NSRect whole = what.words ? NSZeroRect : at;
    for (NSValue *line in what.lines) whole = NSUnionRect(whole, NSIntersectionRect(NSOffsetRect(line.rectValue, at.origin.x, at.origin.y), at));
    if (NSIsEmptyRect(whole)) return false;
    NSRect frame = NSMakeRect(whole.origin.x * scale, whole.origin.y * scale, whole.size.width * scale, whole.size.height * scale);
    NSRect box = { NSZeroPoint, frame.size };
    NSBezierPath *shape = what.words ? [NSBezierPath bezierPath] : [NSBezierPath bezierPathWithRoundedRect:box xRadius:radius * scale yRadius:radius * scale];
    for (NSValue *line in what.lines) {
        NSRect r = NSOffsetRect(line.rectValue, at.origin.x - whole.origin.x, at.origin.y - whole.origin.y);
        [shape appendBezierPathWithRect:NSMakeRect(r.origin.x * scale, r.origin.y * scale, r.size.width * scale, r.size.height * scale)];
    }
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:writer];
    [item setDraggingFrame:frame contents:picture_of(s, frame, shape)];
    NSEvent *press = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged location:s->window.mouseLocationOutsideOfEventStream modifierFlags:NSEvent.modifierFlags
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:s->window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1.0];
    UiDragSource *source = drag_source();
    source.host = host;
    source.carried = what;
    source.files = nil;
    [NSApp preventWindowOrdering];
    NSDraggingSession *session = [view beginDraggingSessionWithItems:@[ item ] event:press source:source];
    session.animatesToStartingPositionsOnCancelOrFail = YES;
    return session != nil;
}

// Copies the parcel in `wire` (see carried_from), or with a `radius` of 0 or more starts
// to drag it from the rect, in points. The Mac beeps if it can't be copied.
// Writes what is held to a file, in a folder that only this person can open. The ending of `path` says what it becomes:
// the same as it came, or another format.
uint64_t blood_ui_save_parcel(uint64_t id, const uint8_t *path, uint64_t len) {
    @autoreleasepool {
        NSString *to = [[NSString alloc] initWithBytes:path length:len encoding:NSUTF8StringEncoding];
        if (!to.absolutePath) return 0;
        NSFileManager *files = NSFileManager.defaultManager;
        NSDictionary *own = @{ NSFilePosixPermissions : @0700 };
        UTType *wanted = [UTType typeWithFilenameExtension:to.pathExtension];
        NSURL *film = held_thing(id, NSURL.class);
        if (film) {
            if (![wanted isEqual:[UTType typeWithFilenameExtension:film.pathExtension]]) return 0;
            if (![files createDirectoryAtPath:to.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:own error:NULL]) return 0;
            return [files copyItemAtURL:film toURL:[NSURL fileURLWithPath:to] error:NULL];
        }
        UiCarried *what = [[UiCarried alloc] init];
        what.data = held_data(id);
        if (!what.data) return 0;
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)what.data, NULL);
        Parcel p = { 0 };
        bool measured = measure_image(source, &p);
        UTType *is = measured ? [UTType typeWithIdentifier:(__bridge NSString *)CGImageSourceGetType(source)] : nil;
        if (source) CFRelease(source);
        if (!measured || !wanted) return 0;
        what.width = p.width;
        what.height = p.height;
        NSData *bytes = [wanted isEqual:is] ? what.data : [wanted isEqual:UTTypePNG] ? [what png] : [what as:wanted];
        if (!bytes || ![files createDirectoryAtPath:to.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:own error:NULL]) return 0;
        return [bytes writeToFile:to options:NSDataWritingAtomic error:NULL];
    }
}

uint64_t blood_ui_send_parcel(uint64_t host, float x, float y, float w, float h, float radius, const uint8_t *bytes, uint64_t len) {
    if (![NSThread isMainThread]) return 0;
    @autoreleasepool {
        UiCarried *what = carried_from(bytes, len);
        if (!what) return 0;
        if (radius >= 0.0f) return drag_carried(host, what, NSMakeRect(x, y, w, h), radius);
        BORROW_SHELL(s, host);
        NSPasteboard *board = s ? clipboard_board(s) : nil;
        bool copied = board && copy_carried(board, what);
        if (!copied && s && s->window && !s->headless) NSBeep();
        return copied;
    }
}

#include "file_drags_mac.inc"
#include "pane_drops_mac.inc"

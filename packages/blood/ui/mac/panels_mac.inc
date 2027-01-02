// The share sheet and Quick Look, for files. Included by shell_mac.m, after pane_drops_mac.inc.
//
// Both belong to a window with the keyboard. An app in a pane has none, so it sends what it wants to the process with
// the window. That one shows the panel and says what happens in it. Everything here is on the main thread.
#import <Quartz/Quartz.h>
#include "host_numbers_mac.h"

enum { PANEL_FILES_MAX = 10000 };

// Whoever opened a panel: a pane, or 0 for this process, and its number there.
typedef struct PanelOwner { uint64_t pane, ticket; } PanelOwner;

static bool same_owner(PanelOwner a, PanelOwner b) { return a.pane == b.pane && a.ticket == b.ticket; }

// For this process: the kind, the ticket, what happened and a number.
static NSMutableArray<NSArray<NSNumber *> *> *g_panel_news;

static void panel_keep(PanelKind kind, uint64_t ticket, uint64_t what, uint64_t number) {
    if (!g_panel_news) g_panel_news = [NSMutableArray array];
    [g_panel_news addObject:@[ @(kind), @(ticket), @(what), @(number) ]];
    post_wakeup_event();
}

static void panel_tell(PanelKind kind, PanelOwner owner, uint64_t what, uint64_t number) {
    if (owner.pane) (void)pane_say(pane_of(owner.pane), (PaneSays){ .kind = PANE_PANEL_NEWS, .a = kind | (int64_t)what << 8, .b = (int64_t)owner.ticket, .c = (int64_t)number }, NULL, 0);
    else panel_keep(kind, owner.ticket, what, number);
}

/// A file with its place, from the top left of the window. The place is empty when nobody knows it.
@interface UiPanelFile : NSObject <QLPreviewItem>
@property NSURL *url;
@property NSRect from;
@end
@implementation UiPanelFile
- (NSURL *)previewItemURL { return self.url; }
@end

// What lend_wire of file_drop.blood wrote.
static NSArray<UiPanelFile *> *panel_files(const uint8_t *bytes, size_t len, NSPoint offset) {
    NSMutableArray<UiPanelFile *> *files = [NSMutableArray array];
    Wire wire = { .at = bytes, .end = bytes + len };
    uint32_t count = wire_number(&wire, 4);
    for (uint32_t n = MIN(count, PANEL_FILES_MAX); n > 0 && !wire.bad; n--) {
        LentFile lent;
        NSRect at = wire_lent_file(&wire, &lent);
        NSString *path = wire_text_of(&wire, lent.path_bytes);
        if (wire.bad || !path.isAbsolutePath) continue;
        UiPanelFile *file = [[UiPanelFile alloc] init];
        file.url = [NSURL fileURLWithPath:path];
        file.from = NSIsEmptyRect(at) ? NSZeroRect : NSOffsetRect(at, offset.x, offset.y);
        [files addObject:file];
    }
    return wire.bad ? @[] : files;
}

// ---- The share sheet

/// One offer. It ends once, whatever macOS says afterwards.
@interface UiOffer : NSObject <NSSharingServicePickerDelegate>
@property NSSharingServicePicker *picker;
@property PanelOwner owner;
@property bool over;
@end
// The last one. The picker holds its delegate weakly.
static UiOffer *g_offer;

@implementation UiOffer
- (void)endChosen:(bool)chosen {
    if (self.over) return;
    self.over = true;
    panel_tell(PANEL_SHARE, self.owner, chosen ? NEWS_CHOSEN : NEWS_ENDED, 0);
}
- (void)sharingServicePicker:(NSSharingServicePicker *)picker didChooseSharingService:(NSSharingService *)service {
    (void)picker;
    [self endChosen:service != nil];
}
@end

static void end_offer(void) {
    // It ends first, so that the answers come in order.
    UiOffer *before = g_offer;
    [before endChosen:false];
    [before.picker close];
}

// Beside the place of the first file.
static void share_files(NSWindow *window, PanelOwner owner, NSArray<UiPanelFile *> *files) {
    end_offer();
    g_offer = [[UiOffer alloc] init];
    g_offer.owner = owner;
    NSView *view = window.contentView;
    if (files.count == 0 || !view || !window.isKeyWindow) { [g_offer endChosen:false]; return; }
    g_offer.picker = [[NSSharingServicePicker alloc] initWithItems:[files valueForKey:@"url"]];
    g_offer.picker.delegate = g_offer;
    NSRect r = files[0].from;
    if (NSIsEmptyRect(r)) {
        NSPoint pointer = [view convertPoint:window.mouseLocationOutsideOfEventStream fromView:nil];
        r.origin = view.flipped ? pointer : NSMakePoint(pointer.x, NSHeight(view.bounds) - pointer.y);
    }
    CGFloat w = MAX(NSWidth(r), 1), h = MAX(NSHeight(r), 1);
    NSRect at = NSMakeRect(NSMinX(r), view.flipped ? NSMinY(r) : NSHeight(view.bounds) - NSMinY(r) - h, w, h);
    [g_offer.picker showRelativeToRect:at ofView:view preferredEdge:view.flipped ? NSRectEdgeMaxY : NSRectEdgeMinY];
}

// ---- Quick Look

// Few apps ever look at a file, and the framework is large, so it comes with the first look.
static Class preview_class(void) {
    static Class found;
    if (!found && [[NSBundle bundleWithPath:@"/System/Library/Frameworks/Quartz.framework"] load]) found = NSClassFromString(@"QLPreviewPanel");
    return found;
}

/// The panel looks for whoever controls it along the responders of the window in front, so this stands behind one.
@interface UiPreviewer : NSResponder <QLPreviewPanelDataSource, QLPreviewPanelDelegate>
@property NSArray<UiPanelFile *> *files;
@property (weak) NSWindow *window;
@property bool open;
/// Whoever opened it last.
@property PanelOwner owner;
/// The app itself goes to another file, which is no news to it.
@property bool quiet;
/// The one in sight, as the app knows. macOS can say the same twice.
@property NSInteger at;
@end
static UiPreviewer *g_previewer;

@implementation UiPreviewer
- (void)standBehind:(NSWindow *)window {
    if (self.window == window) return;
    if (self.window.nextResponder == self) self.window.nextResponder = self.nextResponder;
    self.nextResponder = window.nextResponder;
    window.nextResponder = self;
    self.window = window;
}
- (void)ended {
    if (!self.open) return;
    self.open = false;
    panel_tell(PANEL_PREVIEW, self.owner, NEWS_ENDED, 0);
}
- (void)attach:(QLPreviewPanel *)panel {
    if (panel.dataSource == self) return;
    panel.dataSource = self;
    panel.delegate = self;
    [panel addObserver:self forKeyPath:@"currentPreviewItemIndex" options:0 context:NULL];
}
- (void)detach:(QLPreviewPanel *)panel {
    if (panel.dataSource != self) return;
    [panel removeObserver:self forKeyPath:@"currentPreviewItemIndex"];
    panel.dataSource = nil;
    panel.delegate = nil;
}
- (BOOL)acceptsPreviewPanelControl:(QLPreviewPanel *)panel {
    (void)panel;
    return self.open;
}
- (void)beginPreviewPanelControl:(QLPreviewPanel *)panel { [self attach:panel]; }
- (void)endPreviewPanelControl:(QLPreviewPanel *)panel {
    [self detach:panel];
    // Another window came to the front, and its files are others.
    if (panel.visible) [panel orderOut:nil];
    [self ended];
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    (void)path;
    (void)change;
    (void)context;
    NSInteger at = ((QLPreviewPanel *)object).currentPreviewItemIndex;
    if (self.quiet || !self.open || at == self.at || self.files.count < 2 || at < 0 || (NSUInteger)at >= self.files.count) return;
    self.at = at;
    panel_tell(PANEL_PREVIEW, self.owner, NEWS_TURNED, (uint64_t)at);
}
- (NSInteger)numberOfPreviewItemsInPreviewPanel:(QLPreviewPanel *)panel {
    (void)panel;
    return (NSInteger)self.files.count;
}
- (id<QLPreviewItem>)previewPanel:(QLPreviewPanel *)panel previewItemAtIndex:(NSInteger)index {
    (void)panel;
    return index >= 0 && (NSUInteger)index < self.files.count ? self.files[(NSUInteger)index] : nil;
}
- (BOOL)previewPanel:(QLPreviewPanel *)panel handleEvent:(NSEvent *)event {
    (void)panel;
    // Among several files the panel goes to the next one itself.
    if (event.type != NSEventTypeKeyDown || self.files.count != 1 || event.charactersIgnoringModifiers.length != 1) return NO;
    if (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagOption | NSEventModifierFlagControl)) return NO;
    uint64_t arrow;
    switch ([event.charactersIgnoringModifiers characterAtIndex:0]) {
        case NSLeftArrowFunctionKey: arrow = 0; break;
        case NSRightArrowFunctionKey: arrow = 1; break;
        case NSUpArrowFunctionKey: arrow = 2; break;
        case NSDownArrowFunctionKey: arrow = 3; break;
        default: return NO;
    }
    panel_tell(PANEL_PREVIEW, self.owner, NEWS_PRESSED, arrow);
    return YES;
}
- (NSRect)previewPanel:(QLPreviewPanel *)panel sourceFrameOnScreenForPreviewItem:(id<QLPreviewItem>)item {
    (void)panel;
    NSRect r = ((UiPanelFile *)item).from;
    NSWindow *window = self.window;
    if (NSIsEmptyRect(r) || !window.visible) return NSZeroRect;
    r.origin.y = NSHeight(window.contentView.frame) - NSMaxY(r);
    return [window convertRectToScreen:[window.contentView convertRect:r toView:nil]];
}
@end

static QLPreviewPanel *open_preview(void) { return g_previewer.open ? [preview_class() sharedPreviewPanel] : nil; }

static void end_preview(void) {
    QLPreviewPanel *panel = open_preview();
    if (!panel) return;
    // This also gives up control of the panel. Without a controller nobody would say that it ended.
    [panel orderOut:nil];
    [g_previewer detach:panel];
    [g_previewer ended];
}

static void put_preview(QLPreviewPanel *panel, NSArray<UiPanelFile *> *files, uint64_t at) {
    g_previewer.quiet = true;
    g_previewer.files = files;
    [panel reloadData];
    g_previewer.at = (NSInteger)MIN(at, files.count - 1);
    panel.currentPreviewItemIndex = g_previewer.at;
    [panel refreshCurrentPreviewItem];
    g_previewer.quiet = false;
}

static void show_preview(NSWindow *window, PanelOwner owner, uint64_t at, NSArray<UiPanelFile *> *files) {
    if (files.count == 0 || !window || !preview_class()) {
        end_preview();
        panel_tell(PANEL_PREVIEW, owner, NEWS_ENDED, 0);
        return;
    }
    QLPreviewPanel *panel = [preview_class() sharedPreviewPanel];
    if (!g_previewer) {
        g_previewer = [[UiPreviewer alloc] init];
        [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification object:panel queue:nil
            usingBlock:^(NSNotification *note) { (void)note; [g_previewer ended]; }];
    }
    [g_previewer ended];
    g_previewer.owner = owner;
    [g_previewer standBehind:window];
    g_previewer.files = files;
    g_previewer.open = true;
    // A replay stays behind the person's windows, without the keyboard.
    if (getenv("MISO_BACKGROUND")) {
        [g_previewer attach:panel];
        [panel orderBack:nil];
    } else {
        [panel makeKeyAndOrderFront:nil];
        [g_previewer attach:panel];
    }
    put_preview(panel, files, at);
}

static void change_preview(NSWindow *window, PanelOwner owner, PreviewOp op, uint64_t at, NSArray<UiPanelFile *> *files) {
    if (op == PREVIEW_SHOW) { show_preview(window, owner, at, files); return; }
    if (!g_previewer.open || !same_owner(owner, g_previewer.owner)) return;
    if (op == PREVIEW_CLOSE || files.count == 0) end_preview();
    else if (op == PREVIEW_TURN) put_preview([preview_class() sharedPreviewPanel], files, at);
}

// ---- For apps in panes

// Its app is gone or out of sight.
static void pane_panels_end(const Pane *p) {
    if (g_offer && !g_offer.over && g_offer.owner.pane == p->handle) end_offer();
    if (g_previewer.open && g_previewer.owner.pane == p->handle) end_preview();
}

// Only the pane with the keyboard may open something that takes it.
static void pane_hear_panel(MacShell *s, Pane *p, const PaneSays *says, mach_port_t right) {
    PanelOwner owner = { .pane = p->handle, .ticket = (uint64_t)says->a };
    NSData *blob = blob_read(says, right);
    NSArray<UiPanelFile *> *files = blob ? panel_files(blob.bytes, blob.length, NSMakePoint(p->x, p->y)) : @[];
    bool may = p->shown && s->panes && s->panes->focused == p->handle && s->window && !s->headless;
    if (says->kind == PANE_SHARE) share_files(may ? s->window : nil, owner, files);
    else change_preview(may ? s->window : nil, owner, (PreviewOp)(says->b & 0xFF), (uint64_t)says->b >> 8, files);
}

static void guest_panel_news(const PaneSays *says) {
    panel_keep((PanelKind)(says->a & 0xFF), (uint64_t)says->b, (uint64_t)says->a >> 8, (uint64_t)says->c);
}

static uint64_t guest_panel(PanelKind kind, PaneSays says, const uint8_t *bytes, uint64_t len) {
    NSData *blob = len ? [NSData dataWithBytes:bytes length:len] : [NSData data];
    bool opens = kind == PANEL_SHARE || (says.b & 0xFF) == PREVIEW_SHOW;
    if (!blob_send(g_guest.to_window, says, blob, 1000u) && opens) panel_keep(kind, (uint64_t)says.a, NEWS_ENDED, 0);
    return (uint64_t)says.a;
}

// ---- What an app calls

static uint64_t next_panel_ticket(void) { static uint64_t last; return ++last; }

// Offers the ways to share these files, and gives the number of the offer.
uint64_t blood_mac_share(uint64_t host, const uint8_t *bytes, uint64_t len) {
    if (![NSThread isMainThread] || (len && !bytes)) return 0uLL;
    @autoreleasepool {
        BORROW_SHELL(s, host);
        uint64_t ticket = next_panel_ticket();
        if (s && s->in_pane) return guest_panel(PANEL_SHARE, (PaneSays){ .kind = PANE_SHARE, .a = (int64_t)ticket }, bytes, len);
        share_files(s && !s->headless ? s->window : nil, (PanelOwner){ .ticket = ticket }, panel_files(bytes, len, NSZeroPoint));
        return ticket;
    }
}

// Does `op` to Quick Look, with the file at `at` in sight. A new one gets a number, which `ticket` is for the others.
uint64_t blood_mac_preview(uint64_t host, uint64_t op, uint64_t ticket, uint64_t at, const uint8_t *bytes, uint64_t len) {
    if (![NSThread isMainThread] || (len && !bytes) || op < PREVIEW_SHOW || op > PREVIEW_CLOSE) return 0uLL;
    @autoreleasepool {
        BORROW_SHELL(s, host);
        if (op == PREVIEW_SHOW) ticket = next_panel_ticket();
        if (s && s->in_pane) return guest_panel(PANEL_PREVIEW, (PaneSays){ .kind = PANE_PREVIEW, .a = (int64_t)ticket, .b = (int64_t)(op | at << 8) }, bytes, len);
        change_preview(s && !s->headless ? s->window : nil, (PanelOwner){ .ticket = ticket }, (PreviewOp)op, at, panel_files(bytes, len, NSZeroPoint));
        return ticket;
    }
}

// Takes the oldest news of the panels of this kind.
uint64_t blood_mac_panel_news(uint64_t kind, PanelNews *out, uint64_t cap) {
    if (!out || cap < 1u) return 0uLL;
    for (NSUInteger i = 0; i < g_panel_news.count; i++) {
        NSArray<NSNumber *> *each = g_panel_news[i];
        if (each[0].unsignedLongLongValue != kind) continue;
        *out = (PanelNews){ .ticket = each[1].unsignedLongLongValue, .what = each[2].unsignedLongLongValue, .number = each[3].unsignedLongLongValue };
        [g_panel_news removeObjectAtIndex:i];
        return 1uLL;
    }
    return 0uLL;
}

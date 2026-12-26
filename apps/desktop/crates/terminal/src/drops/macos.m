#import <AppKit/AppKit.h>

typedef NS_ENUM(uint8_t, CVDropKind) { CVDropText, CVDropURL, CVDropFiles };
typedef bool (*CVDrop)(const void *, float, float, const uint8_t *, size_t, CVDropKind);

static NSData *FilePaths(NSPasteboard *board) {
    NSArray<NSURL *> *urls = [board readObjectsForClasses:@[NSURL.class]
        options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    if (!urls.count || urls.count > 4096) return nil;
    NSMutableArray *paths = [NSMutableArray arrayWithCapacity:urls.count];
    for (NSURL *url in urls) {
        if (!url.fileURL || !url.path.isAbsolutePath ||
            (url.host.length && [url.host caseInsensitiveCompare:@"localhost"] != NSOrderedSame)) return nil;
        [paths addObject:url.path];
    }
    return [NSJSONSerialization dataWithJSONObject:paths options:0 error:nil];
}

@interface CVTerminalDrop : NSView
@property(nonatomic) const void *sender;
@property(nonatomic) CVDrop submit;
@property(nonatomic) BOOL forwardFiles;
@property(nonatomic) uint64_t paintOrder;
@end

@implementation CVTerminalDrop

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    return [self.superview acceptsFirstMouse:event];
}

- (BOOL)mouseDownCanMoveWindow {
    return NO;
}

- (BOOL)accepts:(id<NSDraggingInfo>)drag {
    NSWindow *window = self.window;
    return self.sender && window && drag.draggingDestinationWindow == window &&
        !window.attachedSheet && !self.isHiddenOrHasHiddenAncestor &&
        (drag.draggingSourceOperationMask & NSDragOperationCopy) &&
        [drag.draggingPasteboard availableTypeFromArray:@[NSPasteboardTypeURL, NSPasteboardTypeFileURL, NSPasteboardTypeString]] != nil;
}

- (CVTerminalDrop *)targetAt:(NSPoint)point {
    CVTerminalDrop *target = nil;
    for (NSView *view in self.superview.subviews) {
        if (![view isKindOfClass:CVTerminalDrop.class] || view.isHiddenOrHasHiddenAncestor ||
            !NSPointInRect(point, view.frame)) continue;
        CVTerminalDrop *candidate = (CVTerminalDrop *)view;
        if (candidate.sender && candidate.paintOrder > target.paintOrder) target = candidate;
    }
    return target;
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)drag {
    id<NSDraggingDestination> window = (id)self.window;
    self.forwardFiles = [drag.draggingPasteboard.types containsObject:@"NSFilenamesPboardType"] &&
        ![drag.draggingPasteboard.types containsObject:NSPasteboardTypeURL];
    if (self.forwardFiles && [window respondsToSelector:_cmd]) return [window draggingEntered:drag];
    return [self draggingUpdated:drag];
}

- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)drag {
    id<NSDraggingDestination> window = (id)self.window;
    if (self.forwardFiles && [window respondsToSelector:_cmd]) return [window draggingUpdated:drag];
    return [self accepts:drag] ? NSDragOperationCopy : NSDragOperationNone;
}

- (void)draggingExited:(id<NSDraggingInfo>)drag {
    id<NSDraggingDestination> window = (id)self.window;
    if (self.forwardFiles && [window respondsToSelector:_cmd]) [window draggingExited:drag];
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)drag {
    id<NSDraggingDestination> window = (id)self.window;
    if (self.forwardFiles) return [window respondsToSelector:_cmd] && [window performDragOperation:drag];
    if (![self accepts:drag]) return NO;
    NSView *parent = self.superview;
    if (!parent) return NO;
    NSPoint point = [parent convertPoint:drag.draggingLocation fromView:nil];
    CVTerminalDrop *target = [self targetAt:point];
    if (!target) return NO;
    NSPasteboard *board = drag.draggingPasteboard;
    NSString *url = [board stringForType:NSPasteboardTypeURL];
    CVDropKind kind;
    NSData *data;
    if (url.length > 1024 * 1024) return NO;
    if (url.length && ![[url lowercaseString] hasPrefix:@"file:"]) {
        kind = CVDropURL;
        data = [url dataUsingEncoding:NSUTF8StringEncoding];
    } else if (url.length || [board.types containsObject:NSPasteboardTypeFileURL]) {
        kind = CVDropFiles;
        data = FilePaths(board);
    } else {
        kind = CVDropText;
        NSString *text = [board stringForType:NSPasteboardTypeString];
        if (text.length > 1024 * 1024) return NO;
        data = [text dataUsingEncoding:NSUTF8StringEncoding];
    }
    if (!data.length || data.length > 1024 * 1024 || !target.sender ||
        parent != self.superview || [self targetAt:point] != target || ![target accepts:drag]) return NO;
    CGFloat y = parent.isFlipped ? point.y : NSMaxY(parent.bounds) - point.y;
    return target.submit(target.sender, point.x, y, data.bytes, data.length, kind);
}

- (void)concludeDragOperation:(id<NSDraggingInfo>)drag {
    id<NSDraggingDestination> window = (id)self.window;
    if (self.forwardFiles && [window respondsToSelector:_cmd]) [window concludeDragOperation:drag];
}
@end

void *cv_terminal_drop_create(void *nativeView, const void *sender, CVDrop submit) {
    NSView *parent = (__bridge NSView *)nativeView;
    if (!parent.window) return NULL;
    CVTerminalDrop *view = [[CVTerminalDrop alloc] initWithFrame:NSZeroRect];
    view.sender = sender;
    view.submit = submit;
    view.accessibilityElement = NO;
    [view registerForDraggedTypes:@[NSPasteboardTypeURL, NSPasteboardTypeFileURL, NSPasteboardTypeString]];
    [parent addSubview:view positioned:NSWindowBelow relativeTo:nil];
    return (__bridge_retained void *)view;
}

void cv_terminal_drop_place(void *context, float x, float y, float width, float height) {
    static uint64_t paintOrder;
    CVTerminalDrop *view = (__bridge CVTerminalDrop *)context;
    view.paintOrder = ++paintOrder;
    NSView *parent = view.superview;
    NSRect frame = NSMakeRect(x, parent.isFlipped ? y : NSMaxY(parent.bounds) - y - height, width, height);
    if (NSEqualRects(frame, view.frame)) return;
    view.autoresizingMask = parent.isFlipped ? NSViewMaxYMargin : NSViewMinYMargin;
    view.frame = frame;
}

void cv_terminal_drop_remove(void *context) {
    CVTerminalDrop *view = (__bridge_transfer CVTerminalDrop *)context;
    view.sender = NULL;
    [view unregisterDraggedTypes];
    [view removeFromSuperview];
}

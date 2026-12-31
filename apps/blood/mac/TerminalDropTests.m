#import "kit/terminal_surface.h"
#include <assert.h>

BOOL CodevisorPostPaneShortcut(uint64_t host, NSEvent *event) {
    (void)host;
    (void)event;
    abort();
}

@interface DropTerminal : BloodDropTerminal
@property(nonatomic) BOOL composing;
@property(nonatomic, copy) NSString *typed;
@end

@implementation DropTerminal
- (BOOL)acceptsFirstResponder { return !self.hiddenOrHasHiddenAncestor && self.window; }
- (BOOL)hasMarkedText { return _composing; }
- (void)insertText:(id)string replacementRange:(NSRange)range {
    assert(range.location == NSNotFound);
    assert(!_typed);
    self.typed = string;
}
@end

@interface DragInfo : NSObject
@property(nonatomic, weak) NSWindow *draggingDestinationWindow;
@property(nonatomic, strong) NSPasteboard *draggingPasteboard;
@property(nonatomic) NSDragOperation draggingSourceOperationMask;
@property(nonatomic) NSInteger draggingSequenceNumber;
@end
@implementation DragInfo
@end

static NSPasteboardItem *item(NSPasteboardType type, NSString *text) {
    NSPasteboardItem *part = [NSPasteboardItem new];
    assert([part setString:text forType:type]);
    return part;
}

static void check(DragInfo *info, DropTerminal *surface, NSArray *parts, NSString *expected) {
    [info.draggingPasteboard clearContents];
    assert([info.draggingPasteboard writeObjects:parts]);
    info.draggingSequenceNumber++;
    assert([surface draggingEntered:(id)info] == NSDragOperationCopy);
    assert([surface performDragOperation:(id)info] == (expected != nil));
    assert(![surface performDragOperation:(id)info]);
    if (expected) assert([expected isEqual:surface.typed]);
    else assert(!surface.typed);
    surface.typed = nil;
}

void CheckTerminalDrops(void) {
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 760, 480)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
    window.releasedWhenClosed = NO;
    DropTerminal *surface = [[DropTerminal alloc] initWithFrame:window.contentView.bounds];
    [window.contentView addSubview:surface];
    DragInfo *info = [DragInfo new];
    info.draggingDestinationWindow = window;
    info.draggingPasteboard = [NSPasteboard pasteboardWithUniqueName];
    info.draggingSourceOperationMask = NSDragOperationCopy;
    NSPasteboardItem *one = item(NSPasteboardTypeFileURL, @"file:///tmp/a%20b");
    assert([one setString:@"ignored" forType:NSPasteboardTypeString]);
    check(info, surface, @[one, item(NSPasteboardTypeFileURL, @"file:///tmp/%24%28read%29%3B")],
        @"/tmp/a\\ b /tmp/\\$\\(read\\)\\;");
    check(info, surface, @[item(NSPasteboardTypeFileURL, @"file:///tmp/%27%21%C3%A9")], @"/tmp/\\'\\!é");
    check(info, surface, @[item(NSPasteboardTypeURL, @"https://example.test/p?q=1&b=2")],
        @"https://example.test/p\\?q=1\\&b=2");
    check(info, surface, @[item(NSPasteboardTypeString, @"printf 'hello world'")], @"printf 'hello world'");
    for (NSString *bad in @[@"file://host/tmp/doc", @"file:///x%0Arun", @"file:///a%00b",
        @"file:///tmp/x%2Fy", @"file:relative", @"https://example.test/path"])
        check(info, surface, @[item(NSPasteboardTypeFileURL, bad)], nil);
    for (NSString *bad in @[@"javascript:run()", @"file:///tmp/doc", @"https://a:b@example.test"])
        check(info, surface, @[item(NSPasteboardTypeURL, bad)], nil);
    for (NSString *bad in @[@"text\r", @"one\nother", @"text\033[201~", @"text\t", @"\u2028"])
        check(info, surface, @[item(NSPasteboardTypeString, bad)], nil);
    check(info, surface, @[item(NSPasteboardTypeFileURL, @"file:///tmp/a"),
        item(NSPasteboardTypeString, @"second")], nil);
    [info.draggingPasteboard clearContents];
    assert([info.draggingPasteboard writeObjects:@[item(NSPasteboardTypeString, @"hello")]]);
    assert([surface draggingEntered:(id)info] == NSDragOperationCopy);
    [surface draggingExited:(id)info];
    assert(![surface performDragOperation:(id)info]);
    assert([surface draggingEntered:(id)info] == NSDragOperationCopy);
    surface.hidden = YES;
    assert(![surface performDragOperation:(id)info]);
    assert(![surface draggingEntered:(id)info]);
    surface.hidden = NO;
    surface.composing = YES;
    assert(![surface draggingEntered:(id)info]);
    surface.composing = NO;
    info.draggingSourceOperationMask = NSDragOperationMove;
    assert(![surface draggingEntered:(id)info]);
    assert(!surface.typed);
    [info.draggingPasteboard releaseGlobally];
    [window close];
}

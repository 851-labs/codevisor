#import "kit/terminal_surface.h"
#include <assert.h>

BOOL CodevisorPostPaneShortcut(uint64_t host, NSEvent *event) {
    (void)host;
    (void)event;
    abort();
}

@interface RestartWindow : NSWindow
@property(nonatomic, weak) NSWindow *closingSheet;
@end

@implementation RestartWindow
- (NSWindow *)attachedSheet { return _closingSheet ?: super.attachedSheet; }
@end

@interface RestartAlert : NSAlert
@property(nonatomic, copy) void (^completion)(NSModalResponse);
@end

@implementation RestartAlert
- (void)beginSheetModalForWindow:(NSWindow *)window completionHandler:(void (^)(NSModalResponse))completion {
    assert(window && !self.completion);
    self.completion = completion;
}
@end

@interface DropTerminal : BloodDropTerminal
@property(nonatomic) BOOL captured;
@property(nonatomic, strong) RestartAlert *dialog;
@property(nonatomic) BOOL composing;
@property(nonatomic, copy) NSString *typed;
@end

@implementation DropTerminal
- (BOOL)capturesMouse { return _captured; }
- (NSAlert *)restartAlert {
    self.dialog = [RestartAlert new];
    return self.dialog;
}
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

@interface TerminalEvent : NSObject
@property(nonatomic, weak) NSWindow *window;
@end
@implementation TerminalEvent
@end

static void CheckRestart(DropTerminal *surface) {
    TerminalEvent *press = [TerminalEvent new];
    NSEvent *event = (id)press;
    assert(![surface menuForEvent:event]);
    press.window = surface.window;
    assert(event.window && event.window == surface.window);
    surface.captured = YES;
    assert(![surface menuForEvent:event]);
    surface.captured = NO;
    surface.composing = YES;
    assert(![surface menuForEvent:event]);
    surface.composing = NO;
    surface.passive = YES;
    assert(![surface menuForEvent:event]);
    surface.passive = NO;
    NSMenu *menu = [surface menuForEvent:event];
    NSMenuItem *item = [menu itemWithTitle:@"Restart Terminal"];
    assert(item && item.target == surface && item.action);
    assert([NSApp sendAction:item.action to:item.target from:item]);
    assert([surface.dialog.messageText isEqual:@"Restart Terminal?"]);
    assert([surface.dialog.buttons.firstObject.title isEqual:@"Cancel"]);
    assert(surface.dialog.buttons.lastObject.hasDestructiveAction);
    assert(![surface menuForEvent:event] && !surface.takeRestart);
    surface.dialog.completion(NSAlertFirstButtonReturn);
    assert(!surface.takeRestart);
    NSMenu *retry = [surface menuForEvent:event];
    [retry performActionForItemAtIndex:0];
    RestartAlert *confirmation = surface.dialog;
    assert(confirmation.completion);
    RestartWindow *window = (id)surface.window;
    window.closingSheet = confirmation.window;
    confirmation.completion(NSAlertSecondButtonReturn);
    assert(!surface.takeRestart);
    window.closingSheet = nil;
    assert(surface.takeRestart && !surface.takeRestart);
    confirmation.completion(NSAlertSecondButtonReturn);
    assert(!surface.takeRestart);
    [[surface menuForEvent:event] performActionForItemAtIndex:0];
    window.closingSheet = confirmation.window;
    surface.dialog.completion(NSAlertSecondButtonReturn);
    window.closingSheet = nil;
    assert(!surface.takeRestart);
    [[surface menuForEvent:event] performActionForItemAtIndex:0];
    surface.hidden = YES;
    surface.hidden = NO;
    surface.dialog.completion(NSAlertSecondButtonReturn);
    assert(!surface.takeRestart);
    [[surface menuForEvent:event] performActionForItemAtIndex:0];
    surface.dialog.completion(NSAlertSecondButtonReturn);
    surface.hidden = YES;
    surface.hidden = NO;
    assert(!surface.takeRestart);
}

void CheckTerminalDrops(void) {
    RestartWindow *window = [[RestartWindow alloc] initWithContentRect:NSMakeRect(0, 0, 760, 480)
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
    CheckRestart(surface);
    [info.draggingPasteboard releaseGlobally];
    [window close];
}

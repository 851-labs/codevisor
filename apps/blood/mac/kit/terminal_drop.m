#import "terminal_surface.h"

static const NSUInteger dropLimit = 256 * 1024;

static BOOL singleLine(NSString *text) {
    if (!text.length || text.length > dropLimit) return NO;
    for (NSUInteger i = 0; i < text.length; i++) {
        unichar c = [text characterAtIndex:i];
        if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c == 0x2028 || c == 0x2029) return NO;
    }
    return [text canBeConvertedToEncoding:NSUTF8StringEncoding];
}

static NSString *escaped(NSString *text) {
    if (!singleLine(text)) return nil;
    NSMutableString *result = [NSMutableString stringWithCapacity:text.length];
    NSCharacterSet *special = [NSCharacterSet characterSetWithCharactersInString:@"\\ ()[]{}<>\"'\x60!#$&;|*?"];
    NSUInteger start = 0;
    for (NSUInteger i = 0; i < text.length; i++) {
        if (![special characterIsMember:[text characterAtIndex:i]]) continue;
        [result appendString:[text substringWithRange:NSMakeRange(start, i - start)]];
        [result appendString:@"\\"];
        start = i;
    }
    [result appendString:[text substringFromIndex:start]];
    return result;
}

static NSString *droppedURL(NSString *value, BOOL file) {
    if (!singleLine(value)) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithString:value];
    if (!parts || parts.user || parts.password) return nil;
    NSString *scheme = parts.scheme.lowercaseString;
    if (file) {
        if (![scheme isEqual:@"file"] || parts.port || parts.query || parts.fragment) return nil;
        if (parts.host.length && ![parts.host.lowercaseString isEqual:@"localhost"]) return nil;
        NSString *encoded = parts.percentEncodedPath;
        if ([encoded rangeOfString:@"%2F" options:NSCaseInsensitiveSearch].location != NSNotFound) return nil;
        NSString *path = encoded.stringByRemovingPercentEncoding;
        if (![path hasPrefix:@"/"]) return nil;
        return escaped(path);
    }
    if (!parts.host.length || (![scheme isEqual:@"http"] && ![scheme isEqual:@"https"])) return nil;
    return escaped(value);
}

static NSString *dropContents(NSPasteboard *board) {
    NSArray<NSPasteboardItem *> *items = board.pasteboardItems;
    if (!items.count || items.count > 1024) return nil;
    BOOL files = [board.types containsObject:NSPasteboardTypeFileURL];
    NSMutableString *result = [NSMutableString string];
    NSUInteger bytes = 0;
    for (NSPasteboardItem *item in items) {
        NSString *text;
        if (files) {
            text = droppedURL([item stringForType:NSPasteboardTypeFileURL], YES);
        } else if ([item.types containsObject:NSPasteboardTypeURL]) {
            text = droppedURL([item stringForType:NSPasteboardTypeURL], NO);
        } else {
            if (items.count > 1) return nil;
            text = [item stringForType:NSPasteboardTypeString];
            if (!singleLine(text)) return nil;
        }
        if (!text.length) return nil;
        bytes += [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding] + (result.length ? 1 : 0);
        if (bytes > dropLimit) return nil;
        if (result.length) [result appendString:@" "];
        [result appendString:text];
    }
    return result;
}

@implementation BloodDropTerminal {
    NSNumber *_drag;
    __weak NSMenuItem *_restartItem;
    NSAlert *_confirmation;
    __weak NSWindow *_closingSheet;
    BOOL _restart;
    BOOL _ended;
}

- (instancetype)initWithFrame:(NSRect)rect {
    if (!(self = [super initWithFrame:rect])) return nil;
    [self registerForDraggedTypes:@[NSPasteboardTypeFileURL, NSPasteboardTypeURL, NSPasteboardTypeString]];
    return self;
}

- (BOOL)canRestart {
    NSWindow *sheet = self.window.attachedSheet;
    return !_ended && !_restart && !_confirmation && self.acceptsFirstResponder && !self.passive &&
        !self.hasMarkedText && !self.capturesMouse && (!sheet || sheet == _closingSheet);
}

- (NSMenu *)menuForEvent:(NSEvent *)event {
    if (event.window != self.window || ![self canRestart]) return nil;
    NSMenu *menu = [NSMenu new];
    _restartItem = [menu addItemWithTitle:@"Restart Terminal" action:@selector(requestRestart:) keyEquivalent:@""];
    _restartItem.target = self;
    return menu;
}

- (void)rightMouseDown:(NSEvent *)event {
    if (self.capturesMouse) {
        [super rightMouseDown:event];
        return;
    }
    NSMenu *menu = [self menuForEvent:event];
    if (menu && [self.window makeFirstResponder:self]) [NSMenu popUpContextMenu:menu withEvent:event forView:self];
}

- (NSAlert *)restartAlert { return [NSAlert new]; }

- (void)requestRestart:(NSMenuItem *)sender {
    if (!sender || sender != _restartItem || ![self canRestart]) return;
    _restartItem = nil;
    NSWindow *window = self.window;
    if (![window makeFirstResponder:self]) return;
    NSAlert *alert = [self restartAlert];
    alert.messageText = @"Restart Terminal?";
    alert.informativeText = @"Running commands in this shell will stop. Other viewers of this terminal will disconnect.";
    [alert addButtonWithTitle:@"Cancel"];
    [alert addButtonWithTitle:@"Restart Terminal"].hasDestructiveAction = YES;
    _confirmation = alert;
    __weak typeof(self) weakSelf = self;
    __weak NSAlert *weakAlert = alert;
    [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse result) {
        [weakSelf finishRestart:weakAlert response:result];
    }];
}

- (void)finishRestart:(NSAlert *)alert response:(NSModalResponse)response {
    if (!alert || _confirmation != alert) return;
    _confirmation = nil;
    if (response != NSAlertSecondButtonReturn) return;
    _closingSheet = alert.window;
    NSWindow *window = self.window;
    _restart = [self canRestart] && [window makeFirstResponder:self] && window.firstResponder == self;
    if (!_restart) _closingSheet = nil;
}

- (BOOL)takeRestart {
    if (!_restart || (_closingSheet && self.window.attachedSheet == _closingSheet)) return NO;
    _restart = NO;
    _closingSheet = nil;
    return [self canRestart] && self.window.firstResponder == self;
}

- (void)cancelRestart {
    _restartItem = nil;
    _restart = NO;
    _closingSheet = nil;
    NSAlert *alert = _confirmation;
    _confirmation = nil;
    if (alert.window.sheetParent) [alert.window.sheetParent endSheet:alert.window returnCode:NSAlertFirstButtonReturn];
}

- (void)finishInput {
    _ended = YES;
    [self cancelRestart];
    [super finishInput];
}

- (void)viewDidHide {
    _drag = nil;
    [self cancelRestart];
    [super viewDidHide];
}

- (BOOL)canReceive:(id<NSDraggingInfo>)sender {
    return self.acceptsFirstResponder && !self.hasMarkedText && !self.window.attachedSheet &&
        sender.draggingDestinationWindow == self.window && (sender.draggingSourceOperationMask & NSDragOperationCopy);
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
    _drag = nil;
    if (![self canReceive:sender]) return NSDragOperationNone;
    NSArray *types = sender.draggingPasteboard.types;
    if (![types containsObject:NSPasteboardTypeFileURL] && ![types containsObject:NSPasteboardTypeURL] &&
        ![types containsObject:NSPasteboardTypeString]) return NSDragOperationNone;
    _drag = @(sender.draggingSequenceNumber);
    return NSDragOperationCopy;
}

- (void)draggingExited:(id<NSDraggingInfo>)sender {
    if ([_drag isEqual:@(sender.draggingSequenceNumber)]) _drag = nil;
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    NSNumber *sequence = _drag;
    if (!sequence || ![sequence isEqual:@(sender.draggingSequenceNumber)] || ![self canReceive:sender]) return NO;
    NSString *text = dropContents(sender.draggingPasteboard);
    if (_drag != sequence) return NO;
    _drag = nil;
    if (!text || ![self canReceive:sender] || ![self.window makeFirstResponder:self]) return NO;
    if (self.window.firstResponder != self || ![self canReceive:sender]) return NO;
    [self insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
    return YES;
}

@end

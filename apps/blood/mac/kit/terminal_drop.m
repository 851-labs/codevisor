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
}

- (instancetype)initWithFrame:(NSRect)rect {
    if (!(self = [super initWithFrame:rect])) return nil;
    [self registerForDraggedTypes:@[NSPasteboardTypeFileURL, NSPasteboardTypeURL, NSPasteboardTypeString]];
    return self;
}

- (void)viewDidHide {
    _drag = nil;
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

#import <AppKit/AppKit.h>
#import "browser_prompts.h"

static const NSUInteger hostLimit = 253;
static const NSUInteger inlineLength = 320;
static const NSUInteger inlineLines = 6;
static const NSUInteger messageLimit = 16384;
static const CGFloat accessoryWidth = 300;

static NSString *siteHost(NSString *host) {
    if (!host.length || host.length > hostLimit) return nil;
    if ([host containsString:@":"]) {
        if ([host hasPrefix:@"["] && [host hasSuffix:@"]"])
            host = [host substringWithRange:NSMakeRange(1, host.length - 2)];
        NSCharacterSet *address = [NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefABCDEF:."];
        if ([host rangeOfCharacterFromSet:address.invertedSet].location != NSNotFound) return nil;
        return [NSString stringWithFormat:@"[%@]", host];
    }

    NSCharacterSet *domain = [NSCharacterSet characterSetWithCharactersInString:
        @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_"];
    if ([host rangeOfCharacterFromSet:domain.invertedSet].location != NSNotFound) return nil;
    return host;
}

static NSString *siteName(WKSecurityOrigin *origin) {
    NSString *scheme = origin.protocol;
    BOOL secure = [scheme isEqual:@"https"];
    if (!secure && ![scheme isEqual:@"http"]) return @"This page";

    NSString *host = siteHost(origin.host);
    NSInteger port = origin.port;
    if (!host || port < 0 || port > 65535) return @"This page";
    if (!port || port == (secure ? 443 : 80)) return [NSString stringWithFormat:@"%@://%@", scheme, host];
    return [NSString stringWithFormat:@"%@://%@:%ld", scheme, host, (long)port];
}

static NSString *boundedMessage(NSString *message) {
    if (message.length <= messageLimit) return message;
    NSUInteger end = messageLimit - 1;
    if (CFStringIsSurrogateHighCharacter([message characterAtIndex:end - 1])) end--;
    return [[message substringToIndex:end] stringByAppendingString:@"…"];
}

static BOOL fitsInline(NSString *message) {
    if (message.length > inlineLength) return NO;
    return [message componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet].count <= inlineLines;
}

static void setMessage(NSAlert *alert, NSString *message, NSTextField *field) {
    if (fitsInline(message)) {
        alert.informativeText = message;
        alert.accessoryView = field;
        return;
    }

    CGFloat bottom = field ? NSHeight(field.frame) + 8 : 0;
    NSScrollView *scroll = [NSTextView scrollableTextView];
    scroll.frame = NSMakeRect(0, bottom, accessoryWidth, 180);
    NSTextView *text = scroll.documentView;
    text.editable = NO;
    text.font = [NSFont systemFontOfSize:NSFont.smallSystemFontSize];
    text.string = boundedMessage(message);

    NSView *content = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, accessoryWidth, NSMaxY(scroll.frame))];
    [content addSubview:scroll];
    if (field) [content addSubview:field];
    alert.accessoryView = content;
}

static NSButton *addButton(NSAlert *alert, NSString *title, NSString *key) {
    NSButton *button = [alert addButtonWithTitle:title];
    button.keyEquivalent = key;
    button.keyEquivalentModifierMask = 0;
    return button;
}

static BOOL visibleInWindow(WKWebView *web, NSWindow *window) {
    if (!window.isVisible || window.isMiniaturized || web.window != window) return NO;
    return !web.isHiddenOrHasHiddenAncestor && !NSIsEmptyRect(web.visibleRect);
}

static BOOL pageHasResponder(WKWebView *web, NSResponder *responder) {
    if (![responder isKindOfClass:NSView.class]) return NO;
    return responder == web || [(NSView *)responder isDescendantOf:web];
}

typedef void (^BrowserReply)(BOOL approved, NSString *text);

@interface CodevisorBrowserDialog : NSObject
@property(nonatomic, strong) NSAlert *alert;
@property(nonatomic, strong) NSTextField *field;
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, weak) NSView *pageFocus;
@property(nonatomic, copy) BrowserReply reply;
- (void)cancel;
- (void)finish:(BOOL)approved;
@end

@implementation CodevisorBrowserDialog {
    id _escapeMonitor;
}

- (void)prepareInWindow:(NSWindow *)window web:(WKWebView *)web {
    _window = window;
    NSResponder *focus = window.firstResponder;
    if (pageHasResponder(web, focus)) _pageFocus = (NSView *)focus;

    _alert.window.appearance = window.effectiveAppearance;
    _alert.window.restorable = NO;
    if (_field) _alert.window.initialFirstResponder = _field;
    if (_alert.buttons.count == 1) [self allowEscape];
}

- (void)allowEscape {
    __weak NSAlert *weakAlert = _alert;
    NSEvent *(^escape)(NSEvent *) = ^NSEvent *(NSEvent *event) {
        NSAlert *alert = weakAlert;
        if (!alert || event.window != alert.window) return event;
        if (![event.charactersIgnoringModifiers isEqual:@"\033"]) return event;
        if (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl |
            NSEventModifierFlagOption | NSEventModifierFlagShift)) return event;
        [alert.buttons.firstObject performClick:nil];
        return nil;
    };
    _escapeMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:escape];
}

- (void)cancel {
    NSWindow *window = _window;
    if (window && [window.sheets containsObject:_alert.window])
        [window endSheet:_alert.window returnCode:NSModalResponseCancel];
    [self finish:NO];
}

- (void)finish:(BOOL)approved {
    BrowserReply reply = _reply;
    _reply = nil;
    if (!reply) return;
    if (_escapeMonitor) [NSEvent removeMonitor:_escapeMonitor];
    _escapeMonitor = nil;
    NSString *text = nil;
    if (approved && _field) text = [_field.currentEditor.string copy] ?: _field.stringValue;
    reply(approved, text);
}
@end

@implementation CodevisorBrowserPrompts {
    __weak WKWebView *_web;
    CodevisorBrowserDialog *_current;
}

- (instancetype)initWithWebView:(WKWebView *)web {
    if (!(self = [super init])) return nil;
    _web = web;
    return self;
}

- (void)dealloc {
    [_current cancel];
}

- (void)stop {
    _web = nil;
    [self cancel];
}

- (void)cancel {
    CodevisorBrowserDialog *dialog = _current;
    _current = nil;
    [dialog cancel];
}

- (void)webView:(WKWebView *)web runJavaScriptAlertPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    [self show:message web:web frame:frame canCancel:NO defaultText:nil reply:^(BOOL approved, NSString *text) {
        (void)approved;
        (void)text;
        completionHandler();
    }];
}

- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
    [self show:message web:web frame:frame canCancel:YES defaultText:nil reply:^(BOOL approved, NSString *text) {
        (void)text;
        completionHandler(approved);
    }];
}

- (void)webView:(WKWebView *)web runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
    defaultText:(NSString *)defaultText initiatedByFrame:(WKFrameInfo *)frame
    completionHandler:(void (^)(NSString *))completionHandler {
    NSString *initial = defaultText ?: @"";
    [self show:prompt web:web frame:frame canCancel:YES defaultText:initial reply:^(BOOL approved, NSString *text) {
        completionHandler(approved ? text : nil);
    }];
}

- (void)show:(NSString *)message web:(WKWebView *)web frame:(WKFrameInfo *)frame
    canCancel:(BOOL)canCancel defaultText:(NSString *)defaultText reply:(BrowserReply)reply {
    NSWindow *window = web.window;
    if (self.passive || web != _web || frame.webView != web || !visibleInWindow(web, window)) {
        reply(NO, nil);
        return;
    }

    CodevisorBrowserDialog *dialog = [CodevisorBrowserDialog new];
    dialog.reply = reply;
    dialog.alert = [NSAlert new];
    dialog.alert.alertStyle = NSAlertStyleInformational;
    dialog.alert.messageText = [siteName(frame.securityOrigin) stringByAppendingString:@" says"];
    NSButton *ok = addButton(dialog.alert, @"OK", @"\r");
    if (canCancel) addButton(dialog.alert, @"Cancel", @"\033");
    if (defaultText) {
        dialog.field = [NSTextField textFieldWithString:defaultText];
        dialog.field.frame = NSMakeRect(0, 0, accessoryWidth, 24);
        dialog.field.target = ok;
        dialog.field.cell.sendsActionOnEndEditing = NO;
        dialog.field.action = @selector(performClick:);
        [dialog.field setAccessibilityLabel:@"Response"];
    }
    setMessage(dialog.alert, message, dialog.field);
    [self present:dialog web:web window:window];
}

- (void)present:(CodevisorBrowserDialog *)dialog web:(WKWebView *)web window:(NSWindow *)window {
    CodevisorBrowserDialog *previous = _current;
    _current = dialog;
    [previous cancel];
    if (_current != dialog) return;
    if (!visibleInWindow(web, window) || (window.attachedSheet && window.attachedSheet != previous.alert.window)) {
        [self cancel];
        return;
    }

    [dialog prepareInWindow:window web:web];
    __weak CodevisorBrowserPrompts *weakSelf = self;
    __weak CodevisorBrowserDialog *pending = dialog;
    [self beginSheet:dialog.alert window:window completion:^(NSModalResponse response) {
        [weakSelf complete:pending response:response];
    }];
    if (_current == dialog && dialog.field && dialog.alert.window.sheetParent == window)
        [dialog.field selectText:nil];
}

- (void)beginSheet:(NSAlert *)alert window:(NSWindow *)window completion:(void (^)(NSModalResponse))completion {
    [alert beginSheetModalForWindow:window completionHandler:completion];
}

- (void)complete:(CodevisorBrowserDialog *)dialog response:(NSModalResponse)response {
    if (!dialog || _current != dialog) return;
    _current = nil;
    NSWindow *window = dialog.window;
    WKWebView *web = _web;
    BOOL visible = visibleInWindow(web, window);
    NSView *focus = dialog.pageFocus;
    if (visible && window.firstResponder == window && pageHasResponder(web, focus))
        [window makeFirstResponder:focus];
    [dialog finish:visible && response == NSAlertFirstButtonReturn];
}
@end

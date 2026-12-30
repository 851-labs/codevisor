#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <math.h>

extern void *blood_mac_nswindow(uint64_t host);
extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
extern uint64_t codevisor_prepare_html(const uint8_t *input, uint64_t length, uint8_t *out, uint64_t capacity);

static char previewKeys[2];

static const void *previewKey(uint64_t slot) {
    if (slot < 1 || slot > sizeof(previewKeys)) return NULL;
    return &previewKeys[slot - 1];
}
enum { Failed, Loading, Ready };

static NSWindow *previewWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

BOOL CodevisorPostPaneShortcut(uint64_t host, NSEvent *event) {
    NSEventModifierFlags flags = event.modifierFlags;
    unsigned mods = ((flags & NSEventModifierFlagCommand) ? 1 : 0) |
        ((flags & NSEventModifierFlagShift) ? 2 : 0) |
        ((flags & NSEventModifierFlagOption) ? 4 : 0) |
        ((flags & NSEventModifierFlagControl) ? 8 : 0);
    if (!mods) return NO;
    NSString *text = [event charactersByApplyingModifiers:0].lowercaseString;
    if (text.length != 1) return NO;
    unichar key = [text characterAtIndex:0];
    BOOL arrow = key >= NSUpArrowFunctionKey && key <= NSRightArrowFunctionKey;
    BOOL forward = (mods == 1 && [@"wfkgbtn123456789[]d,s" containsString:text]) ||
        (mods == 3 && [@"ag[]dst" containsString:text]) ||
        (mods == 5 && (arrow || [@"bf[]" containsString:text])) ||
        (mods == 8 && key == 'g') || ((mods == 8 || mods == 10) && key == '\t');
    if (!forward) return NO;
    blood_ui_post_event(host, 7, mods, key, event.keyCode);
    return YES;
}

@interface CodevisorPreviewView : WKWebView
@property(nonatomic) uint64_t host;
@property(nonatomic, weak) NSResponder *previous;
@end

@implementation CodevisorPreviewView

- (void)relinquishFocus {
    NSWindow *window = self.window;
    NSResponder *focus = window.firstResponder;
    if (focus == self || ([focus isKindOfClass:NSView.class] && [(NSView *)focus isDescendantOf:self])) {
        [window makeFirstResponder:self.previous];
    }
}

- (BOOL)forwardShortcut:(NSEvent *)event {
    if (!self.host || self.hiddenOrHasHiddenAncestor || event.window != self.window) return NO;
    if (!CodevisorPostPaneShortcut(self.host, event)) return NO;
    [self relinquishFocus];
    return YES;
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if ([self forwardShortcut:event]) return YES;
    if (event.modifierFlags & NSEventModifierFlagCommand) {
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if (!([key isEqualToString:@"c"] || [key isEqualToString:@"a"])) return NO;
    }
    return [super performKeyEquivalent:event];
}

- (void)keyDown:(NSEvent *)event {
    if (![self forwardShortcut:event]) [super keyDown:event];
}

- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    for (NSMenuItem *item in menu.itemArray) {
        if (![item.identifier isEqualToString:@"WKMenuItemIdentifierCopy"]) [menu removeItem:item];
    }
}

- (id)validRequestorForSendType:(NSPasteboardType)sendType returnType:(NSPasteboardType)returnType {
    return nil;
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return NSDragOperationNone; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender { return NO; }
@end

@interface CodevisorPreviewContainer : NSView
@property(nonatomic) BOOL covered;
@end

@implementation CodevisorPreviewContainer
- (NSView *)hitTest:(NSPoint)point {
    return self.covered ? nil : [super hitTest:point];
}

- (NSArray *)accessibilityChildren {
    return self.covered ? @[] : [super accessibilityChildren];
}

- (id)accessibilityHitTest:(NSPoint)point {
    return self.covered ? nil : [super accessibilityHitTest:point];
}
@end

@interface CodevisorHtmlPreview : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, readonly) uint64_t revision;
@property(nonatomic, readonly) uint64_t status;
- (instancetype)initWithHost:(uint64_t)host window:(NSWindow *)window revision:(uint64_t)revision;
- (void)start:(NSString *)document;
- (void)stop;
- (void)place:(NSView *)content frame:(NSRect)frame clip:(NSRect)clip header:(CGFloat)header mode:(uint64_t)mode;
@end

@implementation CodevisorHtmlPreview {
    CodevisorPreviewContainer *_wrapper;
    NSView *_viewport;
    CGFloat _header;
    CodevisorPreviewView *_web;
    WKNavigation *_pending;
    BOOL _bootstrap;
    NSTimeInterval _deadline;
}

- (instancetype)initWithHost:(uint64_t)host window:(NSWindow *)window revision:(uint64_t)revision {
    if (!(self = [super init])) return nil;
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    if (@available(macOS 14.0, *)) {
        [config.websiteDataStore.httpCookieStore setCookiePolicy:WKCookiePolicyDisallow completionHandler:nil];
    }
    if (@available(macOS 11.0, *)) config.defaultWebpagePreferences.allowsContentJavaScript = NO;
    else return nil;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.allowsAirPlayForMediaPlayback = NO;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    _web = [[CodevisorPreviewView alloc] initWithFrame:NSZeroRect configuration:config];
    if (!_web) return nil;
    _web.host = host;
    _web.previous = window.firstResponder;
    _web.allowsLinkPreview = NO;
    _web.allowsBackForwardNavigationGestures = NO;
    if (@available(macOS 13.3, *)) _web.inspectable = NO;
    _web.navigationDelegate = self;
    _web.UIDelegate = self;
    _wrapper = [[CodevisorPreviewContainer alloc] initWithFrame:NSZeroRect];
    _wrapper.hidden = YES;
    _wrapper.wantsLayer = YES;
    _wrapper.clipsToBounds = NO;
    _wrapper.layer.masksToBounds = NO;
    _viewport = [[NSView alloc] initWithFrame:NSZeroRect];
    _viewport.wantsLayer = YES;
    _viewport.layer.masksToBounds = YES;
    [_viewport addSubview:_web];
    [_wrapper addSubview:_viewport];
    [window.contentView addSubview:_wrapper];
    _revision = revision;
    _status = Loading;
    _deadline = NSProcessInfo.processInfo.systemUptime + 12.0;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowClosing:)
        name:NSWindowWillCloseNotification object:window];
    return self;
}

- (void)start:(NSString *)document {
    NSString *rules = @"[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"block\"}},"
                       "{\"trigger\":{\"url-filter\":\"^about:blank$\"},\"action\":{\"type\":\"ignore-previous-rules\"}}]";
    __weak CodevisorHtmlPreview *weak = self;
    [WKContentRuleListStore.defaultStore compileContentRuleListForIdentifier:@"codevisor.blood.static-html.1"
        encodedContentRuleList:rules completionHandler:^(WKContentRuleList *list, NSError *error) {
        CodevisorHtmlPreview *owner = weak;
        if (!owner || owner->_status != Loading) return;
        if (!list || error) { [owner stop]; return; }
        [owner->_web.configuration.userContentController addContentRuleList:list];
        owner->_bootstrap = YES;
        owner->_pending = [owner->_web loadHTMLString:document baseURL:nil];
        if (!owner->_pending) [owner stop];
    }];
}

- (void)windowClosing:(NSNotification *)notification { [self stop]; }

- (void)stop {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    _status = Failed;
    _bootstrap = NO;
    _pending = nil;
    [_web relinquishFocus];
    _web.host = 0;
    _web.navigationDelegate = nil;
    _web.UIDelegate = nil;
    [_web stopLoading];
    [_wrapper removeFromSuperview];
    _web = nil;
    _viewport = nil;
    _wrapper = nil;
}

- (void)styleCard:(CGFloat)header {
    _header = header;
    CGFloat scale = header / 40.0;
    CGFloat radius = 12.0 * scale;
    _viewport.frame = _wrapper.bounds;
    _viewport.layer.cornerRadius = radius;
    _viewport.layer.maskedCorners = kCALayerMinXMinYCorner | kCALayerMaxXMinYCorner;
    CALayer *layer = _wrapper.layer;
    layer.shadowOpacity = header > 0 ? 0.25 : 0;
    layer.shadowPath = nil;
    if (!header) return;
    CGRect card = _wrapper.bounds;
    card.size.height += header;
    CGPathRef path = CGPathCreateWithRoundedRect(card, radius, radius, NULL);
    layer.shadowPath = path;
    CGPathRelease(path);
    layer.shadowOffset = CGSizeMake(0, -4 * scale);
    layer.shadowRadius = 17 * scale;
}

- (void)place:(NSView *)content frame:(NSRect)frame clip:(NSRect)clip header:(CGFloat)header mode:(uint64_t)mode {
    if (_status == Loading && NSProcessInfo.processInfo.systemUptime > _deadline) [self stop];
    if (_status == Failed) return;
    NSRect area = NSIntersectionRect(NSIntersectionRect(frame, clip), content.bounds);
    BOOL hide = (mode != 1 && mode != 2) || NSIsEmptyRect(area) || _status != Ready;
    if ((hide || mode == 2) && !_wrapper.hidden) [_web relinquishFocus];
    _wrapper.covered = mode == 2;
    if (!NSIsEmptyRect(area)) {
        NSRect child = NSOffsetRect(frame, -area.origin.x, -area.origin.y);
        if (header > 0 && content.subviews.lastObject != _wrapper) {
            BOOL above = NO;
            for (NSView *sibling in content.subviews) {
                if (sibling == _wrapper) above = YES;
                else if (above && [sibling isKindOfClass:CodevisorPreviewContainer.class]) {
                    [content addSubview:_wrapper positioned:NSWindowAbove relativeTo:sibling];
                    break;
                }
            }
        }
        BOOL changed = !NSEqualSizes(_wrapper.frame.size, area.size) || _header != header;
        if (!NSEqualRects(_wrapper.frame, area)) _wrapper.frame = area;
        if (changed) [self styleCard:header];
        if (!NSEqualRects(_web.frame, child)) _web.frame = child;
    }
    if (_wrapper.hidden != hide) _wrapper.hidden = hide;
}

- (BOOL)allowsAction:(WKNavigationAction *)action {
    if (!action.targetFrame.mainFrame) return NO;
    if (@available(macOS 11.3, *)) {
        if (action.shouldPerformDownload) return NO;
    }
    NSString *url = action.request.URL.absoluteString;
    if (_bootstrap && action.navigationType == WKNavigationTypeOther && [url isEqualToString:@"about:blank"]) {
        _bootstrap = NO;
        return YES;
    }
    return _status == Ready && action.sourceFrame.mainFrame &&
        action.navigationType == WKNavigationTypeLinkActivated &&
        !(action.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagOption |
            NSEventModifierFlagShift | NSEventModifierFlagControl)) &&
        [url hasPrefix:@"about:blank#"];
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    reply(web == _web && [self allowsAction:action] ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    BOOL allowed = web == _web && response.isForMainFrame && response.canShowMIMEType &&
        ![response.response isKindOfClass:NSHTTPURLResponse.class] &&
        [response.response.MIMEType isEqualToString:@"text/html"] &&
        [response.response.URL.absoluteString isEqualToString:@"about:blank"];
    reply(allowed ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)web didReceiveServerRedirectForProvisionalNavigation:(WKNavigation *)navigation {
    if (web == _web) [self stop];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (web != _web || !_pending || _pending != navigation) return;
    _pending = nil;
    _bootstrap = NO;
    _status = Ready;
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web == _web && _pending && _pending == navigation) [self stop];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web == _web && _pending && _pending == navigation) [self stop];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if (web == _web) [self stop];
}

- (void)webView:(WKWebView *)web didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
        completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    reply(NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}

- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    return nil;
}

- (void)webView:(WKWebView *)web navigationAction:(WKNavigationAction *)action
        didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    [download cancel:nil];
}

- (void)webView:(WKWebView *)web navigationResponse:(WKNavigationResponse *)response
        didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    [download cancel:nil];
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))reply {
    reply(nil);
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))reply API_AVAILABLE(macos(12.0)) {
    reply(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)web requestGeolocationPermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame
        decisionHandler:(void (^)(WKPermissionDecision))reply API_AVAILABLE(macos(27.0)) {
    reply(WKPermissionDecisionDeny);
}

@end

uint64_t codevisor_html_available(void) {
    if (@available(macOS 11.0, *)) return 1;
    return 0;
}

void codevisor_html_stop(uint64_t host, uint64_t slot) {
    NSWindow *window = previewWindow(host);
    if (!window || !previewKey(slot)) return;
    CodevisorHtmlPreview *preview = objc_getAssociatedObject(window, previewKey(slot));
    [preview stop];
    objc_setAssociatedObject(window, previewKey(slot), nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

uint64_t codevisor_html_begin(uint64_t host, uint64_t slot, uint64_t revision, const uint8_t *raw, uint64_t length) {
    @autoreleasepool {
        NSWindow *window = previewWindow(host);
        if (!previewKey(slot) || !window.contentView) return Failed;
        codevisor_html_stop(host, slot);
        NSMutableData *buffer = [NSMutableData dataWithLength:768 * 1024];
        uint64_t size = codevisor_prepare_html(raw, length, buffer.mutableBytes, buffer.length);
        if (!size || size > buffer.length) return Failed;
        NSString *document = [[NSString alloc] initWithBytes:buffer.bytes length:size encoding:NSUTF8StringEncoding];
        if (!document) return Failed;
        CodevisorHtmlPreview *preview = [[CodevisorHtmlPreview alloc] initWithHost:host window:window revision:revision];
        if (!preview) return Failed;
        objc_setAssociatedObject(window, previewKey(slot), preview, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [preview start:document];
        return preview.status;
    }
}

static NSRect previewRect(NSView *content, const float *p) {
    CGFloat y = content.isFlipped ? NSMinY(content.bounds) + p[1] : NSMaxY(content.bounds) - p[1] - p[3];
    return NSMakeRect(NSMinX(content.bounds) + p[0], y, p[2], p[3]);
}

uint64_t codevisor_html_place(uint64_t host, uint64_t slot, uint64_t revision, const float *geometry, uint64_t count, uint64_t mode) {
    NSWindow *window = previewWindow(host);
    if (!window || !previewKey(slot)) return Failed;
    CodevisorHtmlPreview *preview = objc_getAssociatedObject(window, previewKey(slot));
    if (!preview || preview.revision != revision || !window.contentView) return Failed;
    if (!geometry || count != 9) { [preview stop]; return Failed; }
    for (int i = 0; i < 9; i++) {
        if (!isfinite(geometry[i])) { [preview stop]; return Failed; }
    }
    NSView *content = window.contentView;
    [preview place:content frame:previewRect(content, geometry) clip:previewRect(content, geometry + 4)
        header:geometry[8] mode:mode];
    return preview.status;
}

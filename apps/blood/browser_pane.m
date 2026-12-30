#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <math.h>
#import "native_marks.h"

extern void *blood_mac_nswindow(uint64_t host);
extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);

static char browserKey;
static const NSUInteger browserLimit = 16;

static BOOL webAddress(NSURL *url) {
    return ([url.scheme.lowercaseString isEqual:@"https"] || [url.scheme.lowercaseString isEqual:@"http"]) &&
        url.host.length && !url.user && !url.password && url.absoluteString.length <= 16384;
}

NSURL *CodevisorBrowserURL(NSString *address, BOOL home) {
    NSString *text = [address stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!text.length || text.length > 16384 || [text containsString:@"\\"] ||
        [text rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    if (!home && ![text containsString:@"://"]) text = [@"https://" stringByAppendingString:text];
    NSURL *url = [NSURL URLWithString:text];
    if (!webAddress(url)) return nil;
    if (home && (url.query || url.fragment || (url.path.length && ![url.path isEqual:@"/"]))) return nil;
    return url;
}

NSURL *CodevisorBrowserLink(NSString *origin, NSString *link) {
    if (![origin isKindOfClass:NSString.class] || ![link isKindOfClass:NSString.class] ||
        !CodevisorBrowserURL(origin, YES) || [origin hasSuffix:@"/"] ||
        ![link hasPrefix:[origin stringByAppendingString:@"/"]] || link.length > 8192) return nil;
    NSURL *url = CodevisorBrowserURL(link, NO);
    return [url.absoluteString isEqualToString:link] ? url : nil;
}

static NSArray<NSImage *> *browserMarks(NSArray *paths) {
    if (![paths isKindOfClass:NSArray.class] || paths.count != 7) return nil;
    NSMutableArray *marks = [NSMutableArray array];
    for (NSString *path in paths) {
        if (![path isKindOfClass:NSString.class]) return nil;
        NSData *data = [path dataUsingEncoding:NSUTF8StringEncoding];
        NSImage *image = nativeMarkImage(data.bytes, data.length, 15);
        if (!image) return nil;
        [marks addObject:image];
    }
    return marks;
}

static NSButton *icon(NSImage *glyph, NSString *name, id owner, SEL action) {
    NSButton *button = [NSButton buttonWithImage:glyph target:owner action:action];
    button.bordered = NO;
    button.imageScaling = NSImageScaleProportionallyDown;
    button.toolTip = name;
    [button setAccessibilityLabel:name];
    return button;
}

@interface CodevisorBrowserPane : NSView <WKNavigationDelegate, WKUIDelegate, NSSearchFieldDelegate>
@property(nonatomic, readonly) NSString *origin;
@end

@interface CodevisorBrowserRegistry : NSObject
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, CodevisorBrowserPane *> *pages;
@property(nonatomic, strong) NSMutableSet<NSNumber *> *closed;
@property(nonatomic, weak) CodevisorBrowserPane *active;
@end

@implementation CodevisorBrowserRegistry @end

@implementation CodevisorBrowserPane {
    uint64_t _host, _visit;
    __weak NSResponder *_previous;
    WKWebView *_web;
    NSView *_bar;
    NSTextField *_address, *_status;
    NSSearchField *_search;
    NSArray<NSImage *> *_marks;
    NSButton *_back, *_forward, *_reload, *_find, *_done, *_go;
    id _monitor;
}

+ (WKWebView *)privateWebView {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.allowsAirPlayForMediaPlayback = NO;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    return [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
}

- (instancetype)initWithWindow:(NSWindow *)window host:(uint64_t)host visit:(uint64_t)visit launch:(NSDictionary *)launch {
    if (!(self = [super initWithFrame:NSZeroRect])) return nil;
    NSArray *marks = browserMarks(launch[@"marks"]);
    if (!marks) return nil;
    _origin = launch[@"origin"];
    _host = host;
    _marks = marks;
    _visit = visit;
    self.hidden = YES;
    self.clipsToBounds = YES;
    _web = [self.class privateWebView];
    if (!_web) return nil;
    _web.navigationDelegate = self;
    _web.UIDelegate = self;
    _web.allowsLinkPreview = NO;
    _web.allowsBackForwardNavigationGestures = YES;
    _bar = [NSView new];
    _back = icon(marks[0], @"Back", self, @selector(back:));
    _forward = icon(marks[1], @"Forward", self, @selector(forward:));
    _reload = icon(marks[2], @"Reload", self, @selector(reload:));
    _go = icon(marks[3], @"Go to address", self, @selector(go:));
    _find = icon(marks[4], @"Find on page", self, @selector(toggleFind:));
    _done = icon(marks[5], @"Close private browser", self, @selector(done:));
    _address = [NSTextField textFieldWithString:@""];
    _address.placeholderString = @"Enter a web address";
    _address.bezelStyle = NSTextFieldRoundedBezel;
    _address.usesSingleLineMode = YES;
    _address.lineBreakMode = NSLineBreakByTruncatingTail;
    _address.target = self;
    _address.action = @selector(go:);
    _address.cell.sendsActionOnEndEditing = NO;
    _address.automaticTextCompletionEnabled = NO;
    [_address setAccessibilityLabel:@"Address"];
    _address.delegate = self;
    _search = [NSSearchField new];
    _search.hidden = YES;
    _search.placeholderString = @"Find on page";
    [_search setAccessibilityLabel:@"Find on page"];
    _search.target = self;
    _search.action = @selector(findText:);
    _search.sendsSearchStringImmediately = YES;
    _search.recentsAutosaveName = nil;
    _search.maximumRecents = 0;
    _search.delegate = self;
    _status = [NSTextField labelWithString:@""];
    _status.textColor = NSColor.secondaryLabelColor;
    _status.alignment = NSTextAlignmentCenter;
    _status.font = [NSFont systemFontOfSize:12];
    _status.lineBreakMode = NSLineBreakByTruncatingTail;
    for (NSView *view in @[_back, _forward, _reload, _address, _go, _find, _done, _search, _status])
        [_bar addSubview:view];
    [self addSubview:_web];
    [self addSubview:_bar];
    [window.contentView addSubview:self];
    for (NSString *key in @[@"URL", @"loading", @"canGoBack", @"canGoForward"])
        [_web addObserver:self forKeyPath:key options:0 context:&browserKey];
    [self updateButtons];
    return self;
}

- (void)status:(NSString *)text {
    if ([_status.stringValue isEqual:text]) return;
    _status.stringValue = text;
    self.needsLayout = YES;
}

- (void)layout {
    [super layout];
    CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds);
    BOOL compact = w < 380;
    CGFloat b = compact ? 22 : 28, leading = compact ? 4 : 10;
    CGFloat tail = w - leading;
    CGFloat line = _status.stringValue.length ? 22 : 0;
    CGFloat height = 40 + line + (_search.hidden ? 0 : 32);
    _bar.frame = NSMakeRect(0, h - height, w, height);
    _web.frame = NSMakeRect(0, 0, w, MAX(0, h - height));
    CGFloat y = height - 32;
    _back.frame = NSMakeRect(leading, y, b, 24);
    _forward.frame = NSMakeRect(leading + b, y, b, 24);
    _reload.frame = NSMakeRect(leading + 2*b, y, b, 24);
    _done.frame = NSMakeRect(tail - b, y, b, 24);
    _find.frame = NSMakeRect(tail - 2*b, y, b, 24);
    _go.frame = NSMakeRect(tail - 3*b, y, b, 24);
    _go.hidden = compact;
    CGFloat x = leading + 3*b + 4;
    _address.frame = NSMakeRect(x, y + 1, MAX(1, tail - (compact ? 2 : 3)*b - x - 4), 22);
    _search.frame = NSMakeRect(leading, line + 6, MAX(1, tail - leading), 22);
    _status.frame = NSMakeRect(leading, 4, MAX(1, tail - leading), 17);
}

- (void)updateButtons {
    _back.enabled = _web.canGoBack;
    _forward.enabled = _web.canGoForward;
    NSString *label = _web.loading ? @"Stop Loading" : @"Reload";
    if (![_reload.toolTip isEqual:label]) {
        _reload.image = _marks[_web.loading ? 6 : 2];
        _reload.toolTip = label;
        [_reload setAccessibilityLabel:label];
    }
    _reload.enabled = _web.loading || webAddress(_web.URL);
}

- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (context != &browserKey) { [super observeValueForKeyPath:key ofObject:object change:change context:context]; return; }
    if (object != _web) return;
    if ([key isEqual:@"URL"] && !_address.currentEditor && webAddress(_web.URL))
        _address.stringValue = _web.URL.absoluteString;
    [self updateButtons];
}

- (void)controlTextDidEndEditing:(NSNotification *)note {
    if (note.object != _address || !_web) return;
    __weak CodevisorBrowserPane *weak = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        CodevisorBrowserPane *pane = weak;
        if (!pane || !pane->_web || pane->_address.currentEditor || pane->_web.loading) return;
        if (webAddress(pane->_web.URL)) pane->_address.stringValue = pane->_web.URL.absoluteString;
    });
}

- (void)visitURL:(NSURL *)url {
    if (!url) {
        [self status:_origin.length ? @"Enter an HTTP or HTTPS address." : @"Enter an address to start browsing privately."];
        if (!_origin.length && !self.hidden) [_address selectText:nil];
        return;
    }
    [self status:@""];
    _address.stringValue = url.absoluteString;
    if (!self.hidden) [self.window makeFirstResponder:_web];
    [_web loadRequest:[NSURLRequest requestWithURL:url]];
}

- (void)go:(id)sender {
    NSURL *url = CodevisorBrowserURL(_address.stringValue, NO);
    if (!url) {
        [self status:@"Use an HTTP or HTTPS address without a username or password."];
        [_address selectText:nil];
        return;
    }
    [self visitURL:url];
}

- (void)back:(id)sender { if (_web.canGoBack) [_web goBack]; }
- (void)forward:(id)sender { if (_web.canGoForward) [_web goForward]; }
- (void)reload:(id)sender {
    if (_web.loading) [_web stopLoading];
    else if (webAddress(_web.URL)) [_web reload];
}
- (void)done:(id)sender {
    CodevisorBrowserRegistry *registry = objc_getAssociatedObject(self.window, &browserKey);
    NSNumber *key = @(_visit);
    if (registry.pages[key] != self) return;
    [registry.closed addObject:key];
    [registry.pages removeObjectForKey:key];
    [self stop];
}

- (void)toggleFind:(id)sender {
    _search.hidden = !_search.hidden;
    self.needsLayout = YES;
    if (_search.hidden) {
        [self status:@""];
        [_web findString:@"" withConfiguration:nil completionHandler:^(WKFindResult *result) { (void)result; }];
        [self.window makeFirstResponder:_web];
    } else [_search selectText:nil];
}

- (void)findText:(id)sender {
    WKFindConfiguration *config = [WKFindConfiguration new];
    config.backwards = !!(NSApp.currentEvent.modifierFlags & NSEventModifierFlagShift);
    config.wraps = YES;
    NSString *query = _search.stringValue;
    __weak CodevisorBrowserPane *weak = self;
    [_web findString:query withConfiguration:config completionHandler:^(WKFindResult *result) {
        CodevisorBrowserPane *pane = weak;
        if (!pane || pane->_search.hidden || ![query isEqual:pane->_search.stringValue]) return;
        [pane status:query.length && !result.matchFound ? @"No matches" : @""];
    }];
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)view doCommandBySelector:(SEL)command {
    if (command != @selector(cancelOperation:)) return NO;
    [self status:@""];
    if (control == _search) [self toggleFind:nil];
    else {
        _address.stringValue = _web.URL.absoluteString ?: @"";
        [self.window makeFirstResponder:_web];
    }
    return YES;
}

- (BOOL)shortcut:(NSEvent *)event {
    if (!_host || [self isHiddenOrHasHiddenAncestor] || event.window != self.window || !self.window.isKeyWindow) return NO;
    NSUInteger mods = event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagShift |
        NSEventModifierFlagOption | NSEventModifierFlagControl);
    if (!(mods & NSEventModifierFlagCommand)) return NO;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString;
    if (mods == NSEventModifierFlagCommand) {
        if ([key isEqual:@"l"]) { [_address selectText:nil]; return YES; }
        if ([key isEqual:@"f"]) { _search.hidden ? [self toggleFind:nil] : [_search selectText:nil]; return YES; }
        if ([key isEqual:@"g"] && !_search.hidden) { [self findText:nil]; return YES; }
        if ([key isEqual:@"r"]) { [self reload:nil]; return YES; }
        if (([key isEqual:@"["] || [key isEqual:@"]"]) && ![self ownsFocus]) return NO;
        if ([key isEqual:@"["]) { [self back:nil]; return YES; }
        if ([key isEqual:@"]"]) { [self forward:nil]; return YES; }
        if ([key isEqual:@"0"]) { _web.pageZoom = 1; return YES; }
        if ([key isEqual:@"-"]) { _web.pageZoom = MAX(0.5, _web.pageZoom - 0.1); return YES; }
        if (key.length == 1 && [@"wkbt,123456789" containsString:key]) {
            [self removeFocus];
            blood_ui_post_event(_host, 7, 1, [key characterAtIndex:0], event.keyCode);
            return YES;
        }
    }
    if (!(mods & (NSEventModifierFlagControl | NSEventModifierFlagOption)) &&
        ([key isEqual:@"="] || [key isEqual:@"+"])) {
        _web.pageZoom = MIN(3, _web.pageZoom + 0.1);
        return YES;
    }
    return NO;
}

- (BOOL)ownsFocus {
    NSResponder *focus = self.window.firstResponder;
    return focus && (([focus isKindOfClass:NSView.class] && [(NSView *)focus isDescendantOf:self]) ||
        focus == _address.currentEditor || focus == _search.currentEditor);
}

- (void)removeFocus {
    if (![self ownsFocus]) return;
    if (self.window.firstResponder == _previous || ![self.window makeFirstResponder:_previous]) [self.window makeFirstResponder:nil];
}

- (void)park {
    if (self.hidden && !_monitor) return;
    if (_monitor) [NSEvent removeMonitor:_monitor];
    _monitor = nil;
    [self removeFocus];
    self.hidden = YES;
}

- (void)place:(NSRect)clip {
    if (NSIsEmptyRect(clip)) { [self park]; return; }
    if (!NSEqualRects(self.frame, clip)) self.frame = clip;
    if (!self.hidden) return;
    _previous = self.window.firstResponder;
    self.hidden = NO;
    __weak CodevisorBrowserPane *weak = self;
    _monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        return [weak shortcut:event] ? nil : event;
    }];
}

- (void)stop {
    if (!_host) return;
    _host = 0;
    [self park];
    for (NSString *key in @[@"URL", @"loading", @"canGoBack", @"canGoForward"])
        [_web removeObserver:self forKeyPath:key context:&browserKey];
    _web.navigationDelegate = nil;
    _web.UIDelegate = nil;
    [_web stopLoading];
    [_web removeFromSuperview];
    _web = nil;
    [self removeFromSuperview];
}

- (void)dealloc { [self stop]; }

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    BOOL allow = web == _web && action.targetFrame && !action.shouldPerformDownload && webAddress(action.request.URL);
    if (!allow && web == _web && (!action.targetFrame || action.targetFrame.mainFrame))
        [self status:@"This browser opens HTTP and HTTPS pages in the current tab."];
    reply(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    BOOL allow = web == _web && webAddress(response.response.URL) && response.canShowMIMEType;
    if (!allow && response.isForMainFrame) [self status:@"This file can’t be displayed here."];
    reply(allow ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)web didCommitNavigation:(WKNavigation *)navigation {
    [self status:@""];
    if (!_address.currentEditor) _address.stringValue = web.URL.absoluteString ?: @"";
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (!_address.currentEditor && webAddress(web.URL)) _address.stringValue = web.URL.absoluteString;
    if (error.code != NSURLErrorCancelled) [self status:@"Couldn’t load this page. Check the address and try again."];
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:web didFailProvisionalNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    [self status:@"The page stopped responding. Reload to try again."];
}

- (void)webView:(WKWebView *)web didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
        completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    reply([challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust]
        ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))reply {
    reply(nil);
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))reply {
    reply(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)web requestGeolocationPermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame
        decisionHandler:(void (^)(WKPermissionDecision))reply API_AVAILABLE(macos(27.0)) {
    reply(WKPermissionDecisionDeny);
}

@end

static NSRect browserRect(NSView *view, const float *p) {
    CGFloat y = view.isFlipped ? NSMinY(view.bounds) + p[1] : NSMaxY(view.bounds) - p[1] - p[3];
    return NSMakeRect(NSMinX(view.bounds) + p[0], y, p[2], p[3]);
}

static NSWindow *browserWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

uint64_t codevisor_browser_closed(uint64_t host) {
    CodevisorBrowserRegistry *registry = objc_getAssociatedObject(browserWindow(host), &browserKey);
    return registry.closed.anyObject.unsignedLongLongValue;
}

void codevisor_browser_park(uint64_t host, uint64_t visit) {
    CodevisorBrowserRegistry *registry = objc_getAssociatedObject(browserWindow(host), &browserKey);
    [registry.pages[@(visit)] park];
}

void codevisor_browser_drop(uint64_t host, uint64_t visit) {
    CodevisorBrowserRegistry *registry = objc_getAssociatedObject(browserWindow(host), &browserKey);
    NSNumber *key = @(visit);
    CodevisorBrowserPane *pane = registry.pages[key];
    [registry.pages removeObjectForKey:key];
    [registry.closed removeObject:key];
    [pane stop];
}

void codevisor_browser_stop(uint64_t host) {
    NSWindow *window = browserWindow(host);
    if (!window) return;
    CodevisorBrowserRegistry *registry = objc_getAssociatedObject(window, &browserKey);
    objc_setAssociatedObject(window, &browserKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    for (CodevisorBrowserPane *pane in registry.pages.allValues) [pane stop];
}

uint64_t codevisor_browser_place(uint64_t host, uint64_t visit, const uint8_t *raw, uint64_t length,
        const float *geometry, uint64_t count, uint64_t mode) {
    if (!visit || !geometry || count != 8 || mode > 1 || length > 16384 || (!raw && length)) return 0;
    NSWindow *window = browserWindow(host);
    NSView *content = window.contentView;
    if (!content) return 0;
    for (int i = 0; i < 8; ++i) if (!isfinite(geometry[i])) return 0;
    CodevisorBrowserRegistry *registry = objc_getAssociatedObject(window, &browserKey);
    NSNumber *key = @(visit);
    if ([registry.closed containsObject:key]) return 2;
    CodevisorBrowserPane *pane = registry.pages[key];
    if (!mode) { [pane park]; return pane ? 1 : 0; }
    BOOL create = !pane;
    if (create && (!length || registry.pages.count >= browserLimit)) return 0;
    NSURL *target = nil;
    NSDictionary *launch = nil;
    if (length) {
        NSData *data = [NSData dataWithBytes:raw length:length];
        launch = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
        if (![launch isKindOfClass:NSDictionary.class]) return 0;
        NSString *origin = launch[@"origin"];
        if (![origin isKindOfClass:NSString.class]) return 0;
        if (launch[@"link"] && ![launch[@"link"] isEqual:@""]) {
            if (pane && ![pane.origin isEqual:origin]) return 0;
            target = CodevisorBrowserLink(origin, launch[@"link"]);
            if (!target) return 0;
        }
    }
    if (create) {
        pane = [[CodevisorBrowserPane alloc] initWithWindow:window host:host visit:visit launch:launch];
        if (!pane) return 0;
        if (!registry) {
            registry = [CodevisorBrowserRegistry new];
            registry.pages = [NSMutableDictionary dictionary];
            registry.closed = [NSMutableSet set];
            objc_setAssociatedObject(window, &browserKey, registry, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        }
        registry.pages[key] = pane;
    }
    if (registry.active != pane) [registry.active park];
    registry.active = pane;
    NSRect rect = browserRect(content, geometry);
    [pane place:NSIntersectionRect(content.bounds, NSIntersectionRect(rect, browserRect(content, geometry+4)))];
    if (create || target) [pane visitURL:target ?: CodevisorBrowserURL(pane.origin, YES)];
    return 1;
}

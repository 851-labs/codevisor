#import "Browser.h"

extern void cvb_preview_ready(const void *context);
extern void cvb_preview_loaded(const void *context);

@interface CVBPreviewWebView : WKWebView
@property(nonatomic) BOOL covered;
@end

@implementation CVBPreviewWebView

- (void)setCovered:(BOOL)covered {
    _covered = covered;
    if (!covered) return;
    NSResponder *first = self.window.firstResponder;
    if ([first isKindOfClass:NSView.class] && [(NSView *)first isDescendantOf:self]) {
        [self.window makeFirstResponder:nil];
    }
}

- (BOOL)acceptsFirstResponder {
    return !self.covered && super.acceptsFirstResponder;
}

- (NSView *)hitTest:(NSPoint)point {
    return self.covered ? nil : [super hitTest:point];
}

- (NSArray *)accessibilityChildren {
    return self.covered ? @[] : [super accessibilityChildren];
}

- (id)accessibilityHitTest:(NSPoint)point {
    return self.covered ? nil : [super accessibilityHitTest:point];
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

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (self.covered) return NO;
    if (event.modifierFlags & NSEventModifierFlagCommand) {
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if ([key isEqualToString:@"s"] || [key isEqualToString:@"p"]) return NO;
        if ((event.modifierFlags & NSEventModifierFlagOption) && [key isEqualToString:@"i"]) return NO;
    }
    return [super performKeyEquivalent:event];
}

@end

@interface CVBPreview : NSObject <CVBViewOwner, WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, readonly) WKWebView *web;
@end

@implementation CVBPreview {
    const void *_context;
    WKNavigation *_pending;
    BOOL _ready;
    WKContentWorld *_model;
}

- (instancetype)initWithContext:(const void *)context model:(BOOL)model {
    if (!(self = [super init])) return nil;
    if (model) _model = [WKContentWorld worldWithName:@"CodevisorModel"];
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
    _web = [[CVBPreviewWebView alloc] initWithFrame:NSZeroRect configuration:config];
    if (!_web) return nil;
    _web.allowsLinkPreview = NO;
    _web.allowsBackForwardNavigationGestures = NO;
    if (@available(macOS 13.3, *)) _web.inspectable = NO;
    _web.navigationDelegate = self;
    _web.UIDelegate = self;
    _context = context;
    return self;
}

- (void)prepare {
    NSString *blob = _model ? @",{\"trigger\":{\"url-filter\":\"^blob:\"},\"action\":{\"type\":\"ignore-previous-rules\"}}" : @"";
    NSString *rules = [NSString stringWithFormat:
                       @"[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"block\"}},"
                       "{\"trigger\":{\"url-filter\":\"^about:\"},\"action\":{\"type\":\"ignore-previous-rules\"}},"
                       "{\"trigger\":{\"url-filter\":\"^data:\"},\"action\":{\"type\":\"ignore-previous-rules\"}}%@]", blob];
    __weak CVBPreview *weak = self;
    NSString *identifier = _model ? @"codevisor.model-preview.v1" : @"codevisor.html-preview.v1";
    [WKContentRuleListStore.defaultStore compileContentRuleListForIdentifier:identifier
        encodedContentRuleList:rules completionHandler:^(WKContentRuleList *list, NSError *error) {
        CVBPreview *owner = weak;
        if (!owner || !owner->_context) return;
        if (!list || error) { cvb_error(owner->_context, -1); return; }
        [owner.web.configuration.userContentController addContentRuleList:list];
        owner->_ready = YES;
        cvb_preview_ready(owner->_context);
    }];
}

- (BOOL)loadDocument:(const uint8_t *)bytes length:(size_t)length {
    if (!_context || !_ready) return NO;
    NSString *document = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    _pending = nil;
    if (document) _pending = [_web loadHTMLString:document baseURL:nil];
    if (!_pending) cvb_error(_context, -1);
    return _pending != nil;
}

- (void)detach {
    _context = NULL;
    _web.navigationDelegate = nil;
    _web.UIDelegate = nil;
    _pending = nil;
    [_web stopLoading];
}

- (BOOL)allowsAction:(WKNavigationAction *)action {
    if (!_context || !_ready || !action.targetFrame) return NO;
    if (@available(macOS 11.3, *)) {
        if (action.shouldPerformDownload) return NO;
    }
    if (action.navigationType != WKNavigationTypeOther && action.navigationType != WKNavigationTypeLinkActivated) return NO;
    CVBModifiers keys = CVBLinkModifiers(action);
    if (keys.tab || keys.shift || keys.alt) return NO;
    unsigned frame = action.targetFrame.mainFrame ? 0 : 1;
    if (frame == 0 && action.sourceFrame.mainFrame && action.navigationType == WKNavigationTypeLinkActivated) {
        cvb_preview_link(_context, action.request.URL.absoluteString.UTF8String);
    }
    return cvb_allow(_context, action.request.URL.absoluteString.UTF8String, frame, false, false, false);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    BOOL allowed = web == _web && [self allowsAction:action];
    reply(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    BOOL allowed = _context && _ready && web == _web && response.canShowMIMEType &&
        ![response.response isKindOfClass:NSHTTPURLResponse.class] &&
        cvb_allow(_context, response.response.URL.absoluteString.UTF8String, 3, false, false, false);
    reply(allowed ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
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

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (!_pending || navigation != _pending) return;
    _pending = nil;
    if (_context) cvb_preview_loaded(_context);
}

- (void)previewQuery:(NSString *)script model:(BOOL)model context:(void *)context reply:(CVBReply)reply {
    if (!_context || (_model != nil) != model || !_ready || !script || _pending) {
        reply(context, NULL);
        return;
    }
    WKContentWorld *world = _model ?: WKContentWorld.defaultClientWorld;
    [_web evaluateJavaScript:script inFrame:nil inContentWorld:world completionHandler:^(id result, NSError *error) {
        NSString *value = !error && [result isKindOfClass:NSString.class] ? result : nil;
        reply(context, value.UTF8String);
    }];
}

- (void)fail:(WKNavigation *)navigation error:(NSError *)error {
    if (!_context || !_pending || navigation != _pending) return;
    _pending = nil;
    if (!CVBNavigationCancelled(error)) cvb_error(_context, -1);
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self fail:navigation error:error];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self fail:navigation error:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    _pending = nil;
    if (_context) cvb_error(_context, -2);
}

@end

void *cvb_create_preview(const void *context, bool model) {
    CVBPreview *owner = [[CVBPreview alloc] initWithContext:context model:model];
    return (__bridge_retained void *)owner;
}

void cvb_preview_query(void *handle, bool model, const uint8_t *bytes, size_t length, void *context, CVBReply reply) {
    NSString *script = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    [(__bridge CVBPreview *)handle previewQuery:script model:model context:context reply:reply];
}

void cvb_cover_html(void *handle, bool covered) {
    CVBPreview *preview = (__bridge CVBPreview *)handle;
    ((CVBPreviewWebView *)preview.web).covered = covered;
}

void cvb_prepare_preview(void *handle) {
    [(__bridge CVBPreview *)handle prepare];
}

bool cvb_load_preview(void *handle, const uint8_t *bytes, size_t length) {
    return [(__bridge CVBPreview *)handle loadDocument:bytes length:length];
}

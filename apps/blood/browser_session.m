#import "browser_session.h"
#import "browser_address.h"
#import "browser_download.h"
#import "browser_upload.h"

static const NSUInteger popupLimit = 4;

typedef NS_ENUM(NSUInteger, BrowserBootstrap) {
    BrowserBootstrapNone,
    BrowserBootstrapAction,
    BrowserBootstrapResponse
};

static BOOL blankPage(NSURL *url) {
    return [url.absoluteString isEqual:@"about:blank"] || [url.absoluteString isEqual:@""];
}

static BOOL blankPopup(WKNavigationAction *action) {
    return action.navigationType == WKNavigationTypeOther && [action.request.HTTPMethod isEqual:@"GET"] &&
           blankPage(action.request.URL);
}

static NSString *browserOrigin(NSURL *url) {
    if (blankPage(url)) return @"about:blank";
    if (!CodevisorWebAddress(url)) return @"Unknown origin";
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:YES];
    if (!parts.encodedHost.length) return @"Unknown origin";
    NSString *origin = [NSString stringWithFormat:@"%@://%@", parts.scheme, parts.encodedHost];
    if (!parts.port) return origin;
    return [origin stringByAppendingFormat:@":%@", parts.port];
}

@interface CodevisorBrowserPopup : NSView <CodevisorBrowserLocation>
- (instancetype)initWithWebView:(WKWebView *)web transfer:(NSView *)transfer;
@end

@implementation CodevisorBrowserPopup {
    WKWebView *_web;
    NSView *_bar, *_transfer;
    NSTextField *_origin, *_status;
    NSButton *_back, *_forward, *_reload;
}

- (instancetype)initWithWebView:(WKWebView *)web transfer:(NSView *)transfer {
    if (!(self = [super initWithFrame:NSMakeRect(0, 0, 900, 720)])) return nil;
    _web = web;
    _transfer = transfer;
    _bar = [NSView new];
    _back = [NSButton buttonWithTitle:@"Back" target:self action:@selector(back:)];
    _forward = [NSButton buttonWithTitle:@"Forward" target:self action:@selector(forward:)];
    _reload = [NSButton buttonWithTitle:@"Reload" target:self action:@selector(reload:)];
    [_back bind:NSEnabledBinding toObject:web withKeyPath:@"canGoBack" options:nil];
    [_forward bind:NSEnabledBinding toObject:web withKeyPath:@"canGoForward" options:nil];
    _origin = [NSTextField labelWithString:@"about:blank"];
    _origin.lineBreakMode = NSLineBreakByTruncatingMiddle;
    [_origin setAccessibilityLabel:@"Page origin"];
    _status = [NSTextField labelWithString:@""];
    _status.textColor = NSColor.secondaryLabelColor;
    _status.lineBreakMode = NSLineBreakByTruncatingTail;
    for (NSView *view in @[_back, _forward, _reload, _origin, _status, _transfer]) [_bar addSubview:view];
    [self addSubview:_web];
    [self addSubview:_bar];
    return self;
}

- (void)dealloc {
    [_back unbind:NSEnabledBinding];
    [_forward unbind:NSEnabledBinding];
}

- (void)layout {
    [super layout];
    CGFloat width = NSWidth(self.bounds), height = NSHeight(self.bounds);
    CGFloat transfer = _transfer.hidden ? 0 : 28;
    CGFloat line = transfer + (_status.stringValue.length ? 22 : 0);
    CGFloat bar = 40 + line;
    _bar.frame = NSMakeRect(0, height - bar, width, bar);
    _web.frame = NSMakeRect(0, 0, width, MAX(0, height - bar));
    CGFloat x = 8;
    for (NSButton *button in @[_back, _forward, _reload]) {
        [button sizeToFit];
        [button setFrameOrigin:NSMakePoint(x, line + (40 - NSHeight(button.frame)) / 2)];
        x = NSMaxX(button.frame) + 2;
    }
    _origin.frame = NSMakeRect(x, line + 11, MAX(1, width - x - 10), 18);
    _status.frame = NSMakeRect(10, transfer + 3, width - 20, 18);
    _status.hidden = !_status.stringValue.length;
    _transfer.frame = NSMakeRect(10, 0, width - 20, transfer);
}

- (void)updateLocation:(NSString *)status {
    if (!status.length) {
        _origin.stringValue = browserOrigin(_web.URL);
        _origin.toolTip = _origin.stringValue;
    }
    _status.stringValue = status;
    self.needsLayout = YES;
}

- (void)back:(id)sender { if (_web.canGoBack) [_web goBack]; }
- (void)forward:(id)sender { if (_web.canGoForward) [_web goForward]; }
- (void)reload:(id)sender { if (CodevisorWebAddress(_web.URL)) [_web reload]; }

@end

@interface CodevisorBrowserSession () <NSWindowDelegate>
@end

@implementation CodevisorBrowserSession {
    __weak WKWebView *_browser;
    CodevisorBrowserUpload *_upload;
    CodevisorBrowserDownload *_download;
    NSMutableArray<CodevisorBrowserSession *> *_children;
    __weak CodevisorBrowserSession *_opener;
    NSWindow *_window;
    BrowserBootstrap _bootstrap;
}

- (instancetype)initWithWebView:(WKWebView *)web {
    if (!(self = [super initWithWebView:web])) return nil;
    _browser = web;
    _children = [NSMutableArray array];
    _upload = [[CodevisorBrowserUpload alloc] initWithWebView:web];
    _download = [[CodevisorBrowserDownload alloc] initWithWebView:web];
    return self;
}

- (NSView *)transfer { return _download; }

- (void)cancel {
    [super cancel];
    [_upload cancel];
    if (self.passive) [_download cancelPending];
    else [_download cancelSheet];
}

- (void)stop {
    [self stopAndCloseWindow:YES];
}

- (void)stopAndCloseWindow:(BOOL)close {
    WKWebView *web = _browser;
    NSWindow *window = _window;
    _browser = nil;
    _location = nil;
    _window = nil;
    window.delegate = nil;
    if (window) {
        web.UIDelegate = nil;
        web.navigationDelegate = nil;
    }
    [super stop];
    [_download cancel];
    for (CodevisorBrowserSession *child in _children.copy) [child stop];
    if (!window) return;

    [web stopLoading];
    [web removeFromSuperview];
    window.contentView = nil;
    if (close) [window close];
    CodevisorBrowserSession *parent = _opener;
    _opener = nil;
    if (parent) [parent->_children removeObjectIdenticalTo:self];
}

- (void)dealloc {
    for (CodevisorBrowserSession *child in _children.copy) [child stop];
}

- (void)windowWillClose:(NSNotification *)note {
    if (_window && note.object == _window) [self stopAndCloseWindow:NO];
}

- (void)webViewDidClose:(WKWebView *)web {
    if (web && _window && web == _browser) [self stop];
}

- (BOOL)canPresent {
    return !self.passive && _browser && !_browser.hiddenOrHasHiddenAncestor && !_browser.window.attachedSheet &&
        _browser.window.isVisible && !_browser.window.isMiniaturized && !NSIsEmptyRect(_browser.visibleRect);
}

- (NSUInteger)popupCount {
    NSUInteger count = _children.count;
    for (CodevisorBrowserSession *child in _children) count += child.popupCount;
    return count;
}

- (BOOL)hasPopupCapacity {
    if (!_browser) return NO;
    CodevisorBrowserSession *parent = _opener;
    if (parent) return [parent hasPopupCapacity];
    return !_window && self.popupCount < popupLimit;
}

- (BOOL)canOpenPopup:(WKNavigationAction *)action from:(WKWebView *)web {
    if (!web || web != _browser || action.targetFrame || action.shouldPerformDownload) return NO;
    if (![self canPresent] || !web.window.isKeyWindow || action.sourceFrame.webView != web) return NO;
    if (!CodevisorWebAddress(web.URL)) return NO;
    WKWebViewConfiguration *config = web.configuration;
    if (!config.websiteDataStore || config.preferences.javaScriptCanOpenWindowsAutomatically) return NO;
    if (config.websiteDataStore.persistent && (!_profileID || ![config.websiteDataStore.identifier isEqual:_profileID])) return NO;
    if (action.navigationType != WKNavigationTypeLinkActivated && action.navigationType != WKNavigationTypeOther &&
        action.navigationType != WKNavigationTypeFormSubmitted) return NO;
    NSURL *url = action.request.URL;
    if (!CodevisorWebAddress(url) && !blankPopup(action)) return NO;

    return [self hasPopupCapacity];
}

- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
        forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (![self canOpenPopup:action from:web]) return nil;
    if (configuration.websiteDataStore != web.configuration.websiteDataStore) return nil;
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    WKWebView *popup = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:configuration];
    if (!popup) return nil;
    popup.allowsLinkPreview = NO;
    popup.allowsBackForwardNavigationGestures = YES;

    CodevisorBrowserSession *child = [[CodevisorBrowserSession alloc] initWithWebView:popup];
    child.profileID = self.profileID;
    child->_opener = self;
    if (blankPopup(action)) child->_bootstrap = BrowserBootstrapAction;
    [_children addObject:child];
    popup.navigationDelegate = child;
    popup.UIDelegate = child;
    [child presentPopup:popup];
    return popup;
}

- (void)presentPopup:(WKWebView *)web {
    CodevisorBrowserPopup *content = [[CodevisorBrowserPopup alloc] initWithWebView:web transfer:self.transfer];
    _location = content;
    _window = [[NSWindow alloc] initWithContentRect:content.bounds
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    _window.releasedWhenClosed = NO;
    _window.restorable = NO;
    _window.tabbingMode = NSWindowTabbingModeDisallowed;
    _window.title = @"Private Browser";
    _window.contentMinSize = NSMakeSize(480, 320);
    _window.contentView = content;
    _window.delegate = self;
    [_window center];
    [_window makeKeyAndOrderFront:nil];
    [_window makeFirstResponder:web];
}

- (BOOL)allowAction:(WKNavigationAction *)action from:(WKWebView *)web {
    if (!web || web != _browser) return NO;
    if (!action.targetFrame) return [self canOpenPopup:action from:web];
    if (_bootstrap != BrowserBootstrapNone && action.targetFrame.mainFrame) {
        BOOL initial = _bootstrap == BrowserBootstrapAction;
        _bootstrap = BrowserBootstrapNone;
        if (initial && !action.shouldPerformDownload && blankPopup(action)) {
            _bootstrap = BrowserBootstrapResponse;
            return YES;
        }
    }
    return CodevisorWebAddress(action.request.URL);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    BOOL allow = [self allowAction:action from:web];
    if (allow && action.shouldPerformDownload) {
        reply(action.targetFrame.mainFrame && [self canPresent] ? WKNavigationActionPolicyDownload : WKNavigationActionPolicyCancel);
        return;
    }
    if (!allow && web == _browser && (!action.targetFrame || action.targetFrame.mainFrame))
        [_location updateLocation:@"This browser opens HTTP and HTTPS pages in the current tab."];
    reply(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    BOOL allow = web && web == _browser && CodevisorWebAddress(response.response.URL);
    BOOL file = !response.canShowMIMEType || CodevisorAttachment(response.response);
    if (web && web == _browser && response.isForMainFrame && _bootstrap != BrowserBootstrapNone) {
        if (_bootstrap == BrowserBootstrapResponse && !file && blankPage(response.response.URL)) allow = YES;
        _bootstrap = BrowserBootstrapNone;
    }
    if (file && allow && response.isForMainFrame && [self canPresent]) {
        reply(WKNavigationResponsePolicyDownload);
        return;
    }
    if ((!allow || file) && web == _browser && response.isForMainFrame)
        [_location updateLocation:@"This file can’t be displayed here."];
    reply(allow && !file ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)web navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download {
    if (web == _browser && !self.passive) [_download start:download];
    else [download cancel:nil];
}

- (void)webView:(WKWebView *)web navigationResponse:(WKNavigationResponse *)response didBecomeDownload:(WKDownload *)download {
    if (web == _browser && !self.passive) [_download start:download];
    else [download cancel:nil];
}

- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (web == _browser) [self cancel];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (web == _browser && [_location respondsToSelector:@selector(recordPage)]) [_location recordPage];
}

- (void)webView:(WKWebView *)web didCommitNavigation:(WKNavigation *)navigation {
    if (web != _browser) return;
    _bootstrap = BrowserBootstrapNone;
    [self cancel];
    [_location updateLocation:@""];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web != _browser) return;
    _bootstrap = BrowserBootstrapNone;
    if (([error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled) ||
        ([error.domain isEqual:@"WebKitErrorDomain"] && error.code == 102)) return;
    [_location updateLocation:@"Couldn’t load this page. Check the address and try again."];
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:web didFailProvisionalNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if (web != _browser) return;
    _bootstrap = BrowserBootstrapNone;
    [self cancel];
    [_location updateLocation:@"The page stopped responding. Reload to try again."];
}

- (void)webView:(WKWebView *)web didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
        completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    reply(web && web == _browser && [challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust]
        ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))reply {
    if (!web || web != _browser) { reply(nil); return; }
    if (self.passive) { reply(nil); return; }
    [_upload webView:web runOpenPanelWithParameters:parameters initiatedByFrame:frame completionHandler:reply];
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

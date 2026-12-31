#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <math.h>
#import "plugin_bridge.h"

extern void *blood_mac_nswindow(uint64_t host);

static char pluginKey;
static const NSUInteger visitLimit = 16;

typedef NS_ENUM(uint64_t, PluginPhase) { PluginBroken, PluginLoading, PluginReady };

@interface CodevisorPluginWebView : WKWebView
@end

@implementation CodevisorPluginWebView
- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    for (NSMenuItem *item in menu.itemArray) {
        if (![item.identifier isEqual:@"WKMenuItemIdentifierCopy"]) [menu removeItem:item];
    }
}

- (id)validRequestorForSendType:(NSPasteboardType)sendType returnType:(NSPasteboardType)returnType {
    return nil;
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return NSDragOperationNone; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender { return NO; }
@end

@interface CodevisorPluginProxy : NSObject <WKScriptMessageHandler>
@property(nonatomic, weak) id<WKScriptMessageHandler> target;
@end

@implementation CodevisorPluginProxy
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    [self.target userContentController:controller didReceiveScriptMessage:message];
}
@end

@interface CodevisorPluginPane : NSView <WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, readonly) CodevisorPluginBridge *bridge;
@property(nonatomic, readonly) PluginPhase phase;
@end

@interface CodevisorPluginRegistry : NSObject
@property(nonatomic, readonly) NSMutableDictionary<NSNumber *, CodevisorPluginPane *> *pages;
@property(nonatomic, weak) CodevisorPluginPane *active;
@end

@implementation CodevisorPluginRegistry
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _pages = [NSMutableDictionary dictionary];
    return self;
}
@end

static void teardown(WKWebView *web) {
    __block WKWebView *pending = web;
    void (^finish)(void) = ^{
        [pending stopLoading];
        pending = nil;
    };
    [web callAsyncJavaScript:@"await window.codevisorHost?.teardown('The tab was closed.')"
        arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
            (void)result;
            (void)error;
            finish();
        }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC), dispatch_get_main_queue(), finish);
}

@implementation CodevisorPluginPane {
    WKWebView *_web;
    WKFrameInfo *_frame;
    NSTextField *_status;
    NSBox *_cover;
    NSButton *_retry, *_expand;
    __weak NSResponder *_previous;
    BOOL _dark;
    id _monitor;
    NSTimeInterval _activation;
}

- (instancetype)initWithBridge:(CodevisorPluginBridge *)bridge {
    if (!(self = [super initWithFrame:NSZeroRect])) return nil;
    _bridge = bridge;
    self.hidden = YES;
    self.clipsToBounds = YES;
    self.wantsLayer = YES;
    _cover = [NSBox new];
    _cover.boxType = NSBoxCustom;
    _cover.borderWidth = 0;
    _cover.titlePosition = NSNoTitle;
    [self addSubview:_cover];
    _status = [NSTextField labelWithString:@"Loading plugin…"];
    _status.alignment = NSTextAlignmentCenter;
    _status.textColor = NSColor.secondaryLabelColor;
    _status.lineBreakMode = NSLineBreakByTruncatingTail;
    _retry = [NSButton buttonWithTitle:@"Retry" target:self action:@selector(retry:)];
    _expand = [NSButton buttonWithTitle:@"Fill Tab" target:self action:@selector(expand:)];
    [self addSubview:_status];
    [self addSubview:_retry];
    [self addSubview:_expand];
    return self;
}

- (NSColor *)background {
    if (!_dark) return NSColor.whiteColor;
    CGFloat gray = 30.0 / 255;
    return [NSColor colorWithSRGBRed:gray green:gray blue:gray alpha:1];
}

- (void)drawRect:(NSRect)dirty {
    [self.background setFill];
    NSRectFill(dirty);
    if (_bridge.border && _phase == PluginReady) {
        [NSColor.separatorColor setStroke];
        [NSBezierPath strokeRect:NSInsetRect(_web.frame, -0.5, -0.5)];
    }
}

- (void)layout {
    [super layout];
    CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds);
    _cover.frame = self.bounds;
    _status.frame = NSMakeRect(0, h/2, w, 20);
    _retry.frame = NSMakeRect((w-96)/2, h/2-38, 96, 32);
    NSRect box = self.bounds;
    if (!_expand.hidden) {
        BOOL pip = [_bridge.mode isEqual:@"pip"];
        CGFloat width = pip ? MIN(w, 420) : w;
        CGFloat height = MIN(MAX(0, h-34), _bridge.height);
        box = NSMakeRect(w-width, pip ? 0 : h-height-34, width, height);
        _expand.frame = NSMakeRect(w-96, NSMaxY(box), 96, 32);
    }
    if (_bridge.border && NSWidth(box) > 2 && NSHeight(box) > 2) box = NSInsetRect(box, 1, 1);
    _web.frame = box;
}

- (void)refresh {
    _status.hidden = _phase == PluginReady;
    _retry.hidden = _phase != PluginBroken;
    _expand.hidden = _phase != PluginReady || [_bridge.mode isEqual:@"fullscreen"];
    _cover.fillColor = self.background;
    _cover.hidden = _phase == PluginReady;
    self.needsLayout = YES;
    self.needsDisplay = YES;
}

- (void)installScripts:(WKUserContentController *)controller {
    if (_bridge.app) return;
    [controller removeAllUserScripts];
    [controller addUserScript:[[WKUserScript alloc] initWithSource:_bridge.startScript
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO]];
}

- (void)updateFrame:(WKFrameInfo *)frame {
    [_web callAsyncJavaScript:
        @"const state=window.__codevisorBridgeState;if(!state||state.context.themeMode===theme)return;"
         "state.context.themeMode=theme;state.themeVariables=variables;"
         "for(const [k,v] of Object.entries(variables))document.documentElement?.style.setProperty(k,v);"
         "window.dispatchEvent(new CustomEvent('codevisor:themechange',{detail:{themeMode:theme}}));"
        arguments:_bridge.themeArguments inFrame:frame inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}

- (void)sendTheme {
    if (![_bridge isShell:_web.URL]) return;
    [_web callAsyncJavaScript:@"window.codevisorHost?.setTheme(theme);document.documentElement.style.colorScheme=theme;"
        arguments:@{@"theme": _bridge.theme} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    if (_bridge.app) return;
    [self updateFrame:nil];
    if (_frame) [self updateFrame:_frame];
}

- (void)theme:(BOOL)dark {
    if (dark == _dark && self.appearance) return;
    _dark = dark;
    self.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    self.needsDisplay = YES;
    [_bridge updateTheme:dark];
    if (!_web) return;
    _web.underPageBackgroundColor = self.background;
    _cover.fillColor = self.background;
    [self installScripts:_web.configuration.userContentController];
    [self sendTheme];
}

- (void)dispose {
    WKWebView *web = _web;
    if (!web) return;
    _web = nil;
    _frame = nil;
    _activation = 0;
    web.navigationDelegate = nil;
    web.UIDelegate = nil;
    [web.configuration.userContentController removeAllScriptMessageHandlers];
    [web.configuration.userContentController removeAllUserScripts];
    [web removeFromSuperview];
    if ([_bridge isShell:web.URL]) teardown(web);
    else [web stopLoading];
}

- (void)fail:(NSString *)message {
    [self dispose];
    _phase = PluginBroken;
    _status.stringValue = message;
    [self refresh];
}

- (void)retry:(id)sender {
    [self dispose];
    [_bridge prepare:_dark];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    if (_bridge.app) config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    else config.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:_bridge.storeID];
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.allowsAirPlayForMediaPlayback = NO;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    CodevisorPluginProxy *proxy = [CodevisorPluginProxy new];
    proxy.target = self;
    [config.userContentController addScriptMessageHandler:proxy name:@"codevisorApp"];
    if (!_bridge.app) [config.userContentController addScriptMessageHandler:proxy name:@"codevisorBridge"];
    [self installScripts:config.userContentController];
    _web = [[CodevisorPluginWebView alloc] initWithFrame:self.bounds configuration:config];
    _web.navigationDelegate = self;
    _web.UIDelegate = self;
    _web.allowsLinkPreview = NO;
    _web.underPageBackgroundColor = self.background;
    [self addSubview:_web positioned:NSWindowBelow relativeTo:_cover];
    _phase = PluginLoading;
    _status.stringValue = @"Loading plugin…";
    [self refresh];
    if (![_web loadRequest:[NSURLRequest requestWithURL:_bridge.url]]) [self fail:@"Couldn’t start this plugin."];
}

- (void)acknowledge:(id)request {
    if (![request isKindOfClass:NSString.class]) request = NSNull.null;
    [self refresh];
    [_web callAsyncJavaScript:@"window.codevisorHost?.displayModeChanged(mode,requestId)"
        arguments:@{@"mode": _bridge.mode, @"requestId": request}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}

- (void)expand:(id)sender {
    [_bridge receive:@{@"type": @"displayMode", @"mode": @"fullscreen"} handler:@"codevisorApp" activated:NO];
    [self acknowledge:nil];
}

- (BOOL)trusted:(WKFrameInfo *)frame handler:(NSString *)handler {
    NSURL *url = frame.request.URL;
    WKSecurityOrigin *origin = frame.securityOrigin;
    NSInteger port = origin.port ?: 80;
    if (![origin.protocol isEqual:@"http"] || ![origin.host isEqual:url.host] || port != (url.port.integerValue ?: 80)) return NO;
    return [_bridge accepts:handler from:url main:frame.isMainFrame] && [_bridge isShell:_web.URL];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!_web || message.webView != _web || ![self trusted:message.frameInfo handler:message.name]) return;
    NSDictionary *body = message.body;
    if (![body isKindOfClass:NSDictionary.class]) return;
    NSString *type = body[@"type"];
    if ([type isEqual:@"ready"] && [message.name isEqual:@"codevisorBridge"]) {
        if (!message.frameInfo.isMainFrame) _frame = message.frameInfo;
        if (![body[@"value"] isEqual:_bridge.theme]) [self updateFrame:message.frameInfo];
        return;
    }
    if (self.hidden && ([type isEqual:@"openLink"] || [type isEqual:@"openUrl"])) return;
    BOOL activated = !self.hidden && self.window.isKeyWindow && _activation > NSProcessInfo.processInfo.systemUptime;
    if ([type isEqual:@"message"]) _activation = 0;
    switch ([_bridge receive:body handler:message.name activated:activated]) {
        case PluginIgnore: break;
        case PluginLayout: [self refresh]; break;
        case PluginDisplay: [self acknowledge:body[@"requestId"]]; break;
        case PluginFailure: [self fail:@"The plugin frame couldn’t load."]; break;
        case PluginClose: [self fail:@"The plugin ended its session."]; break;
    }
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    NSURL *url = action.request.URL;
    WKFrameInfo *target = action.targetFrame;
    if (web != _web || action.shouldPerformDownload) { reply(WKNavigationActionPolicyCancel); return; }
    BOOL replaces = !target.isMainFrame && [_bridge replacesFrame:target.request.URL withURL:url];
    if (target && !replaces && [_bridge allows:url main:target.isMainFrame]) {
        BOOL get = [action.request.HTTPMethod isEqual:@"GET"];
        reply(!target.isMainFrame || get ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    if ((!target || target.isMainFrame || replaces) && !self.hidden) [_bridge link:url.absoluteString];
    reply(WKNavigationActionPolicyCancel);
}

- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
        forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (web == _web && !self.hidden) [_bridge link:action.request.URL.absoluteString];
    return nil;
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)navigation
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    NSURLResponse *response = navigation.response;
    NSURL *url = response.URL;
    BOOL main = navigation.isForMainFrame;
    BOOL candidate = !main && [_bridge isFrameCandidate:url];
    NSInteger status = 200;
    if ([response isKindOfClass:NSHTTPURLResponse.class]) status = ((NSHTTPURLResponse *)response).statusCode;
    BOOL valid = web == _web && navigation.canShowMIMEType && [_bridge allows:url main:main];
    if ((main || candidate) && [url.scheme isEqual:@"http"])
        valid = valid && status == 200 && [response.MIMEType.lowercaseString isEqual:@"text/html"];
    if (!valid) {
        reply(WKNavigationResponsePolicyCancel);
        if (web == _web && (main || candidate))
            [self fail:status == 401 ? @"Plugin link expired. Reopen the tab." : @"Couldn’t load this plugin."];
        return;
    }
    if (!candidate) { reply(WKNavigationResponsePolicyAllow); return; }

    __weak CodevisorPluginPane *weak = self;
    [web callAsyncJavaScript:@"return document.getElementById('app')?.src"
        arguments:@{} inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld completionHandler:^(id source, NSError *error) {
            CodevisorPluginPane *pane = weak;
            if (!pane || pane->_web != web || error || ![pane.bridge isShell:web.URL] ||
                ![pane.bridge bindFrame:url declared:source]) {
                reply(WKNavigationResponsePolicyCancel);
                return;
            }
            [pane installScripts:web.configuration.userContentController];
            reply(WKNavigationResponsePolicyAllow);
        }];
}

- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (web != _web) return;
    _activation = 0;
    _frame = nil;
    _phase = PluginLoading;
    [self refresh];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (web != _web) return;
    _phase = PluginReady;
    [self sendTheme];
    [self refresh];
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web != _web || ([error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled)) return;
    if ([error.domain isEqual:@"WebKitErrorDomain"] && error.code == 102) return;
    [self fail:@"Couldn’t load this plugin."];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:web didFailNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if (web == _web) [self fail:@"The plugin stopped responding."];
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))reply {
    reply(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)web didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
        completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    BOOL trust = [challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust];
    reply(trust ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}

- (BOOL)focused {
    NSResponder *focus = self.window.firstResponder;
    return [focus isKindOfClass:NSView.class] && [(NSView *)focus isDescendantOf:self];
}

- (void)activate:(NSEvent *)event {
    if (self.hidden || event.window != self.window || _phase != PluginReady) return;
    if (event.type == NSEventTypeKeyDown) {
        if (![self focused] || event.isARepeat || (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl))) return;
    } else {
        NSPoint location = [self convertPoint:event.locationInWindow fromView:nil];
        if (![_web hitTest:location]) return;
    }
    _activation = event.timestamp + 5;
}

- (void)park {
    if (_monitor) [NSEvent removeMonitor:_monitor];
    _monitor = nil;
    _activation = 0;
    if ([self focused] && ![self.window makeFirstResponder:_previous]) [self.window makeFirstResponder:nil];
    self.hidden = YES;
}

- (void)place:(NSRect)clip {
    if (NSIsEmptyRect(clip)) { [self park]; return; }
    if (!NSEqualRects(self.frame, clip)) self.frame = clip;
    if (!self.hidden) return;
    _previous = self.window.firstResponder;
    self.hidden = NO;
    if (!_bridge.app) return;
    __weak CodevisorPluginPane *weak = self;
    _monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskKeyDown
        handler:^NSEvent *(NSEvent *event) {
            [weak activate:event];
            return event;
        }];
}

- (void)stop {
    [self park];
    [self dispose];
    [self removeFromSuperview];
}

- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
    [self dispose];
}

@end

static NSRect pluginRect(NSView *view, const float *p) {
    CGFloat y = view.isFlipped ? NSMinY(view.bounds) + p[1] : NSMaxY(view.bounds) - p[1] - p[3];
    return NSMakeRect(NSMinX(view.bounds) + p[0], y, p[2], p[3]);
}

static NSWindow *pluginWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

void codevisor_plugin_park(uint64_t host, uint64_t visit) {
    CodevisorPluginRegistry *registry = objc_getAssociatedObject(pluginWindow(host), &pluginKey);
    [registry.pages[@(visit)] park];
}

void codevisor_plugin_drop(uint64_t host, uint64_t visit) {
    CodevisorPluginRegistry *registry = objc_getAssociatedObject(pluginWindow(host), &pluginKey);
    CodevisorPluginPane *pane = registry.pages[@(visit)];
    [registry.pages removeObjectForKey:@(visit)];
    [pane stop];
}

void codevisor_plugin_stop(uint64_t host) {
    NSWindow *window = pluginWindow(host);
    if (!window) return;
    CodevisorPluginRegistry *registry = objc_getAssociatedObject(window, &pluginKey);
    objc_setAssociatedObject(window, &pluginKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    for (CodevisorPluginPane *pane in registry.pages.allValues) [pane stop];
}

uint64_t codevisor_plugin_event(uint64_t host, uint64_t visit, uint8_t *bytes, uint64_t capacity) {
    CodevisorPluginRegistry *registry = objc_getAssociatedObject(pluginWindow(host), &pluginKey);
    CodevisorPluginPane *pane = registry.pages[@(visit)];
    return [pane.bridge read:bytes capacity:capacity];
}

uint64_t codevisor_plugin_place(uint64_t host, uint64_t visit, const uint8_t *raw, uint64_t length,
        const float *geometry, uint64_t count, uint64_t dark) {
    if (!visit || !geometry || count != 8 || dark > 1 || (!raw && length)) return 0;
    for (int i = 0; i < 8; ++i) if (!isfinite(geometry[i])) return 0;
    NSWindow *window = pluginWindow(host);
    NSView *content = window.contentView;
    if (!content) return 0;
    CodevisorPluginRegistry *registry = objc_getAssociatedObject(window, &pluginKey);
    CodevisorPluginPane *pane = registry.pages[@(visit)];
    BOOL create = !pane;
    if (create && (!length || registry.pages.count >= visitLimit)) return 0;
    if (length) {
        CodevisorPluginBridge *bridge = [[CodevisorPluginBridge alloc] initWithBytes:raw length:length];
        if (!bridge || (pane && ![pane.bridge.launch isEqual:bridge.launch])) return 0;
        if (create) {
            pane = [[CodevisorPluginPane alloc] initWithBridge:bridge];
            if (!registry) {
                registry = [CodevisorPluginRegistry new];
                objc_setAssociatedObject(window, &pluginKey, registry, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            }
            registry.pages[@(visit)] = pane;
            [content addSubview:pane];
        }
    }
    if (registry.active != pane) [registry.active park];
    registry.active = pane;
    [pane theme:dark];
    NSRect rect = pluginRect(content, geometry);
    [pane place:NSIntersectionRect(content.bounds, NSIntersectionRect(rect, pluginRect(content, geometry+4)))];
    if (create) [pane retry:nil];
    return pane.phase;
}

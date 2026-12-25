#import "Browser.h"
#import <CommonCrypto/CommonDigest.h>
#import <Network/Network.h>

static NSUUID *CVBStoreIdentifier(NSString *key) {
    NSString *name = [@"codevisor-desktop:browser:" stringByAppendingString:key];
    NSData *bytes = [name dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
    return [[NSUUID alloc] initWithUUIDBytes:digest];
}

static void CVBRemoveStore(NSUUID *identifier, void *context, CVBReply reply, NSUInteger attempt) API_AVAILABLE(macos(14.0)) {
    dispatch_time_t when = dispatch_time(DISPATCH_TIME_NOW, attempt * 100 * NSEC_PER_MSEC);
    dispatch_after(when, dispatch_get_main_queue(), ^{
        [WKWebsiteDataStore removeDataStoreForIdentifier:identifier completionHandler:^(NSError *error) {
            if (error && attempt < 4) CVBRemoveStore(identifier, context, reply, attempt + 1);
            else reply(context, error ? NULL : "true");
        }];
    });
}

void cvb_clear_store(const char *key, void *context, CVBReply reply) {
    if (@available(macOS 14.0, *)) {
        NSUUID *identifier = CVBStoreIdentifier(@(key));
        CVBAfterCookieWrites(identifier, ^{
            WKWebsiteDataStore *store = [WKWebsiteDataStore dataStoreForIdentifier:identifier];
            [store removeDataOfTypes:WKWebsiteDataStore.allWebsiteDataTypes
                       modifiedSince:NSDate.distantPast
                   completionHandler:^{
                CVBRemoveStore(identifier, context, reply, 0);
            }];
        });
    } else {
        reply(context, NULL);
    }
}

static WKWebsiteDataStore *CVBBrowserStore(NSDictionary *proxy) API_AVAILABLE(macos(14.0)) {
    NSUUID *profile = CVBStoreIdentifier(proxy[@"profile"]);

    nw_endpoint_t endpoint = nw_endpoint_create_host([proxy[@"host"] UTF8String], [proxy[@"port"] UTF8String]);
    if (!endpoint) return nil;
    nw_protocol_options_t tls = [proxy[@"tls"] boolValue] ? nw_tls_create_options() : nil;
    nw_proxy_config_t route = nw_proxy_config_create_http_connect(endpoint, tls);
    if (!route) return nil;
    nw_proxy_config_set_failover_allowed(route, false);
    nw_proxy_config_set_username_and_password(route, [proxy[@"username"] UTF8String], [proxy[@"password"] UTF8String]);

    WKWebsiteDataStore *store = [WKWebsiteDataStore dataStoreForIdentifier:profile];
    store.proxyConfigurations = @[route];
    return store;
}

static NSArray<NSString *> *CVBObserved(void) {
    return @[@"URL", @"title", @"canGoBack", @"canGoForward"];
}

CVBModifiers CVBLinkModifiers(WKNavigationAction *action) {
    if (action.navigationType != WKNavigationTypeLinkActivated) return (CVBModifiers){0};
    NSEventModifierFlags flags = action.modifierFlags;
    return (CVBModifiers){
        .tab = (flags & NSEventModifierFlagCommand) || action.buttonNumber == 2,
        .shift = (flags & NSEventModifierFlagShift) != 0,
        .alt = (flags & NSEventModifierFlagOption) != 0,
    };
}

BOOL CVBNavigationCancelled(NSError *error) {
    if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled) return YES;
    return error.code == 102 && ([error.domain isEqualToString:@"WebKitErrorDomain"] ||
                                 [error.domain isEqualToString:WKErrorDomain]);
}

static void CVBSetFormURL(void *context, const char *url) {
    NSMutableURLRequest *request = (__bridge NSMutableURLRequest *)context;
    request.URL = [NSURL URLWithString:@(url)];
}

@interface CVBWebView ()
@property(nonatomic, copy) NSURL *openingLink;
@property(nonatomic, strong) WKNavigation *activeNavigation;
@end

@implementation CVBWebView

- (instancetype)initWithConfiguration:(WKWebViewConfiguration *)configuration {
    if ((self = [super init])) {
        _web = [[CVBPageView alloc] initWithFrame:NSZeroRect configuration:configuration];
        if (!_web) return nil;
    }
    return self;
}

- (void)connect:(const void *)context plugin:(BOOL)plugin {
    _context = context;
    _plugin = plugin;
    _web.navigationDelegate = self;
    _web.UIDelegate = self;
    CVBTrackClicks(self);
    WKUserContentController *controller = _web.configuration.userContentController;
    if (plugin) {
        [controller addScriptMessageHandler:self name:@"codevisorApp"];
        return;
    }
    [controller addScriptMessageHandler:self contentWorld:WKContentWorld.defaultClientWorld name:@"codevisorLink"];
    _web.allowsBackForwardNavigationGestures = YES;
    if (@available(macOS 13.3, *)) _web.inspectable = YES;
    for (NSString *key in CVBObserved()) [_web addObserver:self forKeyPath:key options:0 context:NULL];
    _observing = YES;
}

- (void)detach {
    CVBStopTrackingClicks(self);
    _context = NULL;
    _web.navigationDelegate = nil;
    _web.UIDelegate = nil;
    if (_observing) {
        for (NSString *key in CVBObserved()) [_web removeObserver:self forKeyPath:key];
        _observing = NO;
    }
    if (_plugin) {
        [_web.configuration.userContentController removeScriptMessageHandlerForName:@"codevisorApp"];
        [_web evaluateJavaScript:@"window.codevisorHost?.teardown('The tab was closed.')" completionHandler:nil];
    } else {
        [_web.configuration.userContentController removeScriptMessageHandlerForName:@"codevisorLink"
            contentWorld:WKContentWorld.defaultClientWorld];
    }
    [_web stopLoading];
}

- (void)publish {
    if (!_context || _failed || !_web.URL) return;
    cvb_state(_context, _plugin ? "" : _web.URL.absoluteString.UTF8String,
              _plugin ? "" : _web.title.UTF8String, _loading, _web.canGoBack, _web.canGoForward);
}

- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object
                       change:(NSDictionary *)change context:(void *)context {
    if (!_web.loading || _loading) [self publish];
}

- (void)performLinkCommand:(NSMenuItem *)item {
    if (!_context || _plugin) return;
    BOOL shift = (NSEvent.modifierFlags & NSEventModifierFlagShift) != 0;
    cvb_link(_context, [item.representedObject UTF8String], (int)item.tag, shift);
}

- (void)showLinkMenu:(NSString *)link {
    if (!_web.window.isKeyWindow || !cvb_link(_context, link.UTF8String, -1, false)) return;
    NSMenu *menu = [NSMenu new];
    NSArray *labels = [_linkCommands arrayByAddingObject:@"Inspect"];
    for (NSUInteger index = 0; index < labels.count; index++) {
        if (index == _linkCommands.count) [menu addItem:NSMenuItem.separatorItem];
        NSMenuItem *item = [menu addItemWithTitle:labels[index] action:@selector(performLinkCommand:) keyEquivalent:@""];
        item.target = self;
        item.tag = (NSInteger)index;
        item.representedObject = link;
    }
    NSValue *anchor = _linkAnchor;
    _linkAnchor = nil;
    [menu popUpMenuPositioningItem:nil atLocation:anchor ? anchor.pointValue : NSEvent.mouseLocation
        inView:anchor ? _web : nil];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!_context || !message.frameInfo.mainFrame || message.webView != _web) return;
    if (!_plugin) {
        if ([message.name isEqualToString:@"codevisorLink"] && message.world == WKContentWorld.defaultClientWorld
            && [message.body isKindOfClass:NSString.class]) [self showLinkMenu:message.body];
        return;
    }
    NSString *payload;
    if ([message.body isKindOfClass:NSString.class]) {
        payload = message.body;
    } else if ([message.body isKindOfClass:NSDictionary.class]) {
        NSData *data = [NSJSONSerialization dataWithJSONObject:message.body options:0 error:nil];
        payload = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    } else return;
    if (payload) cvb_message(_context, message.frameInfo.request.URL.absoluteString.UTF8String, payload.UTF8String);
}

- (BOOL)allowPopup:(WKNavigationAction *)action modifiers:(CVBModifiers)keys {
    bool mounted = !_plugin && _web.window != nil;
    return cvb_allow_popup(_context, action.request.URL.absoluteString.UTF8String, mounted,
                           keys.tab, keys.shift, keys.alt);
}

- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (!_context || web != _web || action.targetFrame) return nil;
    if (@available(macOS 11.3, *)) {
        if (!_plugin && action.shouldPerformDownload) return nil;
    }
    CVBModifiers keys = CVBPopupModifiers(self, action);
    if (![self allowPopup:action modifiers:keys] || _plugin) return nil;
    if (configuration.websiteDataStore != web.configuration.websiteDataStore) return nil;

    WKUserContentController *content = [WKUserContentController new];
    for (WKUserScript *script in web.configuration.userContentController.userScripts) [content addUserScript:script];
    configuration.userContentController = content;
    CVBWebView *child = [[CVBWebView alloc] initWithConfiguration:configuration];
    if (!child || !_context) return nil;
    child.openingLink = action.request.URL;
    child.linkCommands = _linkCommands;
    if (!cvb_adopt_popup(_context, action.request.URL.absoluteString.UTF8String, (__bridge void *)child,
                         keys.tab, keys.shift, keys.alt)) return nil;
    return child.web;
}

- (BOOL)redirectForm:(NSURLRequest *)request {
    if (_plugin || ![request.HTTPMethod isEqualToString:@"POST"]) return NO;
    NSMutableURLRequest *redirect = [request mutableCopy];
    if (!cvb_redirect_form(_context, request.URL.absoluteString.UTF8String, (__bridge void *)redirect, CVBSetFormURL)) {
        return NO;
    }
    if (redirect.URL) [_web loadRequest:redirect];
    return YES;
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    if (!_context || web != _web) { reply(WKNavigationActionPolicyCancel); return; }
    NSURLRequest *request = action.request;
    if (@available(macOS 11.3, *)) {
        if (!_plugin && action.shouldPerformDownload) {
            BOOL blob = [request.URL.scheme.lowercaseString isEqualToString:@"blob"];
            BOOL allowed = blob || cvb_allow(_context, request.URL.absoluteString.UTF8String, 0, false, false, false);
            reply(allowed ? WKNavigationActionPolicyDownload : WKNavigationActionPolicyCancel);
            return;
        }
    }
    CVBModifiers keys = CVBLinkModifiers(action);
    if (!action.targetFrame) {
        BOOL allowed = [self allowPopup:action modifiers:keys];
        reply(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    unsigned frame = action.targetFrame.mainFrame ? 0 : 1;
    BOOL openingLink = action.targetFrame.mainFrame && [_openingLink isEqual:request.URL];
    if (action.targetFrame.mainFrame) {
        _openingLink = nil;
        _menuWindow = NO;
    }
    if (!openingLink && (keys.tab || keys.shift)) frame = 2;
    if (frame == 0 && [self redirectForm:request]) {
        reply(WKNavigationActionPolicyCancel);
        return;
    }
    BOOL allowed = cvb_allow(_context, request.URL.absoluteString.UTF8String, frame, keys.tab, keys.shift, keys.alt);
    reply(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    if (response.forMainFrame) {
        if (!_context || !cvb_allow(_context, response.response.URL.absoluteString.UTF8String, 3, false, false, false)) {
            reply(WKNavigationResponsePolicyCancel);
            return;
        }
        if ([response.response isKindOfClass:NSHTTPURLResponse.class]) {
            NSInteger status = ((NSHTTPURLResponse *)response.response).statusCode;
            if ((_plugin && status >= 400) || (!_plugin && status == 502 && response.response.expectedContentLength == 0)) {
                _failed = YES;
                cvb_load_error(_context, (int)status, _plugin ? NULL : response.response.URL.absoluteString.UTF8String);
                reply(WKNavigationResponsePolicyCancel);
                return;
            }
        }
    }
    BOOL attachment = NO;
    if ([response.response isKindOfClass:NSHTTPURLResponse.class]) {
        NSString *value = [(NSHTTPURLResponse *)response.response valueForHTTPHeaderField:@"Content-Disposition"];
        NSString *type = [[value componentsSeparatedByString:@";"].firstObject
            stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
        attachment = [type.lowercaseString isEqualToString:@"attachment"];
    }
    if (!response.canShowMIMEType || attachment) {
        if (@available(macOS 11.3, *)) {
            if (!_plugin) {
                reply(WKNavigationResponsePolicyDownload);
                return;
            }
        }
        reply(WKNavigationResponsePolicyCancel);
        return;
    }
    reply(WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)navigation {
    _openingLink = nil;
    _activeNavigation = navigation;
    _failed = NO;
    _loading = YES;
    [self publish];
}

- (void)webView:(WKWebView *)web didCommitNavigation:(WKNavigation *)navigation {
    [self publish];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (_activeNavigation && _activeNavigation != navigation) return;
    _activeNavigation = nil;
    _loading = NO;
    [self publish];
}

- (void)fail:(NSError *)error navigation:(WKNavigation *)navigation {
    if (_activeNavigation && _activeNavigation != navigation) return;
    _activeNavigation = nil;
    if (!_context || CVBNavigationCancelled(error)) return;
    _loading = NO;
    _failed = YES;
    NSURL *url = error.userInfo[NSURLErrorFailingURLErrorKey];
    cvb_load_error(_context, [error.domain isEqualToString:NSURLErrorDomain] ? (int)error.code : -1,
                   !_plugin && [url isKindOfClass:NSURL.class] ? url.absoluteString.UTF8String : NULL);
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self fail:error navigation:navigation];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self fail:error navigation:navigation];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    _failed = YES;
    if (_context) cvb_error(_context, -2);
}

- (void)webViewDidClose:(WKWebView *)web {
    if (_context && web == _web) cvb_page_closed(_context);
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))reply API_AVAILABLE(macos(12.0)) {
    reply(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)web navigationAction:(WKNavigationAction *)action
        didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    download.delegate = self;
}

- (void)webView:(WKWebView *)web navigationResponse:(WKNavigationResponse *)response
        didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    download.delegate = self;
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))reply {
    if (_plugin || !web.window) { reply(nil); return; }
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    panel.canChooseDirectories = parameters.allowsDirectories;
    [panel beginSheetModalForWindow:web.window completionHandler:^(NSModalResponse result) {
        reply(result == NSModalResponseOK ? panel.URLs : nil);
    }];
}

- (NSAlert *)dialog:(NSString *)message frame:(WKFrameInfo *)frame {
    NSAlert *alert = [NSAlert new];
    alert.messageText = frame.securityOrigin.host ?: @"Browser";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"OK"];
    return alert;
}

- (void)webView:(WKWebView *)web runJavaScriptAlertPanelWithMessage:(NSString *)message
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))reply {
    if (_plugin || !web.window) { reply(); return; }
    NSAlert *alert = [self dialog:message frame:frame];
    [alert beginSheetModalForWindow:web.window completionHandler:^(NSModalResponse __unused result) { reply(); }];
}

- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)message
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))reply {
    if (_plugin || !web.window) { reply(NO); return; }
    NSAlert *alert = [self dialog:message frame:frame];
    [alert addButtonWithTitle:@"Cancel"];
    [alert beginSheetModalForWindow:web.window completionHandler:^(NSModalResponse result) {
        reply(result == NSAlertFirstButtonReturn);
    }];
}

- (void)webView:(WKWebView *)web runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
        defaultText:(NSString *)text initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString *))reply {
    if (_plugin || !web.window) { reply(nil); return; }
    NSAlert *alert = [self dialog:prompt frame:frame];
    [alert addButtonWithTitle:@"Cancel"];
    NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 280, 24)];
    field.stringValue = text ?: @"";
    alert.accessoryView = field;
    alert.window.initialFirstResponder = field;
    [alert beginSheetModalForWindow:web.window completionHandler:^(NSModalResponse result) {
        reply(result == NSAlertFirstButtonReturn ? field.stringValue : nil);
    }];
}

@end

void *cvb_create(const void *context, const char *proxyJSON, const char *script) {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    if (proxyJSON) {
        if (@available(macOS 14.0, *)) {
            NSDictionary *proxy = [NSJSONSerialization JSONObjectWithData:
                [NSData dataWithBytes:proxyJSON length:strlen(proxyJSON)] options:0 error:nil];
            if (!proxy) return NULL;
            WKWebsiteDataStore *store = CVBBrowserStore(proxy);
            if (!store) return NULL;
            config.websiteDataStore = store;
            config.upgradeKnownHostsToHTTPS = NO;
            config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
        } else return NULL;
    } else {
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    }
    if (script) {
        WKUserScript *userScript = [[WKUserScript alloc] initWithSource:@(script)
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:proxyJSON == NULL];
        [config.userContentController addUserScript:userScript];
    }
    CVBWebView *owner = [[CVBWebView alloc] initWithConfiguration:config];
    owner.loading = YES;
    [owner connect:context plugin:proxyJSON == NULL];
    return (__bridge_retained void *)owner;
}

void *cvb_retain_popup(void *handle, const void *context, const char *profile) {
    CVBWebView *owner = CVBGet(handle);
    if (@available(macOS 14.0, *)) {
        WKWebsiteDataStore *store = owner.web.configuration.websiteDataStore;
        if (!store.proxyConfigurations.count || ![store.identifier isEqual:CVBStoreIdentifier(@(profile))]) return NULL;
    } else return NULL;
    [owner connect:context plugin:NO];
    return (__bridge_retained void *)owner;
}

void cvb_links(void *handle, const char *script, const char *labels) {
    CVBWebView *owner = CVBGet(handle);
    if (owner.plugin) return;
    owner.linkCommands = [NSJSONSerialization JSONObjectWithData:
        [NSData dataWithBytes:labels length:strlen(labels)] options:0 error:nil];
    WKUserContentController *controller = owner.web.configuration.userContentController;
    WKContentWorld *world = WKContentWorld.defaultClientWorld;
    [controller addUserScript:[[WKUserScript alloc] initWithSource:@(script)
        injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES inContentWorld:world]];
}

void *cvb_view(void *handle) {
    id<CVBViewOwner> owner = (__bridge id<CVBViewOwner>)handle;
    WKWebView *web = owner.web;
    return web.superview ? NULL : (__bridge void *)web;
}

void cvb_destroy(void *handle) {
    id<CVBViewOwner> owner = (__bridge_transfer id<CVBViewOwner>)handle;
    [owner detach];
}

void cvb_load(void *handle, const char *url) {
    CVBWebView *owner = CVBGet(handle);
    NSURL *target = [NSURL URLWithString:@(url)];
    if (target) [owner.web loadRequest:[NSURLRequest requestWithURL:target]];
}

void cvb_action(void *handle, int command, double factor) {
    CVBWebView *owner = CVBGet(handle);
    WKWebView *web = owner.web;
    switch (command) {
        case 0: [web goBack]; break;
        case 1: [web goForward]; break;
        case 2: [web reload]; break;
        case 3: [web reloadFromOrigin]; break;
        case 4: [web stopLoading]; owner.loading = NO; break;
        case 5: web.pageZoom = factor; break;
    }
}

void cvb_script(void *handle, const char *script) {
    [CVBGet(handle).web evaluateJavaScript:@(script) completionHandler:nil];
}

void cvb_evaluate(void *handle, uint8_t query, uint64_t revision, const char *script) {
    __weak CVBWebView *weak = CVBGet(handle);
    [weak.web evaluateJavaScript:@(script) inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
        completionHandler:^(id result, NSError *__unused error) {
            CVBWebView *owner = weak;
            if (!owner.context || !result || ![NSJSONSerialization isValidJSONObject:result]) return;
            NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
            NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            if (json) cvb_evaluated(owner.context, query, revision, json.UTF8String);
        }];
}

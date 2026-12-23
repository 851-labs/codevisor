#import "Browser.h"
#import <CommonCrypto/CommonDigest.h>
#import <Network/Network.h>

// Network.framework proxy configurations are per website data store. Never
// change the default WebKit store or the system's proxy settings.
static WKWebsiteDataStore *CVBBrowserStore(NSDictionary *proxy) API_AVAILABLE(macos(14.0)) {
    NSString *key = proxy[@"profile"];
    NSString *name = [@"codevisor-desktop:browser:" stringByAppendingString:key];
    NSData *bytes = [name dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
    NSUUID *profile = [[NSUUID alloc] initWithUUIDBytes:digest];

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

@implementation CVBWebView

- (instancetype)initWithConfiguration:(WKWebViewConfiguration *)configuration {
    if ((self = [super init])) {
        _web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:configuration];
        _web.navigationDelegate = self;
        _web.UIDelegate = self;
    }
    return self;
}

- (void)detach {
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

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!_plugin || !_context || !message.frameInfo.mainFrame || message.webView != _web) return;
    NSString *payload;
    if ([message.body isKindOfClass:NSString.class]) {
        payload = message.body;
    } else if ([message.body isKindOfClass:NSDictionary.class]) {
        NSData *data = [NSJSONSerialization dataWithJSONObject:message.body options:0 error:nil];
        payload = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    } else return;
    if (payload) cvb_message(_context, message.frameInfo.request.URL.absoluteString.UTF8String, payload.UTF8String);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    BOOL newTab = !action.targetFrame || (action.navigationType == WKNavigationTypeLinkActivated &&
        ((action.modifierFlags & NSEventModifierFlagCommand) || action.buttonNumber == 2));
    unsigned frame = newTab ? 2 : (action.targetFrame.mainFrame ? 0 : 1);
    if (@available(macOS 11.3, *)) {
        if (_context && !_plugin && action.shouldPerformDownload) {
            if ([action.request.URL.scheme.lowercaseString isEqualToString:@"blob"]) {
                reply(WKNavigationActionPolicyDownload);
                return;
            }
            frame = 0;
        }
    }
    if (!_context || !cvb_allow(_context, action.request.URL.absoluteString.UTF8String, frame)) {
        reply(WKNavigationActionPolicyCancel);
        return;
    }
    if (@available(macOS 11.3, *)) {
        if (!_plugin && action.shouldPerformDownload) {
            reply(WKNavigationActionPolicyDownload);
            return;
        }
    }
    reply(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    if (response.forMainFrame) {
        if (!_context || !cvb_allow(_context, response.response.URL.absoluteString.UTF8String, 3)) {
            reply(WKNavigationResponsePolicyCancel);
            return;
        }
        if ([response.response isKindOfClass:NSHTTPURLResponse.class]) {
            NSInteger status = ((NSHTTPURLResponse *)response.response).statusCode;
            if ((_plugin && status >= 400) || (!_plugin && status == 502 && response.response.expectedContentLength == 0)) {
                _failed = YES;
                cvb_error(_context, (int)status);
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
    _failed = NO;
    _loading = YES;
    [self publish];
}

- (void)webView:(WKWebView *)web didCommitNavigation:(WKNavigation *)navigation {
    [self publish];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    _loading = NO;
    [self publish];
}

- (void)fail:(NSError *)error {
    if (!_context || error.code == NSURLErrorCancelled ||
        ([error.domain isEqualToString:WKErrorDomain] && error.code == 102)) return;
    _loading = NO;
    _failed = YES;
    cvb_error(_context, [error.domain isEqualToString:NSURLErrorDomain] ? (int)error.code : -1);
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self fail:error];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self fail:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    _failed = YES;
    if (_context) cvb_error(_context, -2);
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
    owner.context = context;
    owner.plugin = proxyJSON == NULL;
    owner.loading = YES;
    if (owner.plugin) {
        [owner.web.configuration.userContentController addScriptMessageHandler:owner name:@"codevisorApp"];
    } else {
        owner.web.allowsBackForwardNavigationGestures = YES;
        if (@available(macOS 13.3, *)) owner.web.inspectable = YES;
        for (NSString *key in CVBObserved()) [owner.web addObserver:owner forKeyPath:key options:0 context:NULL];
        owner.observing = YES;
    }
    return (__bridge_retained void *)owner;
}

void *cvb_view(void *handle) {
    return (__bridge void *)CVBGet(handle).web;
}

void cvb_destroy(void *handle) {
    CVBWebView *owner = (__bridge_transfer CVBWebView *)handle;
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

void cvb_find(void *handle, uint64_t revision, const char *script) {
    __weak CVBWebView *weak = CVBGet(handle);
    [weak.web evaluateJavaScript:@(script) inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
        completionHandler:^(id result, NSError *__unused error) {
            CVBWebView *owner = weak;
            if (!owner.context || ![result isKindOfClass:NSArray.class]) return;
            NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
            NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            if (json) cvb_found(owner.context, revision, json.UTF8String);
        }];
}

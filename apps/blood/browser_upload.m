#import <AppKit/AppKit.h>
#import "browser_upload.h"

@interface CodevisorUploadRequest : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, strong) NSOpenPanel *panel;
@property(nonatomic, strong) WKFrameInfo *frame;
@property(nonatomic, copy) NSURL *page;
@property(nonatomic, copy) NSString *origin;
@property(nonatomic) BOOL directories;
@property(nonatomic) BOOL multiple;
@property(nonatomic, copy) void (^reply)(NSArray<NSURL *> * _Nullable);
@end

@implementation CodevisorUploadRequest
@end

static BOOL webScheme(NSString *scheme) {
    return [scheme isEqual:@"https"] || [scheme isEqual:@"http"];
}

static BOOL uploadPage(NSURL *page) {
    return webScheme(page.scheme.lowercaseString) && page.host.length && !page.user && !page.password;
}

static NSString *uploadOrigin(WKSecurityOrigin *origin) {
    NSString *scheme = origin.protocol.lowercaseString;
    NSString *host = origin.host;
    NSInteger port = origin.port;
    if (!webScheme(scheme) || !host.length || port < 0 || port > 65535) return nil;
    if ([host containsString:@":"] && ![host hasPrefix:@"["])
        host = [NSString stringWithFormat:@"[%@]", host];

    NSString *address = [NSString stringWithFormat:@"%@://%@", scheme, host];
    NSURL *url = [NSURL URLWithString:address encodingInvalidCharacters:NO];
    if (!url.host.length || url.user || url.password || url.port || url.path.length || url.query || url.fragment) return nil;
    if (!port) return address;
    return [address stringByAppendingFormat:@":%ld", (long)port];
}

static BOOL uploadItem(NSURL *url, BOOL directories) {
    if (![url isKindOfClass:NSURL.class] || !url.isFileURL || !url.path.isAbsolutePath) return NO;
    if (url.host.length || url.user || url.password || url.port || url.query || url.fragment || url.baseURL) return NO;

    [url removeAllCachedResourceValues];
    NSArray *keys = @[NSURLFileResourceTypeKey, NSURLIsReadableKey, NSURLIsAliasFileKey];
    NSDictionary *values = [url resourceValuesForKeys:keys error:NULL];
    if (![values[NSURLIsReadableKey] boolValue] || ![values[NSURLIsAliasFileKey] isEqual:@NO]) return NO;
    NSString *type = directories ? NSURLFileResourceTypeDirectory : NSURLFileResourceTypeRegular;
    return [values[NSURLFileResourceTypeKey] isEqual:type];
}

@implementation CodevisorBrowserUpload {
    __weak WKWebView *_web;
    CodevisorUploadRequest *_pending;
}

- (instancetype)initWithWebView:(WKWebView *)web {
    if (!(self = [super init])) return nil;
    _web = web;
    return self;
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame
        completionHandler:(WK_SWIFT_UI_ACTOR void (^)(NSArray<NSURL *> * _Nullable URLs))completionHandler {
    NSWindow *window = webView.window;
    NSURL *page = webView.URL;
    NSString *origin = uploadOrigin(frame.securityOrigin);
    if (_pending || !parameters || webView != _web || frame.webView != webView ||
        !origin || !uploadPage(page) || ![self visibleInWindow:window sheet:nil]) {
        completionHandler(nil);
        return;
    }

    CodevisorUploadRequest *request = [CodevisorUploadRequest new];
    request.window = window;
    request.page = page;
    request.origin = origin;
    request.frame = frame;
    request.multiple = parameters.allowsMultipleSelection;
    request.directories = parameters.allowsDirectories;
    request.reply = completionHandler;
    _pending = request;
    [self present:request];
}

- (void)cancel {
    CodevisorUploadRequest *request = _pending;
    if (!request) return;
    _pending = nil;
    [request.panel cancel:nil];
    request.reply(nil);
}

- (void)dealloc { [self cancel]; }

- (NSApplication *)application { return NSApp; }

- (NSOpenPanel *)openPanel { return [NSOpenPanel openPanel]; }

- (BOOL)visibleInWindow:(NSWindow *)window sheet:(NSOpenPanel *)panel {
    WKWebView *web = _web;
    if (!window || web.window != window || web.isHiddenOrHasHiddenAncestor || NSIsEmptyRect(web.visibleRect)) return NO;
    if (!window.isVisible || window.isMiniaturized || !window.isOnActiveSpace) return NO;
    if (!panel && !(window.occlusionState & NSWindowOcclusionStateVisible)) return NO;
    if (window.attachedSheet && window.attachedSheet != panel) return NO;
    NSApplication *app = self.application;
    if (!app.isActive) return NO;
    NSWindow *key = app.keyWindow;
    if (panel && !key) return app.mainWindow == window;
    return key == window || (panel && key == panel);
}

- (BOOL)current:(CodevisorUploadRequest *)request sheet:(NSOpenPanel *)panel {
    WKWebView *web = _web;
    return web && request.frame.webView == web && [request.page isEqual:web.URL] &&
        [request.origin isEqual:uploadOrigin(request.frame.securityOrigin)] &&
        [self visibleInWindow:request.window sheet:panel];
}

- (void)present:(CodevisorUploadRequest *)request {
    NSOpenPanel *panel = [self openPanel];
    panel.canChooseFiles = !request.directories;
    panel.canChooseDirectories = request.directories;
    panel.allowsMultipleSelection = request.multiple;
    panel.resolvesAliases = NO;
    panel.prompt = @"Upload";
    NSString *items = request.directories ? @"the contents of selected folders" : @"selected files";
    panel.message = [NSString stringWithFormat:@"Upload %@ to %@?", items, request.origin];
    if (request != _pending) return;
    if (!panel || ![self current:request sheet:nil]) {
        [self cancel];
        return;
    }
    request.panel = panel;

    __weak CodevisorBrowserUpload *owner = self;
    __weak CodevisorUploadRequest *pending = request;
    [panel beginSheetModalForWindow:request.window completionHandler:^(NSModalResponse result) {
        [owner dismissed:pending result:result];
    }];
}

- (void)dismissed:(CodevisorUploadRequest *)request result:(NSModalResponse)result {
    if (request != _pending || !request.panel) return;
    NSOpenPanel *panel = request.panel;
    request.panel = nil;
    NSArray<NSURL *> *urls = nil;
    if (result == NSModalResponseOK && [self current:request sheet:panel]) urls = [panel.URLs copy];
    if (!urls.count || (!request.multiple && urls.count != 1)) {
        [self cancel];
        return;
    }

    BOOL directories = request.directories;
    __weak CodevisorBrowserUpload *owner = self;
    __weak CodevisorUploadRequest *pending = request;
    [self performFileCheck:^BOOL{
        for (NSURL *url in urls) if (!uploadItem(url, directories)) return NO;
        return YES;
    } completion:^(BOOL valid) {
        [owner finish:pending sheet:panel urls:valid ? urls : nil];
    }];
}

- (void)performFileCheck:(BOOL (^)(void))check completion:(void (^)(BOOL))completion {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        BOOL valid = check();
        dispatch_async(dispatch_get_main_queue(), ^{ completion(valid); });
    });
}

- (void)finish:(CodevisorUploadRequest *)request sheet:(NSOpenPanel *)panel urls:(NSArray<NSURL *> *)urls {
    if (!request || request != _pending) return;
    if (![self current:request sheet:panel]) urls = nil;
    _pending = nil;
    request.reply(urls);
}

@end

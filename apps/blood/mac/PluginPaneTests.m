#import "../plugin_bridge.h"
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <assert.h>
#include <math.h>

static NSWindow *window;

void *blood_mac_nswindow(uint64_t host) {
    return host == 4 ? (__bridge void *)window : NULL;
}

static NSString *const ordinary = @"http://127.0.0.1:8123/v1/plugins/panes/Launch-_.42/";
static NSString *const application = @"http://127.0.0.1:8123/v1/plugins/apps/v-1?token=Launch-_.42";
static NSString *const shell = @"codevisorApp";
static NSString *const bridge = @"codevisorBridge";

static CodevisorPluginBridge *Launch(NSString *url, NSString *view) {
    NSDictionary *fields = @{@"plugin": @"abc", @"workspace": @"w1", @"cwd": @"/tmp/\"quoted\"",
        @"pane": @"p1", @"view": view, @"url": url};
    NSData *data = [NSJSONSerialization dataWithJSONObject:fields options:0 error:NULL];
    CodevisorPluginBridge *result = [[CodevisorPluginBridge alloc] initWithBytes:data.bytes length:data.length];
    [result prepare:YES];
    return result;
}

static NSDictionary *Read(CodevisorPluginBridge *page) {
    uint8_t bytes[16384];
    uint64_t length = [page read:bytes capacity:sizeof(bytes)];
    if (!length) return nil;
    NSData *data = [NSData dataWithBytes:bytes length:length];
    return [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
}

static void CheckLaunch(void) {
    assert(!Launch(ordinary, @"v-1"));
    assert(!Launch(application, @""));
    assert(!Launch(application, @"v-2"));
    assert(!Launch([application stringByAppendingString:@"&token=second"], @"v-1"));
    assert(!Launch([application stringByAppendingString:@"&redirect=evil"], @"v-1"));
    assert(!Launch([application stringByAppendingString:@"#fragment"], @"v-1"));
    assert(!Launch(@"http://127.0.0.1:8123/v1/plugins/apps/v-1?token=a%2Eb", @"v-1"));
    for (NSString *base in @[@"http://localhost:8123", @"http://127.1:8123", @"https://127.0.0.1:8123",
            @"http://127.0.0.1", @"http://user@127.0.0.1:8123", @"http://127.0.0.1:0", @"http://127.0.0.1:08123",
            @"http://127.0.0.1:65536", @"http://127.0.0.1:8123@other.test", @"http://127.0.0.1:8123/.."]) {
        assert(!Launch([base stringByAppendingString:@"/v1/plugins/panes/valid/"], @""));
    }
    for (NSString *path in @[@"", @"/", @"../", @"./", @"x", @"a/b/", @"a%2fb/", @"a%2Eb/", @"a//",
            @"a/?token=extra", @"a/#", @"a/?theme=dark&theme=light", @"a/\n", @"a+/"]) {
        assert(!Launch([@"http://127.0.0.1:8123/v1/plugins/panes/" stringByAppendingString:path], @""));
    }
    uint8_t invalid[] = {0xff, 0xfe};
    assert(![[CodevisorPluginBridge alloc] initWithBytes:NULL length:1]);
    assert(![[CodevisorPluginBridge alloc] initWithBytes:invalid length:sizeof(invalid)]);
    assert(![[CodevisorPluginBridge alloc] initWithBytes:invalid length:UINT64_MAX]);
}

static void CheckOrdinary(void) {
    CodevisorPluginBridge *page = Launch(ordinary, @"");
    assert([page.url.absoluteString isEqual:ordinary]);
    assert([page.storeID.UUIDString isEqual:@"BA7816BF-8F01-CFEA-4141-40DE5DAE2223"]);
    assert([page.themeArguments[@"variables"][@"--codevisor-bg"] isEqual:@"#1e1e1e"]);
    [page updateTheme:NO];
    assert([page.theme isEqual:@"light"]);
    assert([page.themeArguments[@"variables"][@"--codevisor-bg"] isEqual:@"#ffffff"]);
    assert([page accepts:bridge from:page.url main:YES]);
    assert(![page accepts:bridge from:page.url main:NO]);
    NSURL *frame = [NSURL URLWithString:@"http://localhost:8123/v1/plugins/panes/Session.123/frame"];
    assert(![page accepts:bridge from:frame main:NO]);
    assert(![page bindFrame:frame declared:ordinary]);
    assert([page bindFrame:frame declared:frame.absoluteString]);
    assert([page accepts:bridge from:frame main:NO]);
    assert(![page accepts:bridge from:frame main:YES]);
    assert(![page accepts:shell from:frame main:NO]);
    assert(![page accepts:bridge from:[NSURL URLWithString:@"http://localhost:8123/v1/plugins/panes/other/frame"] main:NO]);
    [page receive:@{@"type": @"setTitle", @"value": @" \n "} handler:bridge activated:NO];
    [page receive:@{@"type": @"setTitle", @"value": @42} handler:bridge activated:NO];
    [page receive:@{@"type": @"setTitle", @"value": @"  🍎 Tools\n"} handler:bridge activated:NO];
    [page receive:@{@"type": @"openUrl", @"value": @"https://docs.example.test/"} handler:bridge activated:NO];
    uint8_t byte = 0;
    assert(![page read:&byte capacity:1] && byte == 0);
    assert(![page read:NULL capacity:16384]);
    NSDictionary *event = Read(page);
    assert([event[@"kind"] isEqual:@"title"] && [event[@"text"] isEqual:@"🍎 Tools"]);
    event = Read(page);
    assert([event[@"kind"] isEqual:@"link"] && [event[@"text"] isEqual:@"https://docs.example.test/"]);
    assert(!Read(page));
    [page link:@"https://other.test/?value=Session.123"];
    assert(!Read(page));
    [page prepare:YES];
    assert(![page accepts:bridge from:frame main:NO]);
}

static void CheckServerFrames(void) {
    NSString *display = @"theme=dark&platform=desktop&displayMode=fullscreen&modes=fullscreen";
    NSString *address = [ordinary stringByAppendingFormat:@"?%@", display];
    CodevisorPluginBridge *page = Launch(address, @"");
    assert([page.url.absoluteString isEqual:address]);
    NSString *source = [@"http://localhost:8123/v1/plugins/panes/Session.123/frame?" stringByAppendingString:display];
    NSURL *frame = [NSURL URLWithString:source];
    assert([page bindFrame:frame declared:source]);
    assert([page accepts:bridge from:frame main:NO]);
    assert(![page accepts:bridge from:[NSURL URLWithString:[source stringByAppendingString:@"&x=1"]] main:NO]);

    CodevisorPluginBridge *app = Launch([application stringByAppendingFormat:@"&%@", display], @"v-1");
    NSString *prefix = @"http://localhost:8123/v1/plugins/apps/v-1/frame?token=Session.123&";
    NSString *declared = [prefix stringByAppendingString:app.url.query];
    NSURL *child = [NSURL URLWithString:declared];
    assert([app bindFrame:child declared:declared]);
    NSURL *otherPage = [NSURL URLWithString:@"https://other.test/"];
    assert([app replacesFrame:child withURL:otherPage]);
    assert(![app replacesFrame:child withURL:child]);
    assert(![app replacesFrame:otherPage withURL:child]);
    assert(![app accepts:shell from:child main:NO]);
    assert(![app accepts:bridge from:child main:NO]);
    [app link:@"https://example.test/Session.123"];
    assert(!Read(app));
    for (NSString *other in @[@"http://localhost:8124/v1/plugins/apps/v-1/frame?token=a.b",
            @"http://localhost:8123/v1/plugins/apps/v-2/frame?token=a.b",
            @"http://localhost:8123/v1/plugins/apps/v-1/frame?token=a%2Fb",
            @"http://other.test:8123/v1/plugins/apps/v-1/frame?token=a.b"]) {
        assert(![app bindFrame:[NSURL URLWithString:other] declared:other]);
    }
}

static void CheckNavigation(void) {
    CodevisorPluginBridge *page = Launch(ordinary, @"");
    CodevisorPluginBridge *app = Launch(application, @"v-1");
    assert([page allows:page.url main:YES]);
    assert([app allows:app.url main:YES]);
    NSURL *blank = [NSURL URLWithString:@"about:blank"];
    assert([page allows:blank main:YES] && ![app allows:blank main:YES]);
    assert(![page accepts:bridge from:blank main:YES]);
    for (NSString *address in @[@"about:srcdoc", @"data:text/plain,a", @"blob:https://sub.test/id",
            @"https://sub.test/", @"http://sub.test/"]) {
        NSURL *url = [NSURL URLWithString:address];
        assert([page allows:url main:NO] && [app allows:url main:NO]);
        assert(![app allows:url main:YES]);
        assert(![page accepts:bridge from:url main:NO]);
    }
    for (NSString *address in @[@"file:///tmp/fake", @"javascript:void(0)", @"codevisor://settings", @"mailto:x@y.test"]) {
        NSURL *url = [NSURL URLWithString:address];
        assert(![app allows:url main:NO] && ![page allows:url main:NO]);
    }
    for (NSString *address in @[@"http://127.0.0.1:8124/v1/plugins/panes/Launch-_.42/",
            @"https://127.0.0.1:8123/v1/plugins/panes/Launch-_.42/",
            @"http://localhost:8123/v1/plugins/panes/Launch-_.42/", @"http://127.0.0.1:8123/admin"]) {
        NSURL *url = [NSURL URLWithString:address];
        assert(![page allows:url main:YES] && ![page accepts:bridge from:url main:YES]);
    }
    CodevisorPluginBridge *standard = Launch(@"http://127.0.0.1:80/v1/plugins/panes/test/", @"");
    assert([standard allows:[NSURL URLWithString:@"http://127.0.0.1/v1/plugins/panes/test/"] main:YES]);
}

static void CheckLinks(void) {
    CodevisorPluginBridge *page = Launch(application, @"v-1");
    for (NSString *address in @[ordinary, application, @"file:///tmp/example", @"javascript:alert(1)", @"https://",
            @"https://user:pw@example.test/", @"https://user@example.test/", @"mailto://user:pass@host.test",
            @"https://example.test/?access_token=secret", @"https://example.test/#token=secret",
            @"https://example.test/Launch-_.42", @"https://example.test/%254Caunch-_.42",
            @"https://example.test/?next=%2Fv1%2Fplugins%2Fpanes%2Fother%2F",
            @"mailto:someone@example.test?body=%0A", @"https://example.test/\\bad"]) {
        [page link:address];
        assert(!Read(page));
    }
    for (NSString *address in @[@"https://docs.example.test/#top", @"http://example.test:9000/path",
            @"mailto:dev@example.test?subject=Plugin%20tab"]) {
        [page receive:@{@"type": @"openLink", @"url": address} handler:shell activated:NO];
        NSDictionary *event = Read(page);
        assert([event[@"kind"] isEqual:@"link"] && [event[@"text"] isEqual:address]);
    }
}

static void CheckApp(void) {
    NSString *input = [application stringByAppendingString:@"&platform=mobile&theme=light&modes=inline%2Cpip"];
    CodevisorPluginBridge *app = Launch(input, @"v-1");
    assert(app.app && !app.storeID && !app.startScript);
    NSURLComponents *parts = [NSURLComponents componentsWithURL:app.url resolvingAgainstBaseURL:NO];
    NSMutableDictionary *query = [NSMutableDictionary dictionary];
    for (NSURLQueryItem *item in parts.queryItems) query[item.name] = item.value;
    assert(parts.queryItems.count == 7 && [query[@"token"] isEqual:@"Launch-_.42"]);
    assert([query[@"platform"] isEqual:@"desktop"] && [query[@"theme"] isEqual:@"dark"]);
    assert([query[@"displayMode"] isEqual:@"fullscreen"] && [query[@"modes"] isEqual:@"inline,fullscreen,pip"]);
    assert([query[@"locale"] length] && [query[@"maxHeight"] isEqual:@"720"]);
    assert([app accepts:shell from:app.url main:YES]);
    assert(![app accepts:shell from:app.url main:NO]);
    assert(![app accepts:shell from:[NSURL URLWithString:application] main:YES]);
    assert(![app accepts:bridge from:app.url main:YES]);
    NSDictionary *message = @{@"type": @"message", @"text": @"  Draft text \n", @"viewId": @"v-1"};
    [app receive:message handler:shell activated:NO];
    [app receive:message handler:bridge activated:YES];
    [app receive:@{@"type": @"message", @"text": @"different", @"viewId": @"v-2"} handler:shell activated:YES];
    [app receive:@{@"type": @"message", @"text": @"\n", @"viewId": @"v-1"} handler:shell activated:YES];
    assert(!Read(app));
    [app receive:message handler:shell activated:YES];
    NSDictionary *draft = Read(app);
    assert([draft[@"kind"] isEqual:@"message"] && [draft[@"text"] isEqual:@"Draft text"]);
    assert(!Read(app));
}

static CodevisorPluginAction Send(CodevisorPluginBridge *app, NSDictionary *message) {
    return [app receive:message handler:shell activated:NO];
}

static void CheckDisplay(void) {
    CodevisorPluginBridge *app = Launch(application, @"v-1");
    assert(Send(app, @{@"type": @"size", @"height": @312.2}) == PluginLayout && app.height == 313);
    Send(app, @{@"type": @"size", @"height": @3});
    assert(app.height == 80);
    Send(app, @{@"type": @"size", @"height": @900});
    assert(app.height == 720);
    for (id bad in @[@YES, @"100", @(INFINITY), NSNull.null]) {
        assert(Send(app, @{@"type": @"size", @"height": bad}) == PluginIgnore && app.height == 720);
    }
    assert(Send(app, @{@"type": @"prefersBorder", @"value": @1}) == PluginIgnore);
    assert(Send(app, @{@"type": @"prefersBorder", @"value": @YES}) == PluginLayout && app.border);
    assert(Send(app, @{@"type": @"displayMode", @"mode": @"pip"}) == PluginDisplay);
    assert([app.mode isEqual:@"pip"]);
    Send(app, @{@"type": @"appModes", @"modes": @[@"inline"]});
    Send(app, @{@"type": @"displayMode", @"mode": @"inline"});
    Send(app, @{@"type": @"displayMode", @"mode": @"pip"});
    assert([app.mode isEqual:@"inline"]);
    assert(Send(app, @{@"type": @"requestTeardown"}) == PluginClose);
    assert(Send(app, @{@"type": @"frameFailed"}) == PluginFailure);
}

static WKNavigation *LoadFixture(WKWebView *web, SEL command, NSURLRequest *request) {
    assert(command == @selector(loadRequest:));
    assert(web.configuration.websiteDataStore && !web.configuration.websiteDataStore.persistent);
    assert([request.URL.absoluteString hasPrefix:application]);
    return (id)[NSObject new];
}

static void CheckFirstDisplay(void) {
    [NSApplication sharedApplication];
    Class webClass = NSClassFromString(@"CodevisorPluginWebView");
    SEL load = @selector(loadRequest:);
    Method original = class_getInstanceMethod(webClass, load);
    assert(original && class_addMethod(webClass, load, (IMP)LoadFixture, method_getTypeEncoding(original)));
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,880,600) styleMask:NSWindowStyleMaskTitled
        backing:NSBackingStoreBuffered defer:YES];
    window.releasedWhenClosed = NO;
    NSDictionary *fields = @{@"plugin": @"abc", @"workspace": @"w1", @"cwd": @"/tmp/workspace",
        @"pane": @"p1", @"view": @"v-1", @"url": application};
    NSData *data = [NSJSONSerialization dataWithJSONObject:fields options:0 error:NULL];
    float geometry[] = {120, 40, 550, 420, 100, 0, 740, 580};
    assert(codevisor_plugin_place(4, 1, data.bytes, data.length, geometry, 8, 0) == 1);
    NSView *pane = window.contentView.subviews.lastObject;
    [pane layoutSubtreeIfNeeded];
    WKWebView *web = nil;
    NSBox *cover = nil;
    for (NSView *child in pane.subviews) {
        if ([child isKindOfClass:WKWebView.class]) web = (id)child;
        if ([child isKindOfClass:NSBox.class]) cover = (id)child;
    }
    assert(web && web.navigationDelegate && !web.hiddenOrHasHiddenAncestor);
    assert(cover && !cover.hidden && NSEqualRects(cover.frame, pane.bounds));
    assert([pane.subviews indexOfObject:cover] > [pane.subviews indexOfObject:web]);
    [web.navigationDelegate webView:web didFinishNavigation:nil];
    assert(codevisor_plugin_place(4, 1, NULL, 0, geometry, 8, 0) == 2);
    [pane layoutSubtreeIfNeeded];
    assert(cover.hidden && !web.hiddenOrHasHiddenAncestor && NSEqualRects(web.frame, pane.bounds));
    assert(NSWidth(web.bounds) == 550 && NSHeight(web.bounds) == 420);
    codevisor_plugin_park(4, 1);
    assert(web.hiddenOrHasHiddenAncestor);
    geometry[2] = 465;
    assert(codevisor_plugin_place(4, 1, NULL, 0, geometry, 8, 1) == 2);
    [pane layoutSubtreeIfNeeded];
    assert(!web.hiddenOrHasHiddenAncestor && NSWidth(web.bounds) == 465);
    codevisor_plugin_stop(4);
    assert(!web.window && !web.navigationDelegate);
    [window close];
    window = nil;
}

int main(void) {
    @autoreleasepool {
        CheckLaunch();
        CheckOrdinary();
        CheckServerFrames();
        CheckNavigation();
        CheckLinks();
        CheckApp();
        CheckDisplay();
        CheckFirstDisplay();
    }
    return 0;
}

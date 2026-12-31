#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <assert.h>

NSURL *CodevisorBrowserURL(NSString *address, BOOL home);
NSURL *CodevisorBrowserLink(NSString *origin, NSString *link);
uint64_t codevisor_browser_place(uint64_t host, uint64_t visit, const uint8_t *raw, uint64_t length,
    const float *geometry, uint64_t count, uint64_t mode);
uint64_t codevisor_browser_closed(uint64_t host);
void codevisor_browser_park(uint64_t host, uint64_t visit);
void codevisor_browser_drop(uint64_t host, uint64_t visit);
void codevisor_browser_stop(uint64_t host);

static NSWindow *first;
static NSWindow *second;
static const float rect[] = {0, 0, 600, 480, 0, 0, 600, 480};

void *blood_mac_nswindow(uint64_t host) {
    assert(host && NSThread.isMainThread);
    if (host == 6) return (__bridge void *)first;
    if (host == 7) return (__bridge void *)second;
    return NULL;
}

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b) {
    (void)host;
    (void)kind;
    (void)mods;
    (void)a;
    (void)b;
    abort();
}

static void CheckRoot(void) {
    for (NSString *origin in @[@"https://example.test", @"http://127.0.0.1:8888", @"https://[::1]:8080/"])
        assert([CodevisorBrowserURL(origin, YES).absoluteString isEqual:origin]);
    for (NSString *address in @[@"example.test", @"//example.test", @"https://example.test/path",
        @"https://example.test?query", @"http://example.test#fragment"])
        assert(!CodevisorBrowserURL(address, YES));
}

static void CheckLink(void) {
    NSString *origin = @"https://example.test";
    NSString *path = @"https://example.test/maps/a%20b?zone=3#ridge";
    assert([CodevisorBrowserLink(origin, path).absoluteString isEqual:path]);
    assert(!CodevisorBrowserURL(path, YES));
    assert(!CodevisorBrowserLink(path, [path stringByAppendingString:@"/x"]));
    assert(!CodevisorBrowserLink(@"file://example.test", @"file://example.test/doc"));
    assert(!CodevisorBrowserLink(@"http://user@example.test", @"http://user@example.test/x"));
    for (NSString *link in @[@"https://example.test.evil/path", @"https://example.test:9/path",
            @"https://example.test@elsewhere.test/", @"https://example.test/a\nb", @"https://example.test/path ",
            @"https://example.test/a\\b", @"http://example.test/x", @"example.test/x", @"/x"])
        assert(!CodevisorBrowserLink(origin, link));
}

static void CheckInput(void) {
    assert([CodevisorBrowserURL(@" example.test ", NO).absoluteString isEqual:@"https://example.test"]);
    assert([CodevisorBrowserURL(@"http://localhost:9100/doc?p=1#links", NO).fragment isEqual:@"links"]);
    for (NSString *address in @[@"", @" ", @"file:///tmp/sample", @"mailto:user@example.test",
        @"javascript:alert(1)", @"data:text/html,example", @"https://example.test\nother.test",
        @"custom://example.test", @"http://", @"http://name@example.test", @"https://name:pw@example.test",
        @"https://example.test\\another.test", [@"https://example.test/" stringByPaddingToLength:17000 withString:@"a" startingAtIndex:0]]) {
        assert(!CodevisorBrowserURL(address, YES));
        assert(!CodevisorBrowserURL(address, NO));
    }
}

@interface RecordingWebView : NSView
@property(nonatomic, weak) id navigationDelegate;
@property(nonatomic, weak) id UIDelegate;
@property(nonatomic) BOOL allowsLinkPreview;
@property(nonatomic) BOOL allowsBackForwardNavigationGestures;
@property(nonatomic, getter=isLoading) BOOL loading;
@property(nonatomic) BOOL canGoBack;
@property(nonatomic) BOOL canGoForward;
@property(nonatomic, strong) NSURL *URL;
@property(nonatomic) NSUInteger loads;
@property(nonatomic) NSUInteger stops;
@property(nonatomic) NSUInteger refreshes;
@end

@implementation RecordingWebView
+ (RecordingWebView *)recordingView { return [RecordingWebView new]; }
- (BOOL)acceptsFirstResponder { return YES; }
- (id)loadRequest:(NSURLRequest *)request {
    self.URL = request.URL;
    self.loads++;
    return nil;
}
- (void)stopLoading { self.stops++; }
- (id)reloadFromOrigin { self.refreshes++; return nil; }
@end

@interface BrowserTestWindow : NSWindow
@end
@implementation BrowserTestWindow
- (BOOL)isKeyWindow { return YES; }
@end

@protocol BrowserShortcuts
- (BOOL)shortcut:(NSEvent *)event;
@end

@interface BrowserTestEvent : NSObject
@property(nonatomic, copy) NSString *charactersIgnoringModifiers;
@property(nonatomic) NSEventModifierFlags additional;
@property(nonatomic) BOOL isARepeat;
@end
@implementation BrowserTestEvent
- (NSWindow *)window { return first; }
- (NSEventModifierFlags)modifierFlags { return NSEventModifierFlagCommand | self.additional; }
@end

static NSEvent *HistoryShortcut(NSString *key) {
    BrowserTestEvent *event = [BrowserTestEvent new];
    event.charactersIgnoringModifiers = key;
    return (id)event;
}

static NSWindow *HostWindow(void) {
    return [[BrowserTestWindow alloc] initWithContentRect:NSMakeRect(0, 0, 600, 480)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
}

static NSData *Launch(NSString *origin, NSString *link) {
    NSString *mark = @"M 4 4 L 20 20";
    NSArray *marks = @[mark, mark, mark, mark, mark, mark, mark];
    NSDictionary *launch = @{@"origin": origin, @"link": link, @"marks": marks};
    return [NSJSONSerialization dataWithJSONObject:launch options:0 error:NULL];
}

static uint64_t Place(uint64_t host, uint64_t visit, NSData *launch, uint64_t mode) {
    return codevisor_browser_place(host, visit, launch.bytes, launch.length, rect, 8, mode);
}

static RecordingWebView *Visible(NSWindow *window) {
    RecordingWebView *visible = nil;
    for (NSView *pane in window.contentView.subviews) {
        if (pane.hidden) continue;
        for (NSView *view in pane.subviews) {
            if (![view isKindOfClass:RecordingWebView.class]) continue;
            assert(!visible);
            visible = (RecordingWebView *)view;
        }
    }
    return visible;
}

static void Done(RecordingWebView *web) {
    for (NSView *bar in web.superview.subviews) {
        for (NSView *item in bar.subviews) {
            if (![item isKindOfClass:NSButton.class]) continue;
            NSButton *button = (NSButton *)item;
            if (![button.toolTip isEqual:@"Close private browser"]) continue;
            assert([button sendAction:button.action to:button.target]);
            return;
        }
    }
    abort();
}

static void CheckStopped(RecordingWebView *web) {
    assert(web.stops == 1 && !web.superview);
    assert(!web.navigationDelegate && !web.UIDelegate);
}

static void CheckRestore(void) {
    NSString *origin = @"https://example.test";
    NSData *home = Launch(origin, @"");
    NSData *link = Launch(origin, @"https://example.test/next?q=1#part");
    assert(!Place(6, 1, home, 0));
    assert(!Place(6, 1, nil, 1));
    assert(Place(6, 1, home, 1) == 1);
    RecordingWebView *one = Visible(first);
    assert(one.loads == 1 && [one.URL.absoluteString isEqual:origin]);
    assert(first.firstResponder == one);
    id<BrowserShortcuts> pane = (id)one.superview;
    for (NSString *key in @[@"[", @"]"]) {
        NSEvent *event = HistoryShortcut(key);
        assert([pane shortcut:event]);
        assert([first makeFirstResponder:nil]);
        assert(![pane shortcut:event]);
        assert([first makeFirstResponder:one]);
    }
    BrowserTestEvent *refresh = (id)HistoryShortcut(@"R");
    refresh.additional = NSEventModifierFlagShift;
    assert([pane shortcut:(id)refresh] && one.refreshes == 1 && !one.stops);
    refresh.isARepeat = YES;
    assert([pane shortcut:(id)refresh] && one.refreshes == 1);
    refresh.isARepeat = NO;
    refresh.additional |= NSEventModifierFlagOption;
    assert(![pane shortcut:(id)refresh] && one.refreshes == 1);
    refresh.additional = NSEventModifierFlagShift;
    one.URL = [NSURL URLWithString:@"about:blank"];
    assert([pane shortcut:(id)refresh] && one.refreshes == 1);
    one.URL = [NSURL URLWithString:@"https://example.test/reading"];
    assert(Place(6, UINT64_MAX, link, 1) == 1);
    RecordingWebView *two = Visible(first);
    assert(two != one && two.loads == 1 && [two.URL.fragment isEqual:@"part"]);
    assert(one.superview.hidden && !one.stops);
    assert(![pane shortcut:(id)refresh] && one.refreshes == 1);
    codevisor_browser_park(6, 1);
    assert(first.firstResponder == two && Visible(first) == two);
    assert(Place(6, 1, home, 1) == 1);
    assert(Visible(first) == one && one.loads == 1 && [one.URL.path isEqual:@"/reading"]);
    assert(first.firstResponder != two && two.superview.hidden);
    assert(Place(6, 1, link, 0) == 1);
    assert(!Visible(first) && one.loads == 1);
    assert(Place(6, 1, link, 1) == 1);
    assert(Visible(first) == one && one.loads == 2 && [one.URL.query isEqual:@"q=1"]);
    assert(first.firstResponder == one);
    codevisor_browser_park(6, 1);
    assert(!Visible(first) && first.firstResponder != one && !one.stops);
    assert(Place(6, UINT64_MAX, nil, 1) == 1 && Visible(first) == two);
    assert(two.loads == 1 && !two.stops);
    codevisor_browser_drop(6, 1);
    CheckStopped(one);
    assert(!Place(6, 1, nil, 1) && Visible(first) == two);
    assert(!codevisor_browser_closed(6));
    Done(two);
    CheckStopped(two);
    assert(codevisor_browser_closed(6) == UINT64_MAX);
    assert(!codevisor_browser_closed(7));
    assert(!Visible(first) && first.firstResponder != two);
    assert(Place(6, UINT64_MAX, nil, 0) == 2);
    assert(Place(6, UINT64_MAX, home, 1) == 2);
    codevisor_browser_drop(6, UINT64_MAX);
    assert(!codevisor_browser_closed(6));
    assert(!Place(6, UINT64_MAX, nil, 1));
    codevisor_browser_stop(6);
}

static void CheckClipping(void) {
    NSData *home = Launch(@"https://example.test", @"");
    assert(Place(6, 1, home, 1) == 1);
    RecordingWebView *web = Visible(first);
    const float outside[] = {0, 0, 600, 480, 700, 10, 100, 100};
    assert(codevisor_browser_place(6, 1, NULL, 0, outside, 8, 1) == 1);
    assert(!Visible(first) && first.firstResponder != web);
    const float clipped[] = {0, 0, 600, 480, 10, 10, 300, 200};
    assert(codevisor_browser_place(6, 1, NULL, 0, clipped, 8, 1) == 1);
    assert(Visible(first) == web && web.loads == 1);
    assert(NSEqualSizes(web.superview.frame.size, NSMakeSize(300, 200)));
    assert([first makeFirstResponder:web]);
    codevisor_browser_drop(6, 1);
    assert(first.firstResponder != web && !Visible(first));
    CheckStopped(web);
    codevisor_browser_stop(6);
}

static void CheckRejectedLinks(void) {
    NSString *origin = @"https://example.test";
    NSString *other = @"https://elsewhere.test";
    NSData *foreign = Launch(origin, @"https://elsewhere.test/path");
    assert(!Place(6, 1, foreign, 1));
    assert(Place(6, 1, Launch(origin, @""), 1) == 1);
    RecordingWebView *one = Visible(first);
    assert(Place(6, 2, Launch(other, @""), 1) == 1);
    RecordingWebView *two = Visible(first);
    assert(!Place(6, 1, foreign, 1));
    assert(!Place(6, 1, Launch(other, @"https://elsewhere.test/path"), 1));
    assert(!Place(6, 1, [@"{" dataUsingEncoding:NSUTF8StringEncoding], 1));
    assert(Visible(first) == two && one.loads == 1 && two.loads == 1);
    codevisor_browser_stop(6);
    CheckStopped(one);
    CheckStopped(two);
}

static void CheckCapacity(void) {
    NSData *home = Launch(@"https://example.test", @"");
    NSMutableArray<RecordingWebView *> *views = [NSMutableArray array];
    for (uint64_t visit = 1; visit <= 16; visit++) {
        assert(Place(6, visit, home, 1) == 1);
        [views addObject:Visible(first)];
    }
    assert(!Place(6, 17, home, 1) && Visible(first) == views.lastObject);
    assert(Place(7, 1, home, 1) == 1);
    RecordingWebView *independent = Visible(second);
    assert(independent && ![views containsObject:independent]);
    for (NSUInteger i = 0; i < views.count; i++) {
        assert(Place(6, i+1, nil, 1) == 1 && Visible(first) == views[i]);
        assert(!views[i].stops && views[i].loads == 1);
    }
    codevisor_browser_drop(6, 1);
    CheckStopped(views.firstObject);
    assert(Place(6, 18, home, 1) == 1);
    RecordingWebView *replacement = Visible(first);
    Done(replacement);
    CheckStopped(replacement);
    assert(Place(6, 19, home, 1) == 1);
    [views addObject:Visible(first)];
    codevisor_browser_stop(6);
    codevisor_browser_stop(6);
    for (RecordingWebView *web in views) CheckStopped(web);
    assert(!Place(6, 18, nil, 1) && !Place(6, 19, nil, 1));
    assert(Visible(second) == independent && !independent.stops);
    codevisor_browser_stop(7);
    CheckStopped(independent);
}

static void CheckSplit(void) {
    NSData *home = Launch(@"https://example.test", @"");
    assert(!Place(6, 10, nil, 2));
    assert(!Place(6, 10, home, 2));
    assert(Place(6, 10, home, 1) == 1);
    RecordingWebView *one = Visible(first);
    assert(Place(6, 10, nil, 2) == 1);
    assert(first.firstResponder != one && !one.superview.hidden);
    assert(![one.superview hitTest:NSMakePoint(90, 90)]);
    assert(Place(6, 11, home, 1) == 1);
    RecordingWebView *two = (id)first.firstResponder;
    assert([two isKindOfClass:RecordingWebView.class] && one != two);
    const float side[] = {300, 0, 300, 480, 0, 0, 600, 480};
    assert(codevisor_browser_place(6, 10, NULL, 0, side, 8, 2) == 1);
    assert(NSMinX(one.superview.frame) == 300 && NSWidth(one.superview.frame) == 300);
    assert(!two.superview.hidden && !one.superview.hidden && first.firstResponder == two);
    assert(!Place(6, 10, home, 2));
    assert(one.loads == 1 && !one.stops);
    BrowserTestEvent *refresh = (id)HistoryShortcut(@"R");
    refresh.additional = NSEventModifierFlagShift;
    assert(![(id<BrowserShortcuts>)one.superview shortcut:(id)refresh]);
    assert([(id<BrowserShortcuts>)two.superview shortcut:(id)refresh]);
    assert(!one.refreshes && two.refreshes == 1);
    assert(Place(6, 11, nil, 2) == 1);
    assert(Place(6, 10, nil, 1) == 1);
    assert([(id<BrowserShortcuts>)one.superview shortcut:(id)refresh]);
    assert(![(id<BrowserShortcuts>)two.superview shortcut:(id)refresh]);
    assert(one.loads == 1 && two.loads == 1 && !two.superview.hidden);
    codevisor_browser_park(6, 11);
    assert(two.superview.hidden && !one.superview.hidden);
    codevisor_browser_stop(6);
    CheckStopped(one);
    CheckStopped(two);
}

static void CheckRegistry(void) {
    [NSApplication sharedApplication];
    first = HostWindow();
    second = HostWindow();
    Class pane = NSClassFromString(@"CodevisorBrowserPane");
    Method factory = class_getClassMethod(pane, NSSelectorFromString(@"privateWebView"));
    Method recording = class_getClassMethod(RecordingWebView.class, @selector(recordingView));
    assert(factory && recording);
    method_exchangeImplementations(factory, recording);
    CheckSplit();
    CheckRestore();
    CheckClipping();
    CheckRejectedLinks();
    CheckCapacity();
    method_exchangeImplementations(factory, recording);
    first = nil;
    second = nil;
}

int main(void) {
    @autoreleasepool {
        CheckRoot();
        CheckLink();
        CheckInput();
        assert(!codevisor_browser_place(0, 1, NULL, 0, rect, 8, 1));
        assert(!codevisor_browser_place(6, 1, NULL, 0, rect, 8, 1));
        assert(!codevisor_browser_place(6, 1, NULL, 0, NULL, 8, 1));
        assert(!codevisor_browser_place(6, 1, NULL, 0, rect, 4, 1));
        codevisor_browser_stop(0);
        codevisor_browser_stop(6);
        CheckRegistry();
    }
    return 0;
}

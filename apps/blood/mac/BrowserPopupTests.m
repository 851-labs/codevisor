#import <AppKit/AppKit.h>
#import "../browser_session.h"
#include <assert.h>

@interface PopupHost : NSObject
@property(nonatomic) BOOL isKeyWindow;
@property(nonatomic) BOOL isVisible;
@property(nonatomic) BOOL isMiniaturized;
@property(nonatomic, strong) NSWindow *attachedSheet;
@end

@implementation PopupHost
@end

@interface PopupStore : NSObject
@property(nonatomic) BOOL isPersistent;
@end

@implementation PopupStore
@end

@interface PopupPreferences : NSObject
@property(nonatomic) BOOL javaScriptCanOpenWindowsAutomatically;
@end

@implementation PopupPreferences
@end

@interface PopupConfig : NSObject
@property(nonatomic, strong) PopupStore *websiteDataStore;
@property(nonatomic, strong) PopupPreferences *preferences;
@end

@implementation PopupConfig
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _websiteDataStore = [PopupStore new];
    _preferences = [PopupPreferences new];
    return self;
}
@end

@interface PopupPage : NSObject
@property(nonatomic, strong) PopupHost *window;
@property(nonatomic, strong) PopupConfig *configuration;
@property(nonatomic, copy) NSURL *URL;
@property(nonatomic) BOOL isHiddenOrHasHiddenAncestor;
@property(nonatomic) NSRect visibleRect;
@end

@implementation PopupPage
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _window = [PopupHost new];
    _window.isKeyWindow = YES;
    _window.isVisible = YES;
    _configuration = [PopupConfig new];
    _URL = [NSURL URLWithString:@"https://site.test/login"];
    _visibleRect = NSMakeRect(0, 0, 800, 600);
    return self;
}
@end

@interface PopupFrame : NSObject
@property(nonatomic, weak) WKWebView *webView;
@end

@implementation PopupFrame
@end

@interface PopupAction : NSObject
@property(nonatomic, strong) PopupFrame *sourceFrame;
@property(nonatomic, strong) WKFrameInfo *targetFrame;
@property(nonatomic, copy) NSURLRequest *request;
@property(nonatomic) BOOL shouldPerformDownload;
@property(nonatomic) WKNavigationType navigationType;
@end

@implementation PopupAction
@end

@interface Fixture : NSObject
@property(nonatomic, readonly) PopupPage *page;
@property(nonatomic, readonly) CodevisorBrowserSession *session;
@property(nonatomic, readonly) PopupAction *action;
@end

@implementation Fixture
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _page = [PopupPage new];
    _session = [[CodevisorBrowserSession alloc] initWithWebView:(id)_page];
    _action = [PopupAction new];
    _action.sourceFrame = [PopupFrame new];
    _action.sourceFrame.webView = (id)_page;
    _action.navigationType = WKNavigationTypeLinkActivated;
    _action.request = [NSURLRequest requestWithURL:[NSURL URLWithString:@"https://second.test/continue"]];
    return self;
}

- (void)check:(BOOL)allowed {
    __block NSUInteger calls = 0;
    [_session webView:(id)_page decidePolicyForNavigationAction:(id)_action
        decisionHandler:^(WKNavigationActionPolicy policy) {
            assert(policy == (allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel));
            calls++;
        }];
    assert(calls == 1);
    if (!allowed) [self reject:_page.configuration];
}

- (void)reject:(PopupConfig *)config {
    WKWebView *child = [_session webView:(id)_page createWebViewWithConfiguration:(id)config
        forNavigationAction:(id)_action windowFeatures:(id)[NSObject new]];
    assert(!child);
}
@end

static void CheckNavigation(void) {
    Fixture *f = [Fixture new];
    for (NSNumber *type in @[@(WKNavigationTypeLinkActivated), @(WKNavigationTypeOther), @(WKNavigationTypeFormSubmitted)]) {
        f.action.navigationType = type.integerValue;
        for (NSString *url in @[@"http://localhost:3100/", @"https://example.test/confirm"]) {
            f.action.request = [NSURLRequest requestWithURL:[NSURL URLWithString:url]];
            [f check:YES];
        }
        for (NSString *value in @[@"about:blank", @""]) {
            NSURL *address = [NSURL URLWithString:value];
            assert(address);
            f.action.request = [NSURLRequest requestWithURL:address];
            [f check:type.integerValue == WKNavigationTypeOther];
            NSMutableURLRequest *post = [NSMutableURLRequest requestWithURL:address];
            post.HTTPMethod = @"POST";
            f.action.request = post;
            [f check:NO];
        }
        f.action.request = nil;
        [f check:NO];
        for (NSString *url in @[@"about:blank?text", @"file:///document", @"example://path", @"data:text/plain,hello",
                @"https://u@some.test/docs", @"javascript:void(0)"]) {
            f.action.request = [NSURLRequest requestWithURL:[NSURL URLWithString:url]];
            [f check:NO];
        }
    }
    [f.session stop];
}

static void CheckOwnership(void) {
    Fixture *f = [Fixture new];
    [f check:YES];
    [f reject:[PopupConfig new]];
    f.page.configuration.preferences.javaScriptCanOpenWindowsAutomatically = YES;
    [f check:NO];
    f.page.configuration.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    f.page.configuration.websiteDataStore.isPersistent = YES;
    [f check:NO];
    f.page.configuration.websiteDataStore.isPersistent = NO;
    PopupPage *other = [PopupPage new];
    f.action.sourceFrame.webView = (id)other;
    [f check:NO];
    f.action.sourceFrame.webView = (id)f.page;
    f.action.shouldPerformDownload = YES;
    [f check:NO];
    f.action.shouldPerformDownload = NO;
    f.action.navigationType = WKNavigationTypeReload;
    [f check:NO];
    f.action.navigationType = WKNavigationTypeOther;
    f.page.URL = [NSURL URLWithString:@"about:blank"];
    [f check:NO];
    f.page.URL = [NSURL URLWithString:@"https://example.test/"];
    [f.session webViewDidClose:(id)f.page];
    [f check:YES];
    [f.session stop];
    [f check:NO];
    [f.session stop];
}

static void CheckVisible(void) {
    Fixture *f = [Fixture new];
    f.page.window.isKeyWindow = NO;
    [f check:NO];
    f.page.window.isKeyWindow = YES;
    f.page.window.isVisible = NO;
    [f check:NO];
    f.page.window.isVisible = YES;
    f.page.window.isMiniaturized = YES;
    [f check:NO];
    f.page.window.isMiniaturized = NO;
    f.page.window.attachedSheet = (id)[NSObject new];
    [f check:NO];
    f.page.window.attachedSheet = nil;
    f.page.isHiddenOrHasHiddenAncestor = YES;
    [f check:NO];
    f.page.isHiddenOrHasHiddenAncestor = NO;
    [f check:YES];
    f.page.visibleRect = NSZeroRect;
    [f check:NO];
    [f.session stop];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        CheckNavigation();
        CheckOwnership();
        CheckVisible();
    }
    return 0;
}

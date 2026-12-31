#import <AppKit/AppKit.h>
#import "../browser_session.h"
#include <assert.h>

static NSString *const pageAddress = @"https://page.test/report";
static NSString *const blockedAction = @"This browser opens HTTP and HTTPS pages in the current tab.";
static NSString *const blockedResponse = @"This file can’t be displayed here.";
static NSString *const loadFailure = @"Couldn’t load this page. Check the address and try again.";

@interface SessionWindow : NSObject
@property(nonatomic) BOOL isVisible;
@property(nonatomic) BOOL isMiniaturized;
@property(nonatomic) BOOL isKeyWindow;
@property(nonatomic, strong) NSWindow *attachedSheet;
@property(nonatomic, copy) void (^respond)(NSModalResponse);
@end

@implementation SessionWindow
- (NSResponder *)firstResponder { return nil; }
- (NSAppearance *)effectiveAppearance { return [NSAppearance appearanceNamed:NSAppearanceNameAqua]; }
- (NSArray<NSWindow *> *)sheets {
    if (!self.attachedSheet) return @[];
    return @[self.attachedSheet];
}
- (void)endSheet:(NSWindow *)sheet returnCode:(NSModalResponse)code {
    assert(sheet == self.attachedSheet && code == NSModalResponseCancel);
    self.attachedSheet = nil;
    self.respond(code);
}
@end

@interface SessionPage : NSObject
@property(nonatomic, strong) SessionWindow *window;
@property(nonatomic) BOOL isHiddenOrHasHiddenAncestor;
@property(nonatomic) NSRect visibleRect;
@property(nonatomic, copy) NSURL *URL;
@end

@implementation SessionPage
@end

@interface SessionOrigin : NSObject
@end

@implementation SessionOrigin
- (NSString *)protocol { return @"https"; }
- (NSString *)host { return @"page.test"; }
- (NSInteger)port { return 443; }
@end

@interface SessionFrame : NSObject
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic) BOOL isMainFrame;
@property(nonatomic, strong) WKSecurityOrigin *securityOrigin;
@end

@implementation SessionFrame
@end

@interface SessionAction : NSObject
@property(nonatomic, strong) SessionFrame *targetFrame;
@property(nonatomic, copy) NSURLRequest *request;
@property(nonatomic) BOOL shouldPerformDownload;
@end

@implementation SessionAction
@end

@interface SessionResponse : NSObject
@property(nonatomic, strong) NSURLResponse *response;
@property(nonatomic) BOOL canShowMIMEType;
@property(nonatomic) BOOL isForMainFrame;
@end

@implementation SessionResponse
@end

@interface SessionDownload : NSObject
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, copy) NSURLRequest *originalRequest;
@property(nonatomic, weak) id<WKDownloadDelegate> delegate;
@property(nonatomic) NSUInteger cancellations;
@end

@implementation SessionDownload
- (void)cancel:(void (^)(NSData *))completion {
    assert(!self.delegate);
    self.cancellations++;
    if (completion) completion(nil);
}
@end

@interface SessionChallenge : NSObject
@property(nonatomic, strong) NSURLProtectionSpace *protectionSpace;
@end

@implementation SessionChallenge
@end

@interface RecordingSession : CodevisorBrowserSession
@end

@implementation RecordingSession
- (void)beginSheet:(NSAlert *)alert window:(NSWindow *)window completion:(void (^)(NSModalResponse))completion {
    SessionWindow *host = (id)window;
    assert(!host.attachedSheet);
    host.attachedSheet = alert.window;
    host.respond = completion;
}
@end

@interface Fixture : NSObject <CodevisorBrowserLocation>
@property(nonatomic, strong) SessionPage *page;
@property(nonatomic, readonly) WKWebView *web;
@property(nonatomic, strong) SessionFrame *frame;
@property(nonatomic, strong) SessionAction *action;
@property(nonatomic, strong) SessionResponse *response;
@property(nonatomic, strong) CodevisorBrowserSession *session;
@property(nonatomic, strong) NSMutableArray<NSString *> *updates;
@end

static NSHTTPURLResponse *Response(NSString *address, NSString *disposition) {
    NSDictionary *headers = disposition ? @{@"Content-Disposition": disposition} : @{};
    return [[NSHTTPURLResponse alloc] initWithURL:[NSURL URLWithString:address] statusCode:200
        HTTPVersion:@"HTTP/1.1" headerFields:headers];
}

@implementation Fixture
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _page = [SessionPage new];
    _page.window = [SessionWindow new];
    _page.window.isVisible = YES;
    _page.visibleRect = NSMakeRect(0, 0, 640, 480);
    _page.URL = [NSURL URLWithString:pageAddress];
    _frame = [SessionFrame new];
    _frame.webView = self.web;
    _frame.isMainFrame = YES;
    _frame.securityOrigin = (id)[SessionOrigin new];
    _action = [SessionAction new];
    _action.targetFrame = _frame;
    _action.request = [NSURLRequest requestWithURL:_page.URL];
    _response = [SessionResponse new];
    _response.isForMainFrame = YES;
    _response.canShowMIMEType = YES;
    _response.response = Response(pageAddress, nil);
    _updates = [NSMutableArray array];
    _session = [[RecordingSession alloc] initWithWebView:self.web];
    _session.location = self;
    return self;
}

- (WKWebView *)web { return (id)self.page; }

- (void)updateLocation:(NSString *)status {
    [self.updates addObject:status];
}

- (void)expectStatus:(NSString *)status {
    if (status) assert([self.updates isEqualToArray:@[status]]);
    else assert(!self.updates.count);
    [self.updates removeAllObjects];
}

- (void)checkAction:(WKWebView *)web policy:(WKNavigationActionPolicy)expected status:(NSString *)status {
    __block NSUInteger replies = 0;
    [self.session webView:web decidePolicyForNavigationAction:(id)self.action
        decisionHandler:^(WKNavigationActionPolicy policy) {
            assert(policy == expected);
            replies++;
        }];
    assert(replies == 1);
    [self expectStatus:status];
}

- (void)checkResponse:(WKWebView *)web policy:(WKNavigationResponsePolicy)expected status:(NSString *)status {
    __block NSUInteger replies = 0;
    [self.session webView:web decidePolicyForNavigationResponse:(id)self.response
        decisionHandler:^(WKNavigationResponsePolicy policy) {
            assert(policy == expected);
            replies++;
        }];
    assert(replies == 1);
    [self expectStatus:status];
}

- (SessionDownload *)download {
    SessionDownload *download = [SessionDownload new];
    download.webView = self.web;
    download.originalRequest = self.action.request;
    return download;
}
@end

static void CheckNavigation(void) {
    Fixture *f = [Fixture new];
    for (NSString *address in @[pageAddress, @"http://page.test/"]) {
        f.action.request = [NSURLRequest requestWithURL:[NSURL URLWithString:address]];
        f.response.response = Response(address, @"inline; filename=report.pdf");
        [f checkAction:f.web policy:WKNavigationActionPolicyAllow status:nil];
        [f checkResponse:f.web policy:WKNavigationResponsePolicyAllow status:nil];
        f.frame.isMainFrame = NO;
        f.response.isForMainFrame = NO;
        [f checkAction:f.web policy:WKNavigationActionPolicyAllow status:nil];
        [f checkResponse:f.web policy:WKNavigationResponsePolicyAllow status:nil];
        f.frame.isMainFrame = YES;
        f.response.isForMainFrame = YES;
    }
    f.action.targetFrame = nil;
    [f checkAction:f.web policy:WKNavigationActionPolicyCancel status:blockedAction];
}

static void CheckInvalidAddresses(void) {
    for (NSString *address in @[@"file:///report", @"https://user@page.test/"]) {
        Fixture *f = [Fixture new];
        f.action.request = [NSURLRequest requestWithURL:[NSURL URLWithString:address]];
        f.response.response = [[NSURLResponse alloc] initWithURL:f.action.request.URL MIMEType:@"text/html"
            expectedContentLength:0 textEncodingName:nil];
        [f checkAction:f.web policy:WKNavigationActionPolicyCancel status:blockedAction];
        [f checkResponse:f.web policy:WKNavigationResponsePolicyCancel status:blockedResponse];

        f.action.shouldPerformDownload = YES;
        f.response.canShowMIMEType = NO;
        [f checkAction:f.web policy:WKNavigationActionPolicyCancel status:blockedAction];
        [f checkResponse:f.web policy:WKNavigationResponsePolicyCancel status:blockedResponse];

        f.frame.isMainFrame = NO;
        f.response.isForMainFrame = NO;
        [f checkAction:f.web policy:WKNavigationActionPolicyCancel status:nil];
        [f checkResponse:f.web policy:WKNavigationResponsePolicyCancel status:nil];
    }
}

static void CheckBlockedDownloads(Fixture *f) {
    [f checkAction:f.web policy:WKNavigationActionPolicyCancel status:nil];
    [f checkResponse:f.web policy:WKNavigationResponsePolicyCancel status:blockedResponse];
}

static void CheckDownloadPolicies(void) {
    Fixture *f = [Fixture new];
    f.action.shouldPerformDownload = YES;
    f.response.canShowMIMEType = NO;
    [f checkAction:f.web policy:WKNavigationActionPolicyDownload status:nil];
    [f checkResponse:f.web policy:WKNavigationResponsePolicyDownload status:nil];
    f.response.canShowMIMEType = YES;
    f.response.response = Response(pageAddress, @"Attachment; filename=report.pdf");
    [f checkResponse:f.web policy:WKNavigationResponsePolicyDownload status:nil];

    f.frame.isMainFrame = NO;
    f.response.isForMainFrame = NO;
    [f checkAction:f.web policy:WKNavigationActionPolicyCancel status:nil];
    [f checkResponse:f.web policy:WKNavigationResponsePolicyCancel status:nil];
    f.frame.isMainFrame = YES;
    f.response.isForMainFrame = YES;

    SessionWindow *window = f.page.window;
    window.isMiniaturized = YES;
    CheckBlockedDownloads(f);
    window.isMiniaturized = NO;
    window.isVisible = NO;
    CheckBlockedDownloads(f);
    window.isVisible = YES;
    window.attachedSheet = (id)[NSObject new];
    CheckBlockedDownloads(f);
    window.attachedSheet = nil;
    f.page.isHiddenOrHasHiddenAncestor = YES;
    CheckBlockedDownloads(f);
    f.page.isHiddenOrHasHiddenAncestor = NO;
    f.page.visibleRect = NSZeroRect;
    CheckBlockedDownloads(f);

    f.action.shouldPerformDownload = NO;
    f.response.response = Response(pageAddress, nil);
    [f checkAction:f.web policy:WKNavigationActionPolicyAllow status:nil];
    [f checkResponse:f.web policy:WKNavigationResponsePolicyAllow status:nil];
}

static void CheckAuthentication(NSString *method, NSURLSessionAuthChallengeDisposition expected) {
    Fixture *f = [Fixture new];
    SessionChallenge *challenge = [SessionChallenge new];
    challenge.protectionSpace = [[NSURLProtectionSpace alloc] initWithHost:@"page.test" port:443
        protocol:@"https" realm:nil authenticationMethod:method];
    __block NSUInteger replies = 0;
    [f.session webView:f.web didReceiveAuthenticationChallenge:(id)challenge
        completionHandler:^(NSURLSessionAuthChallengeDisposition disposition, NSURLCredential *credential) {
            assert(disposition == expected && !credential);
            replies++;
        }];
    assert(replies == 1);
}

static void CheckPermissions(void) {
    Fixture *f = [Fixture new];
    WKSecurityOrigin *origin = f.frame.securityOrigin;
    WKMediaCaptureType types[] = {WKMediaCaptureTypeCamera, WKMediaCaptureTypeMicrophone,
        WKMediaCaptureTypeCameraAndMicrophone};
    for (NSUInteger i = 0; i < sizeof(types) / sizeof(types[0]); i++) {
        __block NSUInteger replies = 0;
        [f.session webView:f.web requestMediaCapturePermissionForOrigin:origin
            initiatedByFrame:(id)f.frame type:types[i] decisionHandler:^(WKPermissionDecision decision) {
                assert(decision == WKPermissionDecisionDeny);
                replies++;
            }];
        assert(replies == 1);
    }
    if (@available(macOS 27.0, *)) {
        __block NSUInteger replies = 0;
        [f.session webView:f.web requestGeolocationPermissionForOrigin:origin
            initiatedByFrame:(id)f.frame decisionHandler:^(WKPermissionDecision decision) {
                assert(decision == WKPermissionDecisionDeny);
                replies++;
            }];
        assert(replies == 1);
    }
}

static void CheckFailures(void) {
    Fixture *f = [Fixture new];
    NSError *failure = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorTimedOut userInfo:nil];
    NSError *cancelled = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil];
    [f.session webView:f.web didFailProvisionalNavigation:nil withError:failure];
    [f expectStatus:loadFailure];
    [f.session webView:f.web didFailProvisionalNavigation:nil withError:cancelled];
    [f.session webView:f.web didFailNavigation:nil withError:cancelled];
    NSError *policy = [NSError errorWithDomain:@"WebKitErrorDomain" code:102 userInfo:nil];
    [f.session webView:f.web didFailProvisionalNavigation:nil withError:policy];
    [f.session webView:f.web didFailNavigation:nil withError:policy];
    [f expectStatus:nil];
    [f.session webView:f.web didCommitNavigation:nil];
    [f expectStatus:@""];
    [f.session webView:f.web didFailNavigation:nil withError:failure];
    [f expectStatus:loadFailure];
}

static void CheckCancellation(void (^trigger)(Fixture *), NSString *status) {
    Fixture *f = [Fixture new];
    __block NSUInteger replies = 0;
    [f.session webView:f.web runJavaScriptConfirmPanelWithMessage:@"Continue?"
        initiatedByFrame:(id)f.frame completionHandler:^(BOOL approved) {
            assert(!approved);
            replies++;
        }];
    SessionWindow *window = f.page.window;
    assert(window.attachedSheet && window.respond && !replies);
    Fixture *other = [Fixture new];
    [f.session webView:other.web didStartProvisionalNavigation:nil];
    [f.session webView:other.web didCommitNavigation:nil];
    [f.session webViewWebContentProcessDidTerminate:other.web];
    assert(window.attachedSheet && !replies);
    [f expectStatus:nil];

    trigger(f);
    assert(!window.attachedSheet && replies == 1);
    [f expectStatus:status];
    window.respond(NSAlertFirstButtonReturn);
    [f.session cancel];
    assert(replies == 1);
}

static void CheckLifecycle(void) {
    CheckCancellation(^(Fixture *f) { [f.session cancel]; }, nil);
    CheckCancellation(^(Fixture *f) { [f.session webView:f.web didStartProvisionalNavigation:nil]; }, nil);
    CheckCancellation(^(Fixture *f) { [f.session webView:f.web didCommitNavigation:nil]; }, @"");
    CheckCancellation(^(Fixture *f) {
        [f.session webViewWebContentProcessDidTerminate:f.web];
    }, @"The page stopped responding. Reload to try again.");
    CheckCancellation(^(Fixture *f) { [f.session stop]; }, nil);
}

static void CheckTransfer(BOOL fromAction) {
    Fixture *f = [Fixture new];
    SessionDownload *download = [f download];
    if (fromAction) {
        f.action.shouldPerformDownload = YES;
        [f checkAction:f.web policy:WKNavigationActionPolicyDownload status:nil];
        [f.session webView:f.web navigationAction:(id)f.action didBecomeDownload:(id)download];
    } else {
        f.response.canShowMIMEType = NO;
        [f checkResponse:f.web policy:WKNavigationResponsePolicyDownload status:nil];
        [f.session webView:f.web navigationResponse:(id)f.response didBecomeDownload:(id)download];
    }
    assert(download.delegate && (id)download.delegate == f.session.transfer);
    assert(!download.cancellations);

    SessionDownload *second = [f download];
    f.action.shouldPerformDownload = YES;
    [f.session webView:f.web navigationAction:(id)f.action didBecomeDownload:(id)second];
    assert(!second.delegate && second.cancellations == 1);
    [f.session cancel];
    [f.session webView:f.web didStartProvisionalNavigation:nil];
    [f.session webView:f.web didCommitNavigation:nil];
    assert((id)download.delegate == f.session.transfer && !download.cancellations);

    [f.session stop];
    [f.session stop];
    assert(!f.session.location && !download.delegate && download.cancellations == 1);
    assert(f.session.transfer.hidden);
    [f expectStatus:@""];
}

static void CheckRejectedTransfers(Fixture *f, WKWebView *web) {
    SessionDownload *action = [f download];
    SessionDownload *response = [f download];
    [f.session webView:web navigationAction:(id)f.action didBecomeDownload:(id)action];
    [f.session webView:web navigationResponse:(id)f.response didBecomeDownload:(id)response];
    assert(!action.delegate && action.cancellations == 1);
    assert(!response.delegate && response.cancellations == 1);
}

static void CheckHiddenBeforeTransfer(void) {
    Fixture *f = [Fixture new];
    f.action.shouldPerformDownload = YES;
    f.response.canShowMIMEType = NO;
    [f checkAction:f.web policy:WKNavigationActionPolicyDownload status:nil];
    [f checkResponse:f.web policy:WKNavigationResponsePolicyDownload status:nil];

    f.page.isHiddenOrHasHiddenAncestor = YES;
    CheckRejectedTransfers(f, f.web);
}

static void CheckIgnoredCallbacks(Fixture *f, WKWebView *web) {
    [f checkAction:web policy:WKNavigationActionPolicyCancel status:nil];
    [f checkResponse:web policy:WKNavigationResponsePolicyCancel status:nil];
    f.action.shouldPerformDownload = YES;
    f.response.canShowMIMEType = NO;
    [f checkAction:web policy:WKNavigationActionPolicyCancel status:nil];
    [f checkResponse:web policy:WKNavigationResponsePolicyCancel status:nil];

    CheckRejectedTransfers(f, web);

    NSError *failure = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorTimedOut userInfo:nil];
    [f.session webView:web didStartProvisionalNavigation:nil];
    [f.session webView:web didCommitNavigation:nil];
    [f.session webView:web didFailProvisionalNavigation:nil withError:failure];
    [f.session webView:web didFailNavigation:nil withError:failure];
    [f.session webViewWebContentProcessDidTerminate:web];
    [f expectStatus:nil];
}

static void CheckForeignUpload(void) {
    Fixture *f = [Fixture new];
    Fixture *other = [Fixture new];
    __block NSUInteger replies = 0;
    [f.session webView:f.web runOpenPanelWithParameters:(id)[NSObject new]
        initiatedByFrame:(id)other.frame completionHandler:^(NSArray<NSURL *> *urls) {
            assert(!urls);
            replies++;
        }];
    assert(replies == 1 && !f.page.window.attachedSheet);
    [f.session cancel];
    assert(replies == 1);
}

static void CheckLateCallbacks(void) {
    Fixture *other = [Fixture new];
    CheckIgnoredCallbacks([Fixture new], other.web);

    Fixture *f = [Fixture new];
    __weak Fixture *pending = f;
    __block NSUInteger replies = 0;
    [f.session webView:f.web runJavaScriptConfirmPanelWithMessage:@"Closing"
        initiatedByFrame:(id)f.frame completionHandler:^(BOOL approved) {
            Fixture *owner = pending;
            assert(owner && !approved && !owner.session.location);
            [owner checkAction:owner.web policy:WKNavigationActionPolicyCancel status:nil];
            replies++;
        }];
    assert(!replies && f.page.window.attachedSheet);
    [f.session stop];
    assert(replies == 1 && !f.session.location);
    CheckIgnoredCallbacks(f, f.web);
    [f.session webView:f.web runJavaScriptConfirmPanelWithMessage:@"Late"
        initiatedByFrame:(id)f.frame completionHandler:^(BOOL approved) { assert(!approved); replies++; }];
    assert(replies == 2);
    f.page.window.respond(NSAlertFirstButtonReturn);
    assert(replies == 2);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        CheckNavigation();
        CheckInvalidAddresses();
        CheckDownloadPolicies();
        CheckAuthentication(NSURLAuthenticationMethodServerTrust, NSURLSessionAuthChallengePerformDefaultHandling);
        CheckAuthentication(NSURLAuthenticationMethodHTTPBasic, NSURLSessionAuthChallengeCancelAuthenticationChallenge);
        CheckAuthentication(NSURLAuthenticationMethodClientCertificate, NSURLSessionAuthChallengeCancelAuthenticationChallenge);
        CheckPermissions();
        CheckFailures();
        CheckLifecycle();
        CheckTransfer(YES);
        CheckTransfer(NO);
        CheckHiddenBeforeTransfer();
        CheckForeignUpload();
        CheckLateCallbacks();
    }
    return 0;
}

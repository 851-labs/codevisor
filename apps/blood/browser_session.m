#import "browser_session.h"
#import "browser_address.h"
#import "browser_download.h"
#import "browser_upload.h"

@implementation CodevisorBrowserSession {
    __weak WKWebView *_browser;
    CodevisorBrowserUpload *_upload;
    CodevisorBrowserDownload *_download;
}

- (instancetype)initWithWebView:(WKWebView *)web {
    if (!(self = [super initWithWebView:web])) return nil;
    _browser = web;
    _upload = [[CodevisorBrowserUpload alloc] initWithWebView:web];
    _download = [[CodevisorBrowserDownload alloc] initWithWebView:web];
    return self;
}

- (NSView *)transfer { return _download; }

- (void)cancel {
    [super cancel];
    [_upload cancel];
    [_download cancelSheet];
}

- (void)stop {
    _browser = nil;
    _location = nil;
    [super stop];
    [_download cancel];
}

- (BOOL)canSave {
    return _browser && !_browser.hiddenOrHasHiddenAncestor && !_browser.window.attachedSheet &&
        _browser.window.isVisible && !_browser.window.isMiniaturized && !NSIsEmptyRect(_browser.visibleRect);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    BOOL allow = web && web == _browser && action.targetFrame && CodevisorWebAddress(action.request.URL);
    if (allow && action.shouldPerformDownload) {
        reply(action.targetFrame.mainFrame && [self canSave] ? WKNavigationActionPolicyDownload : WKNavigationActionPolicyCancel);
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
    if (file && allow && response.isForMainFrame && [self canSave]) {
        reply(WKNavigationResponsePolicyDownload);
        return;
    }
    if ((!allow || file) && web == _browser && response.isForMainFrame)
        [_location updateLocation:@"This file can’t be displayed here."];
    reply(allow && !file ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)web navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download {
    if (web == _browser) [_download start:download];
    else [download cancel:nil];
}

- (void)webView:(WKWebView *)web navigationResponse:(WKNavigationResponse *)response didBecomeDownload:(WKDownload *)download {
    if (web == _browser) [_download start:download];
    else [download cancel:nil];
}

- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (web == _browser) [self cancel];
}

- (void)webView:(WKWebView *)web didCommitNavigation:(WKNavigation *)navigation {
    if (web != _browser) return;
    [self cancel];
    [_location updateLocation:@""];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web != _browser || ([error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled) ||
        ([error.domain isEqual:@"WebKitErrorDomain"] && error.code == 102)) return;
    [_location updateLocation:@"Couldn’t load this page. Check the address and try again."];
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:web didFailProvisionalNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if (web != _browser) return;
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

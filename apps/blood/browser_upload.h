#import <WebKit/WebKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface CodevisorBrowserUpload : NSObject <WKUIDelegate>
- (instancetype)initWithWebView:(WKWebView *)web;
- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame
        completionHandler:(WK_SWIFT_UI_ACTOR void (^)(NSArray<NSURL *> * _Nullable URLs))completionHandler;
- (void)cancel;
@end

NS_ASSUME_NONNULL_END

#import <WebKit/WebKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface CodevisorBrowserPrompts : NSObject <WKUIDelegate>
@property(nonatomic) BOOL passive;
- (instancetype)init NS_UNAVAILABLE;
- (instancetype)initWithWebView:(WKWebView *)web;
- (void)cancel;
- (void)stop;

- (void)webView:(WKWebView *)web runJavaScriptAlertPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler;
- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL result))completionHandler;
- (void)webView:(WKWebView *)web runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
    defaultText:(nullable NSString *)defaultText initiatedByFrame:(WKFrameInfo *)frame
    completionHandler:(void (^)(NSString * _Nullable result))completionHandler;
@end

NS_ASSUME_NONNULL_END

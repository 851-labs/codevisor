#import "browser_prompts.h"

NS_ASSUME_NONNULL_BEGIN

@protocol CodevisorBrowserLocation <NSObject>
- (void)updateLocation:(NSString *)status;
@optional
- (void)recordPage;
@end

@interface CodevisorBrowserSession : CodevisorBrowserPrompts <WKNavigationDelegate>
@property(nonatomic, weak, nullable) id<CodevisorBrowserLocation> location;
@property(nonatomic, readonly) NSView *transfer;
@property(nonatomic, copy, nullable) NSUUID *profileID;
- (nullable WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
        forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features;
- (void)webViewDidClose:(WKWebView *)web;
- (void)stop;
@end

NS_ASSUME_NONNULL_END

#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

typedef void (*CVBReply)(void *context, const char *json);

extern bool cvb_allow(const void *context, const char *url, unsigned frame);
extern void cvb_state(const void *context, const char *url, const char *title, bool loading, bool back, bool forward);
extern void cvb_error(const void *context, int code);
extern void cvb_message(const void *context, const char *source, const char *json);
extern void cvb_found(const void *context, uint64_t revision, const char *json);

@interface CVBWebView : NSObject <WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property(nonatomic, readonly) WKWebView *web;
@property(nonatomic) const void *context;
@property(nonatomic) BOOL plugin;
@property(nonatomic) BOOL loading;
@property(nonatomic) BOOL failed;
@property(nonatomic) BOOL observing;
- (instancetype)initWithConfiguration:(WKWebViewConfiguration *)configuration;
- (void)detach;
@end

@interface CVBWebView (Downloads) <WKDownloadDelegate>
@end

static inline CVBWebView *CVBGet(void *handle) {
    return (__bridge CVBWebView *)handle;
}

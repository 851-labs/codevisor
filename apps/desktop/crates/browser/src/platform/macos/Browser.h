#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

typedef void (*CVBReply)(void *context, const char *json);

extern void CVBAfterCookieWrites(NSUUID *identifier, dispatch_block_t completion);
extern bool cvb_allow(const void *context, const char *url, unsigned frame, bool tab, bool shift, bool alt);
extern void cvb_preview_link(const void *context, const char *url);
extern bool cvb_allow_popup(const void *context, const char *url, bool mounted, bool tab, bool shift, bool alt);
extern bool cvb_adopt_popup(const void *context, const char *url, void *child, bool tab, bool shift, bool alt);
extern bool cvb_redirect_form(const void *context, const char *url, void *request, CVBReply redirect);
extern void cvb_page_closed(const void *context);
extern void cvb_page_pressed(const void *context);
extern bool cvb_link(const void *context, const char *url, int index, bool shift);
extern void cvb_state(const void *context, const char *url, const char *title, bool loading, bool back, bool forward);
extern void cvb_error(const void *context, int code);
extern void cvb_load_error(const void *context, int code, const char *url);
extern void cvb_message(const void *context, const char *source, const char *json);
extern void cvb_evaluated(const void *context, uint8_t query, uint64_t revision, const char *json);

typedef struct {
    bool tab;
    bool shift;
    bool alt;
} CVBModifiers;

extern CVBModifiers CVBLinkModifiers(WKNavigationAction *action);
extern BOOL CVBNavigationCancelled(NSError *error);

@protocol CVBViewOwner <NSObject>
@property(nonatomic, readonly) WKWebView *web;
- (void)detach;
@end

@interface CVBPageView : WKWebView
@end

@interface CVBWebView : NSObject <CVBViewOwner, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property(nonatomic, readonly) WKWebView *web;
@property(nonatomic) const void *context;
@property(nonatomic) BOOL plugin;
@property(nonatomic) BOOL loading;
@property(nonatomic) BOOL failed;
@property(nonatomic) BOOL observing;
@property(nonatomic, copy) NSArray<NSString *> *linkCommands;
@property(nonatomic, strong) NSValue *linkAnchor;
@property(nonatomic) BOOL menuWindow;
- (instancetype)initWithConfiguration:(WKWebViewConfiguration *)configuration;
@end

extern void CVBTrackClicks(CVBWebView *owner);
extern void CVBStopTrackingClicks(CVBWebView *owner);
extern CVBModifiers CVBPopupModifiers(CVBWebView *owner, WKNavigationAction *action);

@interface CVBWebView (Downloads) <WKDownloadDelegate>
@end

static inline CVBWebView *CVBGet(void *handle) {
    return (__bridge CVBWebView *)handle;
}

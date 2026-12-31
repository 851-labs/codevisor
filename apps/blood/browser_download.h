#import <WebKit/WebKit.h>

BOOL CodevisorAttachment(NSURLResponse *response);
NSString *CodevisorSuggestedFilename(NSString *name);

@interface CodevisorBrowserDownload : NSView <WKDownloadDelegate, NSOpenSavePanelDelegate>
- (instancetype)initWithWebView:(WKWebView *)web;
- (void)start:(WKDownload *)download;
- (void)cancelSheet;
- (void)cancelPending;
- (void)cancel;
@end

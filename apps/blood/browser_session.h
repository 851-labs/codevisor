#import "browser_prompts.h"

@protocol CodevisorBrowserLocation <NSObject>
- (void)updateLocation:(NSString *)status;
@end

@interface CodevisorBrowserSession : CodevisorBrowserPrompts <WKNavigationDelegate>
@property(nonatomic, weak) id<CodevisorBrowserLocation> location;
@property(nonatomic, readonly) NSView *transfer;
- (void)stop;
@end

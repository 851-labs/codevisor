#import <AppKit/AppKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface CodevisorBrowserHistory : NSObject
@property(nonatomic, readonly) NSUUID *storeID;
- (nullable instancetype)initWithProfile:(NSString *)profile defaults:(NSUserDefaults *)defaults;
- (void)recordURL:(nullable NSURL *)url title:(nullable NSString *)title;
- (void)updateTitle:(nullable NSString *)title forURL:(nullable NSURL *)url;
- (NSArray<NSDictionary *> *)matches:(NSString *)query;
- (void)clear;
@end

@interface CodevisorAddressSuggestions : NSView
- (instancetype)initWithHistory:(CodevisorBrowserHistory *)history field:(NSTextField *)field;
- (void)show:(NSString *)query;
- (void)hide;
- (void)place;
- (BOOL)handle:(SEL)command;
@end

NS_ASSUME_NONNULL_END

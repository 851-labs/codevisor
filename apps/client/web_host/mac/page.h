#import "ChromiumBridge.h"

NS_ASSUME_NONNULL_BEGIN

CVChromiumView *BloodBrowserPage(NSString *machine, NSString *address, NSString *proxyHost,
                                NSInteger port, BOOL tls, NSString *username, NSString *password);

void BloodPageSnapshot(CVChromiumView *page, void (^reply)(NSData *_Nullable png));

NS_ASSUME_NONNULL_END

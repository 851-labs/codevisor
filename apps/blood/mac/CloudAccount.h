#import <Foundation/Foundation.h>

@class BloodCloudIdentity, BloodCloudRequests;

NS_ASSUME_NONNULL_BEGIN

@interface BloodCloudAccount : NSObject
- (instancetype)initWithIdentity:(BloodCloudIdentity *)identity requests:(BloodCloudRequests *)requests;
- (NSDictionary *)perform:(NSString *)operation fields:(NSDictionary *)fields;
@end

NS_ASSUME_NONNULL_END

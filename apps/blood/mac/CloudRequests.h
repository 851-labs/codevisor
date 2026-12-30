#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface BloodCloudRequests : NSObject
- (instancetype)init;
- (void)send:(NSString *)operation
     payload:(nullable NSDictionary *)body
       token:(nullable NSString *)token
  completion:(void (^)(NSInteger status, id _Nullable json, NSString *_Nullable setAuthToken))completion;
@end

NS_ASSUME_NONNULL_END

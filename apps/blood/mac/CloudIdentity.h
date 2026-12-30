#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface BloodCloudIdentity : NSObject
- (instancetype)init;
- (nullable NSDictionary *)session:(NSError **)error;
- (BOOL)save:(NSDictionary *)record error:(NSError **)error;
- (BOOL)clear:(NSError **)error;
@end

NS_ASSUME_NONNULL_END

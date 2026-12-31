#import <Foundation/Foundation.h>
#include <stdint.h>

NSArray<NSDictionary *> *BloodInstalledSounds(void);
NSURL *BloodInstalledFile(uint64_t index);
NSString *BloodInstalledName(uint64_t index);

@interface BloodSoundCatalog : NSObject
- (instancetype)initWithSystem:(NSURL *)system local:(NSURL *)local user:(NSURL *)user;
- (NSArray<NSDictionary *> *)sounds;
- (NSURL *)file:(uint64_t)index;
- (NSString *)name:(uint64_t)index;
@end

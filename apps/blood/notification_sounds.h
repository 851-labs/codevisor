#import <Foundation/Foundation.h>

@interface BloodSoundLibrary : NSObject
+ (instancetype)current;
- (instancetype)initWithFolder:(NSURL *)folder identifier:(NSString *)identifier;
- (NSArray<NSDictionary *> *)sounds;
- (uint64_t)add:(NSURL *)source;
- (NSURL *)file:(uint64_t)index;
- (BOOL)remove:(uint64_t)index;
@end

uint64_t BloodSoundPanel(uint64_t operation, uint64_t index, uint8_t *buffer, uint64_t capacity);
